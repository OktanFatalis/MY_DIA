//! Модели на устройстве: что установлено, скачивание с проверкой суммы, выбор распознавания и удаление.
//! Все пути и адреса берутся только из config.toml.
use crate::{asr::expand, config::{self, Config, LocalModel}, models, speech, util::{bad, ApiError, ApiResult}, App};
use axum::{extract::State, http::StatusCode, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, path::{Path, PathBuf}, sync::{Arc, Mutex, MutexGuard}, time::Duration};
use tokio::io::AsyncWriteExt;

#[path = "manage.rs"]
pub mod manage;

#[derive(Default, Clone)]
pub struct Job { running: bool, cancel: bool, done: u64, total: u64, step: String, error: String }
#[derive(Default)]
pub struct Jobs(Mutex<HashMap<String, Job>>);

impl Jobs {
    fn all(&self) -> MutexGuard<'_, HashMap<String, Job>> { self.0.lock().unwrap_or_else(|e| e.into_inner()) }
    fn update(&self, id: &str, change: impl FnOnce(&mut Job)) { change(self.all().entry(id.into()).or_default()) }
    fn cancelled(&self, id: &str) -> bool { self.all().get(id).is_some_and(|j| j.cancel) }
}

fn paths(m: &LocalModel) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = m.files.iter().chain(m.downloads.iter().map(|d| &d.to)).map(|p| PathBuf::from(expand(p))).collect();
    out.sort();
    out.dedup();
    // Файл внутри уже перечисленной папки второй раз не считаем.
    let all = out.clone();
    out.retain(|p| !all.iter().any(|dir| dir != p && p.starts_with(dir)));
    out
}

fn size_of(path: &Path) -> u64 {
    let Ok(meta) = std::fs::symlink_metadata(path) else { return 0 };
    if !meta.is_dir() { return meta.len(); }
    std::fs::read_dir(path).into_iter().flatten().flatten().map(|e| size_of(&e.path())).sum()
}

/// Модель без своих файлов встроена в приложение или управляется своим сервером.
pub fn installed(m: &LocalModel) -> bool {
    if !m.downloads.is_empty() {
        return m.downloads.iter().all(|d| std::fs::metadata(expand(&d.to)).is_ok_and(|f| d.size == 0 || f.len() == d.size));
    }
    paths(m).iter().all(|p| p.exists())
}

/// Не даём удалить корень, домашнюю папку или данные пользователя из-за опечатки в config.toml.
fn deletable(path: &Path, data: &Path) -> bool {
    let Ok(full) = std::fs::canonicalize(path) else { return false };
    let data = std::fs::canonicalize(data).unwrap_or_else(|_| data.to_path_buf());
    let home = std::env::var("HOME").map(PathBuf::from).unwrap_or_default();
    let here = std::env::current_dir().unwrap_or_default();
    full.components().count() > 3 && !data.starts_with(&full) && !full.starts_with(data.join("vault"))
        && !full.starts_with(data.join("secure")) && !home.starts_with(&full) && !here.starts_with(&full)
}

fn remove(m: &LocalModel, data: &Path) -> ApiResult<u64> {
    let mut freed = 0;
    let mut all = paths(m);
    all.extend(m.downloads.iter().map(|d| PathBuf::from(expand(&d.to) + ".part")));
    for path in all.into_iter().filter(|p| p.exists()) {
        if !deletable(&path, data) { return Err(bad(format!("этот путь удалять нельзя: {}", path.display()))); }
        freed += size_of(&path);
        if path.is_dir() { std::fs::remove_dir_all(&path)?; } else { std::fs::remove_file(&path)?; }
    }
    Ok(freed)
}

