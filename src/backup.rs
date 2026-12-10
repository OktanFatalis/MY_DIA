//! Бэкап в zip.
use crate::{config, crypt, util::{bad, stamp, ApiError, ApiResult}, App};
use axum::{extract::{Query, State}, http::header, response::IntoResponse};
use serde::Deserialize;
use std::{io::Write, path::Path, sync::Arc};
use zip::{write::SimpleFileOptions, ZipWriter};

fn add(zip: &mut ZipWriter<std::fs::File>, path: &Path, name: &str) -> ApiResult<()> {
    let Ok(meta) = std::fs::symlink_metadata(path) else { return Ok(()) };
    if meta.is_dir() {
        for item in std::fs::read_dir(path)? {
            let item = item?;
            let child = item.file_name().to_string_lossy().into_owned();
            if !child.starts_with(".tmp-") { add(zip, &item.path(), &format!("{name}/{child}"))?; }
        }
    } else if meta.is_file() {
        zip.start_file(name, SimpleFileOptions::default().large_file(true))?;
        std::io::copy(&mut std::fs::File::open(path)?, zip)?;
    }
    Ok(())
}

/// secrets.json (токен и API-ключи) и индекс в бэкап не входят.
pub fn make(data: &Path, only_secure: bool, keep: usize) -> ApiResult<(std::path::PathBuf, String)> {
    let dir = data.join("backups");
    std::fs::create_dir_all(&dir)?;
    let kind = if only_secure { "secure" } else { "full" };
    let space: String = crate::spaces::current_name().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    let space = space.trim_matches('-');
    let name = format!("mydia-{kind}-{}{}{}.zip", stamp(), if space.is_empty() { "" } else { "-" }, space);
    let path = dir.join(&name);
    let mut zip = ZipWriter::new(std::fs::File::create(&path)?);
    add(&mut zip, &data.join("secure"), "secure")?;
    if !only_secure {
        add(&mut zip, &data.join("vault"), "vault")?;
        add(&mut zip, &data.join("enrich"), "enrich")?;
        add(&mut zip, &data.join("plugins"), "plugins")?;
        add(&mut zip, &data.join("settings.json"), "settings.json")?;
    }
    zip.finish()?.flush()?;
    prune(&dir, &format!("mydia-{kind}-"), keep)?;
    Ok((path, name))
}

#[derive(Deserialize)]
pub struct Kind { #[serde(default)] secure: bool, #[serde(default)] encrypted: bool }

/// Копия data.enc: уже зашифрована, поэтому её можно делать и при запертых данных.
fn make_encrypted(data: &Path, keep: usize) -> ApiResult<(std::path::PathBuf, String)> {
    let mut dir = crypt::cipher_dir(data).into_os_string();
    dir.push("-backups");
    let dir = std::path::PathBuf::from(dir);
    std::fs::create_dir_all(&dir)?;
    let name = format!("mydia-encrypted-{}.zip", stamp());
    let mut zip = ZipWriter::new(std::fs::File::create(dir.join(&name))?);
    add(&mut zip, &crypt::cipher_dir(data), "data.enc")?;
    zip.finish()?.flush()?;
    prune(&dir, "mydia-encrypted-", keep)?;
    Ok((dir.join(&name), name))
}

/// Оставляем последние keep копий.
fn prune(dir: &Path, prefix: &str, keep: usize) -> ApiResult<()> {
    let mut old: Vec<_> = std::fs::read_dir(dir)?.flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with(prefix)).map(|e| e.path()).collect();
    old.sort();
    let extra = old.len().saturating_sub(keep.max(1));
    for p in old.into_iter().take(extra) { std::fs::remove_file(p)?; }
    Ok(())
}

pub async fn download(State(app): State<Arc<App>>, Query(k): Query<Kind>) -> ApiResult<impl IntoResponse> {
    let data = app.data.clone();
    let keep = config::load().backups_keep;
    // Этот маршрут не держит данные открытыми сам: зашифрованной копии это не нужно.
    let _open = if k.encrypted { None } else {
        Some(app.open_session().await.ok_or_else(|| ApiError(axum::http::StatusCode::LOCKED, "данные заперты".into()))?)
    };
    if k.encrypted && !crypt::encrypted(&data) { return Err(bad("шифрование не включено")); }
    let (path, name) = tokio::task::spawn_blocking(move || {
        if k.encrypted { make_encrypted(&data, keep) } else { make(&data, k.secure, keep) }
    }).await??;
    let body = axum::body::Body::from_stream(tokio_util::io::ReaderStream::new(tokio::fs::File::open(path).await?));
    Ok(([
        (header::CONTENT_TYPE, "application/zip".to_string()),
        (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{name}\"")),
    ], body))
}
