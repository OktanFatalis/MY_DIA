//! Плагины в формате Obsidian: data/plugins/<id>/{manifest.json, main.js, styles.css, data.json}.
//! Нода только хранит и отдаёт файлы; код плагинов выполняется в браузере и по умолчанию выключен.
use crate::{config, util::{bad, forbidden, not_found, random_hex, write_atomic, ApiResult}, vault, App};
use axum::{body::Bytes, extract::{Path as UrlPath, Query, State}, http::header, response::IntoResponse, routing::{get, post, put}, Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::{BTreeMap, BTreeSet}, io::Read, path::{Path, PathBuf}, sync::Arc};

/// Что берём из пакета плагина; остальное не сохраняется.
const FILES: [&str; 4] = ["manifest.json", "main.js", "styles.css", "data.json"];
const BOM: char = '\u{feff}';
type Package = BTreeMap<String, Vec<u8>>;

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/api/plugins", get(list).delete(remove))
        .route("/api/plugins/zip", put(install_zip))
        .route("/api/plugins/install", post(install_files))
        .route("/api/plugins/toggle", post(toggle))
        .route("/api/plugins/{id}/main.js", get(main_js))
        .route("/api/plugins/{id}/styles.css", get(styles))
        .route("/api/plugins/{id}/data", get(get_data).put(put_data))
}

fn root(data: &Path) -> PathBuf { data.join("plugins") }

/// id становится именем папки и частью адреса.
fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && !id.starts_with('.') && id != "enabled.json"
        && id.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

fn plugin_dir(data: &Path, id: &str) -> ApiResult<PathBuf> {
    if !valid_id(id) { return Err(bad("недопустимый id плагина")); }
    let dir = root(data).join(id);
    if !dir.is_dir() { return Err(not_found("плагин не установлен")); }
    Ok(dir)
}

fn enabled(data: &Path) -> BTreeSet<String> { config::read_json(&root(data).join("enabled.json")) }

fn set_enabled(data: &Path, id: &str, on: bool) -> ApiResult<()> {
    let mut set = enabled(data);
    if on { set.insert(id.into()); } else { set.remove(id); }
    write_atomic(&root(data).join("enabled.json"), serde_json::to_string(&set)?.as_bytes())?;
    Ok(())
}

fn manifest(bytes: &[u8]) -> ApiResult<Value> {
    let text = std::str::from_utf8(bytes).map_err(|_| bad("manifest.json: не UTF-8"))?;
    let m: Value = serde_json::from_str(text.trim_start_matches(BOM)).map_err(|e| bad(format!("manifest.json: {e}")))?;
    if !m["id"].as_str().is_some_and(valid_id) { return Err(bad("manifest.json: нет или недопустим id")); }
    if !m["name"].is_string() { return Err(bad("manifest.json: нет name")); }
    Ok(m)
}

async fn list(State(app): State<Arc<App>>) -> ApiResult<Json<Vec<Value>>> {
    let on = enabled(&app.data);
    let mut out = Vec::new();
    for item in std::fs::read_dir(root(&app.data)).into_iter().flatten().flatten() {
        let id = item.file_name().to_string_lossy().into_owned();
        if !valid_id(&id) || !item.path().is_dir() { continue; }
        let Ok(bytes) = std::fs::read(item.path().join("manifest.json")) else { continue };
        let Ok(m) = manifest(&bytes) else { continue };
        out.push(json!({ "id": id, "manifest": m, "enabled": on.contains(&id), "styles": item.path().join("styles.css").is_file() }));
    }
    out.sort_by_key(|p| p["manifest"]["name"].as_str().unwrap_or("").to_lowercase());
    Ok(Json(out))
}

/// Ставит или обновляет плагин. После установки он всегда выключен: новый код надо подтвердить.
fn install(data: &Path, mut files: Package) -> ApiResult<Value> {
    let m = manifest(files.get("manifest.json").ok_or_else(|| bad("нет manifest.json"))?)?;
    if !files.contains_key("main.js") { return Err(bad("нет main.js")); }
    let id = m["id"].as_str().unwrap_or_default().to_string();
    let dir = root(data).join(&id);
    // Настройки плагина переживают обновление.
    if let Ok(old) = std::fs::read(dir.join("data.json")) { files.insert("data.json".into(), old); }
    let tmp = root(data).join(format!(".tmp-{}", random_hex(6)));
    std::fs::create_dir_all(&tmp)?;
    for (name, body) in &files {
        if FILES.contains(&name.as_str()) { std::fs::write(tmp.join(name), body)?; }
    }
    set_enabled(data, &id, false)?;
    if dir.exists() { vault::to_trash(data, &dir)?; }
    std::fs::rename(tmp, dir)?;
    Ok(json!({ "id": id, "name": m["name"] }))
}

/// Плагин лежит в корне архива или в единственной папке.
fn unzip(body: &[u8], limit: u64) -> ApiResult<Package> {
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(body)).map_err(|_| bad("это не zip-архив"))?;
    let prefixes: Vec<String> = zip.file_names()
        .filter_map(|n| n.strip_suffix("manifest.json"))
        .filter(|p| p.is_empty() || (p.ends_with('/') && p.matches('/').count() == 1 && *p != "__MACOSX/"))
        .map(String::from).collect();
    let [prefix] = prefixes.as_slice() else {
        return Err(bad(if prefixes.is_empty() { "в архиве нет manifest.json" } else { "в архиве несколько плагинов" }));
    };
    let (mut out, mut left) = (Package::new(), limit);
    for name in FILES.iter().filter(|n| **n != "data.json") {
        let Ok(item) = zip.by_name(&format!("{prefix}{name}")) else { continue };
        let mut buf = Vec::new();
        item.take(left + 1).read_to_end(&mut buf)?;
        left = left.checked_sub(buf.len() as u64).ok_or_else(|| bad("плагин слишком большой"))?;
        out.insert(name.to_string(), buf);
    }
    Ok(out)
}