pub async fn list(State(app): State<Arc<App>>) -> Json<Value> {
    let cfg = speech::config(&app);
    let jobs = app.downloads.all().clone();
    let mut out = Vec::new();
    for m in &cfg.local_models {
        let job = jobs.get(&m.id).cloned().unwrap_or_default();
        let files = paths(m);
        let size: u64 = files.iter().map(|p| size_of(p)).sum();
        let up = match cfg.services.iter().find(|s| s.id == m.service) { Some(s) => models::up(&app, &s.health).await, None => false };
        out.push(json!({ "id": m.id, "name": m.name, "note": m.note, "kind": m.kind,
            "installed": installed(m), "size": size, "service": cfg.services.iter().any(|s| s.id == m.service), "download": m.downloads.iter().map(|d| d.size).sum::<u64>(),
            "can_download": !m.downloads.is_empty() || !m.setup.is_empty(), "can_delete": files.iter().any(|p| p.exists()),
            "paths": files.iter().map(|p| p.display().to_string()).collect::<Vec<_>>(),
            "selected": m.kind == "speech" && speech::selected(&app, &cfg).is_some_and(|s| s == m.id), "up": up,
            "job": { "running": job.running, "done": job.done, "total": job.total, "step": job.step, "error": job.error } }));
    }
    Json(json!(out))
}

async fn fetch(app: &App, id: &str, d: &config::Download, before: u64) -> Result<(), String> {
    let to = PathBuf::from(expand(&d.to));
    if std::fs::metadata(&to).is_ok_and(|f| d.size > 0 && f.len() == d.size) { return Ok(()); }
    if let Some(dir) = to.parent() { std::fs::create_dir_all(dir).map_err(|e| e.to_string())?; }
    let part = PathBuf::from(expand(&d.to) + ".part");
    // Перенаправления на хранилище файлов разрешены: ключей в этом запросе нет.
    let http = reqwest::Client::builder().connect_timeout(Duration::from_secs(20)).read_timeout(Duration::from_secs(60)).build().map_err(|e| e.to_string())?;
    let have = std::fs::metadata(&part).map_or(0, |m| m.len()).min(d.size);
    let mut request = http.get(&d.url);
    if have > 0 { request = request.header("range", format!("bytes={have}-")); }
    let mut res = request.send().await.and_then(|r| r.error_for_status()).map_err(|e| e.without_url().to_string())?;
    let resumed = res.status() == StatusCode::PARTIAL_CONTENT;
    let mut file = tokio::fs::OpenOptions::new().create(true).write(true).append(resumed).truncate(!resumed).open(&part).await.map_err(|e| e.to_string())?;
    let mut done = if resumed { have } else { 0 };
    while let Some(chunk) = res.chunk().await.map_err(|e| e.without_url().to_string())? {
        if app.downloads.cancelled(id) { return Err("остановлено".into()); }
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
        done += chunk.len() as u64;
        app.downloads.update(id, |j| j.done = before + done);
    }
    file.flush().await.map_err(|e| e.to_string())?;
    drop(file);
    if d.size > 0 && done != d.size { return Err("файл скачан не целиком — нажмите «Скачать» ещё раз".into()); }
    if !d.sha256.is_empty() {
        app.downloads.update(id, |j| j.step = "Проверяю файл…".into());
        let path = part.clone();
        let sum = tokio::task::spawn_blocking(move || -> std::io::Result<String> {
            let mut hash = Sha256::new();
            std::io::copy(&mut std::fs::File::open(path)?, &mut hash)?;
            Ok(hash.finalize().iter().map(|b| format!("{b:02x}")).collect())
        }).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
        if sum != d.sha256 { let _ = std::fs::remove_file(&part); return Err("контрольная сумма не совпала".into()); }
    }
    std::fs::rename(part, to).map_err(|e| e.to_string())
}

