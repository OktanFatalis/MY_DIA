//! Сейфы. Сервер хранит только то, что браузер уже зашифровал; ключей здесь нет.
//! Ничего из data/secure не индексируется и не доступно ИИ. Открыты только названия сейфов и ключей.
//! Первый (прежний) сейф «main» лежит прямо в secure/, остальные — в secure/vaults/<id>/, удалённые — в secure/removed/<id>/.
use crate::{util::{bad, conflict, not_found, write_atomic, ApiResult}, vault, App};
use axum::{body::Bytes, extract::{Path, State}, http::header, response::IntoResponse, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{path::PathBuf, sync::Arc};

const MAIN: &str = "main";
/// Из чего состоит сейф: только это переносится при удалении и возврате.
const PARTS: [&str; 4] = ["meta.json", "blobs", "history", "trash"];

fn check(id: &str) -> ApiResult<&str> {
    if id.is_empty() || id.len() > 64 || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return Err(bad("неверный идентификатор"));
    }
    Ok(id)
}

fn home(data: &std::path::Path, id: &str) -> ApiResult<PathBuf> {
    let root = data.join("secure");
    Ok(if check(id)? == MAIN { root } else { root.join("vaults").join(id) })
}

fn removed(data: &std::path::Path, id: &str) -> ApiResult<PathBuf> { Ok(data.join("secure/removed").join(check(id)?)) }

fn blob_path(app: &App, id: &str, blob: &str) -> ApiResult<PathBuf> {
    let dir = home(&app.data, id)?;
    if !dir.join("meta.json").is_file() { return Err(not_found("такого сейфа нет")); }
    Ok(dir.join("blobs").join(check(blob)?))
}

/// Прежняя версия перед заменой сохраняется в history сейфа.
fn keep_version(dir: &std::path::Path, path: &std::path::Path) -> std::io::Result<()> {
    if !path.exists() { return Ok(()); }
    let history = dir.join("history");
    std::fs::create_dir_all(&history)?;
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    std::fs::copy(path, history.join(format!("{}-{}-{name}", crate::util::stamp(), crate::util::random_hex(3))))?;
    Ok(())
}

/// Что видно без ключа: название и чем открывается.
fn card(id: &str, dir: &std::path::Path) -> Option<Value> {
    let meta: Value = serde_json::from_slice(&std::fs::read(dir.join("meta.json")).ok()?).ok()?;
    let keys = meta["wraps"].as_array().map_or(0, |w| w.iter().filter(|w| w["type"] == "yubikey").count());
    let name = meta["name"].as_str().filter(|n| !n.trim().is_empty()).unwrap_or("Основной сейф");
    Some(json!({ "id": id, "name": name, "keys": keys }))
}

fn cards(root: PathBuf) -> Vec<Value> {
    let mut out: Vec<Value> = std::fs::read_dir(root).into_iter().flatten().flatten()
        .filter_map(|e| card(&e.file_name().to_string_lossy(), &e.path())).collect();
    out.sort_by_key(|v| v["name"].as_str().unwrap_or("").to_lowercase());
    out
}

fn list_in(data: &std::path::Path) -> Value {
    let mut open: Vec<Value> = card(MAIN, &data.join("secure")).into_iter().collect();
    open.extend(cards(data.join("secure/vaults")));
    json!({ "vaults": open, "removed": cards(data.join("secure/removed")) })
}

/// Переносит части сейфа между папками; в назначении не должно быть другого сейфа.
fn shift(from: &std::path::Path, to: &std::path::Path) -> ApiResult<()> {
    if !from.join("meta.json").is_file() { return Err(not_found("такого сейфа нет")); }
    if to.join("meta.json").exists() { return Err(conflict("на этом месте уже есть сейф")); }
    std::fs::create_dir_all(to)?;
    for part in PARTS {
        let source = from.join(part);
        if !source.exists() { continue; }
        let target = to.join(part);
        // Пустая заготовка папки (secure/blobs создаётся при запуске) не мешает возврату.
        if target.is_dir() { let _ = std::fs::remove_dir(&target); }
        std::fs::rename(source, target)?;
    }
    Ok(())
}

pub async fn list(State(app): State<Arc<App>>) -> Json<Value> { Json(list_in(&app.data)) }

#[derive(Deserialize)]
pub struct Action { action: String }

/// remove — убрать в удалённые; restore — вернуть; purge — стереть удалённый навсегда.
pub async fn act(State(app): State<Arc<App>>, Path(id): Path<String>, Json(a): Json<Action>) -> ApiResult<Json<Value>> {
    let (live, gone) = (home(&app.data, &id)?, removed(&app.data, &id)?);
    let _lock = app.write_lock.lock().await;
    match a.action.as_str() {
        "remove" => {
            shift(&live, &gone)?;
            if id != MAIN { let _ = std::fs::remove_dir(&live); }
        }
        "restore" => {
            shift(&gone, &live)?;
            let _ = std::fs::remove_dir(&gone);
        }
        "purge" => {
            if !gone.join("meta.json").is_file() { return Err(not_found("среди удалённых такого сейфа нет")); }
            std::fs::remove_dir_all(&gone)?;
        }
        _ => return Err(bad("неизвестное действие")),
    }
    Ok(Json(list_in(&app.data)))
}

