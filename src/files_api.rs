//! API файлов: дерево, чтение, запись, перенос, удаление, вложения.
use crate::{util::{bad, conflict, not_found, write_atomic, ApiResult}, vault, App};
use axum::{
    body::Bytes,
    extract::{Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

#[derive(Deserialize)]
pub struct PathQ { pub path: String }

pub async fn tree(State(app): State<Arc<App>>) -> ApiResult<Json<Vec<vault::Entry>>> {
    let root = app.vault();
    Ok(Json(tokio::task::spawn_blocking(move || vault::list(&root).into_iter().filter(|e| !e.path.ends_with(crate::images::PREVIEW)).collect::<Vec<_>>()).await?))
}

pub async fn read(State(app): State<Arc<App>>, Query(q): Query<PathQ>) -> ApiResult<Json<Value>> {
    let full = vault::resolve(&app.vault(), &q.path)?;
    let meta = std::fs::metadata(&full).map_err(|_| not_found("файл не найден"))?;
    if meta.len() > 5_000_000 { return Err(bad("файл слишком большой для редактора")); }
    let content = std::fs::read_to_string(&full).map_err(|_| bad("это не текстовый файл"))?;
    Ok(Json(json!({ "content": content, "mtime": vault::mtime_ms(&meta) })))
}

#[derive(Deserialize)]
pub struct Write { path: String, content: String, mtime: Option<i64>, #[serde(default)] create: bool }

pub async fn write(State(app): State<Arc<App>>, Json(w): Json<Write>) -> ApiResult<Json<Value>> {
    let full = vault::resolve_writable(&app.vault(), &w.path)?;
    let _lock = app.write_lock.lock().await;
    match std::fs::metadata(&full) {
        Ok(_) if w.create => return Err(conflict("такой файл уже есть")),
        Ok(m) if w.mtime != Some(vault::mtime_ms(&m)) => {
            return Err(conflict("файл изменился на диске — откройте его заново"))
        }
        Err(_) if !w.create => return Err(conflict("файл удалён или перемещён")),
        _ => {}
    }
    write_atomic(&full, w.content.as_bytes())?;
    app.reindex.notify_one();
    Ok(Json(json!({ "mtime": vault::mtime_ms(&std::fs::metadata(&full)?) })))
}

pub async fn folder(State(app): State<Arc<App>>, Json(q): Json<PathQ>) -> ApiResult<Json<Value>> {
    std::fs::create_dir_all(vault::resolve_writable(&app.vault(), &q.path)?)?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct Move { from: String, to: String }

pub async fn rename(State(app): State<Arc<App>>, Json(m): Json<Move>) -> ApiResult<Json<Value>> {
    let from = vault::resolve_writable(&app.vault(), &m.from)?;
    let to = vault::resolve_writable(&app.vault(), &m.to)?;
    let _lock = app.write_lock.lock().await;
    if !from.exists() { return Err(not_found("нечего перемещать")); }
    if to.exists() { return Err(conflict("в месте назначения уже есть файл")); }
    if let Some(d) = to.parent() { std::fs::create_dir_all(d)?; }
    std::fs::rename(from, to)?;
    app.reindex.notify_one();
    Ok(Json(json!({ "ok": true })))
}

pub async fn remove(State(app): State<Arc<App>>, Query(q): Query<PathQ>) -> ApiResult<Json<Value>> {
    let full = vault::resolve_writable(&app.vault(), &q.path)?;
    let _lock = app.write_lock.lock().await;
    if !full.exists() { return Err(not_found("файл не найден")); }
    vault::to_trash(&app.data, &full)?;
    app.reindex.notify_one();
    Ok(Json(json!({ "ok": true })))
}

fn mime(path: &str) -> Option<&'static str> {
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    Some(match ext.as_str() {
        "webm" if path.ends_with(".vid.webm") => "video/webm",
        "mov" => "video/quicktime", "m4v" => "video/mp4", "3gp" => "video/3gpp", "mkv" => "video/x-matroska", "aac" => "audio/aac", "opus" => "audio/ogg",
        "pdf" => "application/pdf", "png" => "image/png", "jpg" | "jpeg" => "image/jpeg", "gif" => "image/gif", "webp" => "image/webp",
        "avif" => "image/avif", "geojson" => "application/geo+json", "webm" => "audio/webm", "ogg" => "audio/ogg", "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4", "wav" => "audio/wav", "mp4" => "video/mp4", "flac" => "audio/flac",
        "json" if crate::transcripts::SIDECARS.iter().any(|s| path.ends_with(s)) => "application/json",
        _ => return None,
    })
}

/// Вложения. Всё, кроме картинок, звука и видео, только скачивается — чтобы чужой HTML не выполнился.
/// Поддерживает Range: без него браузер не может перематывать звук, а часть записей не открывает.
pub async fn raw(State(app): State<Arc<App>>, Query(q): Query<PathQ>, headers: HeaderMap) -> ApiResult<Response> {
    let full = vault::resolve(&app.vault(), &q.path)?;
    let mut file = tokio::fs::File::open(&full).await.map_err(|_| not_found("файл не найден"))?;
    let meta = file.metadata().await?;
    if !meta.is_file() { return Err(bad("это папка")); }
    let len = meta.len();
    let kind = mime(&q.path);
    let disposition = if kind.is_some() { "inline" } else { "attachment" };
    let wanted = headers.get(header::RANGE).and_then(|v| v.to_str().ok());
    let (status, start, count) = match wanted {
        None => (StatusCode::OK, 0, len),
        Some(v) => match byte_range(v, len) {
            Some((a, b)) => (StatusCode::PARTIAL_CONTENT, a, b - a + 1),
            None => return Ok((StatusCode::RANGE_NOT_SATISFIABLE, [(header::CONTENT_RANGE, format!("bytes */{len}"))]).into_response()),
        },
    };
    file.seek(std::io::SeekFrom::Start(start)).await?;
    let body = axum::body::Body::from_stream(tokio_util::io::ReaderStream::new(file.take(count)));
    let mut res = (status, [
        (header::CONTENT_TYPE, kind.unwrap_or("application/octet-stream")),
        (header::CONTENT_DISPOSITION, disposition),
        (header::CONTENT_SECURITY_POLICY, "sandbox"),
        (header::ACCEPT_RANGES, "bytes"),
    ], body).into_response();
    res.headers_mut().insert(header::CONTENT_LENGTH, count.into());
    if status == StatusCode::PARTIAL_CONTENT {
        if let Ok(v) = format!("bytes {start}-{}/{len}", start + count - 1).parse() { res.headers_mut().insert(header::CONTENT_RANGE, v); }
    }
    Ok(res)
}

/// "bytes=a-b", "bytes=a-" или "bytes=-n" → первый и последний байт включительно.
fn byte_range(value: &str, len: u64) -> Option<(u64, u64)> {
    let (a, b) = value.strip_prefix("bytes=")?.split(',').next()?.trim().split_once('-')?;
    let (start, end) = match (a.parse::<u64>().ok(), b.parse::<u64>().ok()) {
        (Some(s), Some(e)) => (s, e.min(len.checked_sub(1)?)),
        (Some(s), None) if b.is_empty() => (s, len.checked_sub(1)?),
        (None, Some(n)) if a.is_empty() && n > 0 => (len.saturating_sub(n), len.checked_sub(1)?),
        _ => return None,
    };
    (start <= end && start < len).then_some((start, end))
}

pub async fn upload(State(app): State<Arc<App>>, Query(q): Query<PathQ>, body: Bytes) -> ApiResult<Json<Value>> {
    let (dir, name) = q.path.rsplit_once('/').ok_or_else(|| bad("нужна папка и имя файла"))?;
    vault::resolve_writable(&app.vault(), &q.path)?;
    let (stem, ext) = match name.rsplit_once('.') {
        Some((s, e)) => (s.to_string(), format!(".{e}")),
        None => (name.to_string(), String::new()),
    };
    let _lock = app.write_lock.lock().await;
    let (rel, full) = vault::free_path(&app.vault(), dir, &stem, &ext)?;
    write_atomic(&full, &body)?;
    app.reindex.notify_one();
    Ok(Json(json!({ "path": rel })))
}

#[cfg(test)]
mod tests {
    use super::byte_range;

    #[test]
    fn ranges() {
        assert_eq!(byte_range("bytes=0-", 10), Some((0, 9)));
        assert_eq!(byte_range("bytes=2-5", 10), Some((2, 5)));
        assert_eq!(byte_range("bytes=5-999", 10), Some((5, 9)));
        assert_eq!(byte_range("bytes=-3", 10), Some((7, 9)));
        for bad in ["bytes=10-", "bytes=5-2", "bytes=a-b", "x", "bytes=-0"] { assert_eq!(byte_range(bad, 10), None, "{bad}"); }
        assert_eq!(byte_range("bytes=0-", 0), None);
    }
}