async fn install(app: Arc<App>, m: LocalModel) {
    let result: Result<(), String> = async {
        let mut before = 0;
        for (i, d) in m.downloads.iter().enumerate() {
            app.downloads.update(&m.id, |j| (j.step, j.done) = (format!("Скачиваю файл {} из {}", i + 1, m.downloads.len()), before));
            fetch(&app, &m.id, d, before).await?;
            before += d.size;
        }
        let Some((program, args)) = m.setup.split_first() else { return Ok(()) };
        app.downloads.update(&m.id, |j| j.step = "Устанавливаю окружение…".into());
        let run = tokio::process::Command::new(expand(program)).args(args.iter().map(|a| expand(a))).kill_on_drop(true).output();
        let out = tokio::time::timeout(Duration::from_secs(900), run).await.map_err(|_| "установка не уложилась в 15 минут")?.map_err(|e| format!("{program}: {e}"))?;
        if out.status.success() { return Ok(()); }
        let text = [out.stdout, out.stderr].concat();
        Err(String::from_utf8_lossy(&text).lines().rev().take(3).collect::<Vec<_>>().join(" "))
    }.await;
    app.downloads.update(&m.id, |j| { j.running = false; j.step.clear(); j.error = result.err().unwrap_or_default(); });
}

fn find<'a>(cfg: &'a Config, id: &str) -> ApiResult<&'a LocalModel> { cfg.local_models.iter().find(|m| m.id == id).ok_or_else(|| bad("нет такой модели")) }

#[derive(Deserialize)]
pub struct Action { pub id: String, pub action: String }

pub async fn action(State(app): State<Arc<App>>, Json(a): Json<Action>) -> ApiResult<Json<Value>> {
    let cfg = speech::config(&app);
    let model = find(&cfg, &a.id)?.clone();
    let busy = app.downloads.all().get(&a.id).is_some_and(|j| j.running);
    match a.action.as_str() {
        "download" if !busy => {
            if model.downloads.is_empty() && model.setup.is_empty() { return Err(bad("для этой модели скачивание не настроено")); }
            let total = model.downloads.iter().map(|d| d.size).sum();
            app.downloads.all().insert(a.id.clone(), Job { running: true, total, ..Default::default() });
            tokio::spawn(install(app.clone(), model));
        }
        "download" => {}
        "cancel" => app.downloads.update(&a.id, |j| j.cancel = true),
        "use" => {
            if model.kind != "speech" { return Err(bad("это не модель распознавания")); }
            if !installed(&model) { return Err(bad("сначала скачайте модель")); }
            speech::choose(&app, Some(model.id.clone())).await?;
        }
        "delete" => {
            if busy { return Err(bad("модель ещё скачивается")); }
            if let Some(s) = cfg.services.iter().find(|s| s.id == model.service) {
                if models::up(&app, &s.health).await { models::stop_service(&app, s).await.map_err(|e| ApiError(StatusCode::BAD_GATEWAY, e))?; }
            }
            let chosen = speech::selected(&app, &cfg).is_some_and(|s| s == model.id);
            if chosen { app.asr.lock().await.take(); }
            let freed = remove(&model, &app.data)?;
            app.downloads.all().remove(&a.id);
            if chosen {
                // Переходим на другую установленную модель, если она есть.
                let next = cfg.local_models.iter().find(|m| m.kind == "speech" && m.id != model.id && installed(m)).map(|m| m.id.clone());
                if next.is_some() { speech::choose(&app, next).await?; }
            }
            return Ok(Json(json!({ "freed": freed })));
        }
        _ => return Err(bad("неизвестное действие")),
    }
    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deletion_stays_away_from_user_data() {
        let base = std::env::temp_dir().join(format!("mydia-models-{}", crate::util::random_hex(6)));
        let (data, model) = (base.join("app/data"), base.join("app/models/small"));
        std::fs::create_dir_all(data.join("vault/notes")).unwrap();
        std::fs::create_dir_all(&model).unwrap();
        std::fs::write(model.join("model.bin"), "123").unwrap();
        for bad in [PathBuf::from("/"), base.join("app"), data.clone(), data.join("vault/notes"), base.join("нет")] { assert!(!deletable(&bad, &data), "{}", bad.display()); }
        let m = LocalModel { files: vec![model.display().to_string()], ..Default::default() };
        assert!(installed(&m));
        assert_eq!(remove(&m, &data).unwrap(), 3);
        assert!(!installed(&m) && data.join("vault/notes").is_dir());
        std::fs::remove_dir_all(base).unwrap();
    }
}