pub async fn get_meta(State(app): State<Arc<App>>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    match std::fs::read(home(&app.data, &id)?.join("meta.json")) {
        Ok(b) => Ok(Json(serde_json::from_slice(&b)?)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Json(Value::Null)),
        Err(e) => Err(e.into()),
    }
}

pub async fn put_meta(State(app): State<Arc<App>>, Path(id): Path<String>, Json(meta): Json<Value>) -> ApiResult<Json<Value>> {
    let own = meta["vault_id"].as_str().ok_or_else(|| bad("нет vault_id"))?;
    if !meta["wraps"].as_array().is_some_and(|w| !w.is_empty()) { return Err(bad("нельзя сохранить сейф без ключей")); }
    let dir = home(&app.data, &id)?;
    let _lock = app.write_lock.lock().await;
    let path = dir.join("meta.json");
    if path.exists() {
        let old: Value = serde_json::from_slice(&std::fs::read(&path)?)?;
        if old["vault_id"].as_str() != Some(own) { return Err(conflict("сейф уже существует — поверх него новый не создаётся")); }
        keep_version(&dir, &path)?;
    } else if id == MAIN || removed(&app.data, &id)?.exists() {
        return Err(conflict("этот сейф удалён — верните его или создайте новый"));
    }
    write_atomic(&path, serde_json::to_string_pretty(&meta)?.as_bytes())?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn get_blob(State(app): State<Arc<App>>, Path((id, blob)): Path<(String, String)>) -> ApiResult<impl IntoResponse> {
    let data = tokio::fs::read(blob_path(&app, &id, &blob)?).await.map_err(|_| not_found("нет такого объекта"))?;
    Ok(([(header::CONTENT_TYPE, "application/octet-stream")], data))
}

pub async fn put_blob(State(app): State<Arc<App>>, Path((id, blob)): Path<(String, String)>, body: Bytes) -> ApiResult<Json<Value>> {
    let _lock = app.write_lock.lock().await;
    let path = blob_path(&app, &id, &blob)?;
    if blob == "index" { keep_version(&home(&app.data, &id)?, &path)?; } else if path.exists() { return Err(conflict("объект уже есть")); }
    write_atomic(&path, &body)?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn delete_blob(State(app): State<Arc<App>>, Path((id, blob)): Path<(String, String)>) -> ApiResult<Json<Value>> {
    if blob == "index" { return Err(bad("оглавление сейфа удалить нельзя")); }
    let _lock = app.write_lock.lock().await;
    let path = blob_path(&app, &id, &blob)?;
    if path.exists() { vault::to_trash(&home(&app.data, &id)?, &path)?; }
    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vaults_are_removed_and_restored_without_touching_each_other() {
        let data = std::env::temp_dir().join(format!("mydia-safes-{}", crate::util::random_hex(6)));
        let write = |dir: PathBuf, name: &str| {
            std::fs::create_dir_all(dir.join("blobs")).unwrap();
            std::fs::write(dir.join("meta.json"), json!({ "name": name, "wraps": [{ "type": "yubikey" }] }).to_string()).unwrap();
            std::fs::write(dir.join("blobs/index"), name).unwrap();
        };
        write(home(&data, MAIN).unwrap(), "");
        write(home(&data, "abc").unwrap(), "Работа");
        let names = |key: &str| list_in(&data)[key].as_array().unwrap().iter().map(|v| v["name"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        assert_eq!(names("vaults"), ["Основной сейф", "Работа"]);
        // Прежний сейф уносит только свои части, соседние остаются.
        shift(&home(&data, MAIN).unwrap(), &removed(&data, MAIN).unwrap()).unwrap();
        assert_eq!((names("vaults"), names("removed")), (vec!["Работа".to_string()], vec!["Основной сейф".to_string()]));
        std::fs::create_dir_all(data.join("secure/blobs")).unwrap();
        shift(&removed(&data, MAIN).unwrap(), &home(&data, MAIN).unwrap()).unwrap();
        assert_eq!(std::fs::read_to_string(data.join("secure/blobs/index")).unwrap(), "");
        assert_eq!(std::fs::read_to_string(data.join("secure/vaults/abc/blobs/index")).unwrap(), "Работа");
        assert!(home(&data, "../x").is_err() && removed(&data, "a/b").is_err());
        std::fs::remove_dir_all(data).unwrap();
    }
}