async fn install_zip(State(app): State<Arc<App>>, body: Bytes) -> ApiResult<Json<Value>> {
    let limit = config::load().max_upload_mb.max(1) as u64 * 1024 * 1024;
    let files = tokio::task::spawn_blocking(move || unzip(&body, limit)).await??;
    let _lock = app.write_lock.lock().await;
    Ok(Json(install(&app.data, files)?))
}

#[derive(Deserialize)]
struct Files { files: BTreeMap<String, String> }

async fn install_files(State(app): State<Arc<App>>, Json(f): Json<Files>) -> ApiResult<Json<Value>> {
    let files = f.files.into_iter().map(|(k, v)| (k, v.into_bytes())).collect();
    let _lock = app.write_lock.lock().await;
    Ok(Json(install(&app.data, files)?))
}

#[derive(Deserialize)]
struct Toggle { id: String, enabled: bool }

async fn toggle(State(app): State<Arc<App>>, Json(t): Json<Toggle>) -> ApiResult<Json<Value>> {
    let _lock = app.write_lock.lock().await;
    plugin_dir(&app.data, &t.id)?;
    set_enabled(&app.data, &t.id, t.enabled)?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct Id { id: String }

async fn remove(State(app): State<Arc<App>>, Query(q): Query<Id>) -> ApiResult<Json<Value>> {
    let _lock = app.write_lock.lock().await;
    let dir = plugin_dir(&app.data, &q.id)?;
    set_enabled(&app.data, &q.id, false)?;
    vault::to_trash(&app.data, &dir)?;
    Ok(Json(json!({ "ok": true })))
}

/// CommonJS-модуль в обёртке, чтобы подключать его <script src> при строгой CSP. Только для включённых.
async fn main_js(State(app): State<Arc<App>>, UrlPath(id): UrlPath<String>) -> ApiResult<impl IntoResponse> {
    let dir = plugin_dir(&app.data, &id)?;
    if !enabled(&app.data).contains(&id) { return Err(forbidden("плагин выключен")); }
    let code = std::fs::read_to_string(dir.join("main.js")).map_err(|_| not_found("не читается main.js"))?;
    let body = format!("window.MyDiaPlugins.define({}, function (require, module, exports) {{\n{}\n}});\n",
        json!(id), code.trim_start_matches(BOM));
    Ok(([(header::CONTENT_TYPE, "text/javascript; charset=utf-8")], body))
}

async fn styles(State(app): State<Arc<App>>, UrlPath(id): UrlPath<String>) -> ApiResult<impl IntoResponse> {
    let css = std::fs::read(plugin_dir(&app.data, &id)?.join("styles.css")).map_err(|_| not_found("нет styles.css"))?;
    Ok(([(header::CONTENT_TYPE, "text/css; charset=utf-8")], css))
}

async fn get_data(State(app): State<Arc<App>>, UrlPath(id): UrlPath<String>) -> ApiResult<Json<Value>> {
    let data = match std::fs::read_to_string(plugin_dir(&app.data, &id)?.join("data.json")) {
        Ok(text) => serde_json::from_str(&text)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Value::Null,
        Err(e) => return Err(e.into()),
    };
    Ok(Json(json!({ "data": data })))
}

#[derive(Deserialize)]
struct Data { data: Value }

async fn put_data(State(app): State<Arc<App>>, UrlPath(id): UrlPath<String>, Json(d): Json<Data>) -> ApiResult<Json<Value>> {
    let _lock = app.write_lock.lock().await;
    let path = plugin_dir(&app.data, &id)?.join("data.json");
    write_atomic(&path, serde_json::to_string_pretty(&d.data)?.as_bytes())?;
    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn ids_are_confined() {
        for id in ["", "..", ".x", "a/b", "a b", "enabled.json", "я"] { assert!(!valid_id(id), "{id}"); }
        assert!(valid_id("obsidian-tasks_2.0"));
    }

    #[test]
    fn package_from_zip_is_installed_disabled() {
        let mut buf = std::io::Cursor::new(Vec::new());
        let mut w = zip::ZipWriter::new(&mut buf);
        for (name, body) in [("p/manifest.json", r#"{"id":"p","name":"P"}"#), ("p/main.js", "x"), ("p/../evil", "x")] {
            w.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
            w.write_all(body.as_bytes()).unwrap();
        }
        w.finish().unwrap();
        assert!(unzip(buf.get_ref(), 3).is_err());
        let data = std::env::temp_dir().join(format!("mydia-plugin-{}", random_hex(6)));
        install(&data, unzip(buf.get_ref(), 1000).unwrap()).unwrap();
        set_enabled(&data, "p", true).unwrap();
        std::fs::write(data.join("plugins/p/data.json"), "1").unwrap();
        install(&data, unzip(buf.get_ref(), 1000).unwrap()).unwrap();
        assert!(!enabled(&data).contains("p") && data.join("plugins/p/data.json").exists() && !data.join("plugins/evil").exists());
        std::fs::remove_dir_all(data).unwrap();
    }
}
