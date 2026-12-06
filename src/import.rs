//! Импорт старой базы в архив: файлы или zip, выбранные в проводнике.
use crate::{util::{bad, write_atomic, ApiResult}, vault, App};
use axum::{body::Bytes, extract::{Query, State}, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{io::Read, sync::Arc};

#[derive(Deserialize)]
pub struct Begin { name: String, #[serde(default)] into: String }

/// Заводит новую папку в архиве или в выбранной базе; существующие не смешиваются.
async fn folder(app: &App, name: &str, into: &str) -> ApiResult<String> {
    let target = if into.starts_with("bases/") && vault::is_scope(into) { into } else { "archive" };
    let _lock = app.write_lock.lock().await;
    let (rel, full) = vault::free_path(&app.vault(), target, &vault::safe_name(name), "")?;
    std::fs::create_dir_all(full)?;
    Ok(rel)
}

pub async fn begin(State(app): State<Arc<App>>, Json(b): Json<Begin>) -> ApiResult<Json<Value>> {
    Ok(Json(json!({ "folder": folder(&app, &b.name, &b.into).await? })))
}

#[derive(Deserialize)]
pub struct Target { folder: String, path: String }

pub async fn file(State(app): State<Arc<App>>, Query(t): Query<Target>, body: Bytes) -> ApiResult<Json<Value>> {
    if !(t.folder.starts_with("archive/") || t.folder.starts_with("bases/")) { return Err(bad("импорт идёт только в архив или базу")); }
    let full = vault::resolve(&app.vault(), &format!("{}/{}", t.folder, t.path))?;
    let _lock = app.write_lock.lock().await;
    if full.exists() { return Ok(Json(json!({ "skipped": true }))); }
    write_atomic(&full, &body)?;
    app.reindex.notify_one();
    Ok(Json(json!({ "ok": true })))
}

/// Распаковывает zip: скрытые и опасные пути пропускаются, общий объём ограничен.
pub fn unpack(data: &[u8], root: &std::path::Path, folder: &str, limit: u64) -> ApiResult<(usize, usize)> {
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(data))?;
    let (mut done, mut skipped, mut total) = (0, 0, 0u64);
    for i in 0..zip.len() {
        let mut item = zip.by_index(i)?;
        if item.is_dir() { continue; }
        let name = item.name().replace('\\', "/");
        let Ok(full) = vault::resolve(root, &format!("{folder}/{name}")) else { skipped += 1; continue };
        if full.exists() { skipped += 1; continue; }
        let mut body = Vec::new();
        (&mut item).take(limit - total + 1).read_to_end(&mut body)?;
        total += body.len() as u64;
        if total > limit { return Err(bad("архив распаковывается в слишком большой объём")); }
        write_atomic(&full, &body)?;
        done += 1;
    }
    Ok((done, skipped))
}

pub async fn archive(State(app): State<Arc<App>>, Query(b): Query<Begin>, body: Bytes) -> ApiResult<Json<Value>> {
    let rel = folder(&app, b.name.trim_end_matches(".zip"), &b.into).await?;
    let (root, target) = (app.vault(), rel.clone());
    let limit = crate::config::load().max_upload_mb.max(1) as u64 * 4 * 1024 * 1024;
    let (files, skipped) = tokio::task::spawn_blocking(move || unpack(&body, &root, &target, limit)).await??;
    app.reindex.notify_one();
    Ok(Json(json!({ "folder": rel, "files": files, "skipped": skipped })))
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    #[test]
    fn zip_cannot_escape() {
        let mut buf = std::io::Cursor::new(Vec::new());
        let mut w = zip::ZipWriter::new(&mut buf);
        for name in ["ok/a.md", "../evil.md", "x/../../evil2.md", ".obsidian/app.json", "/abs.md"] {
            w.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
            w.write_all(b"x").unwrap();
        }
        w.finish().unwrap();
        let root = std::env::temp_dir().join(format!("mydia-zip-{}", crate::util::random_hex(6)));
        crate::vault::init(&root).unwrap();
        let (done, skipped) = super::unpack(buf.get_ref(), &root, "archive/t", 1000).unwrap();
        assert_eq!((done, skipped), (1, 4));
        assert!(root.join("archive/t/ok/a.md").exists() && !root.join("archive/evil.md").exists());
        assert!(super::unpack(buf.get_ref(), &root, "archive/u", 0).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
}
