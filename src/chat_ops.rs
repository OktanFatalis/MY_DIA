//! Действия с сообщениями, как в Telegram: удалить, изменить, переслать в другой чат;
//! и доставка вложений по нодам (для полосок и колец загрузки).
use crate::{chat::{self, Message}, mesh, rooms, swarm, sync, sync_scope, transfers, util::{bad, conflict, not_found, now_human, write_atomic, ApiResult}, vault, App};
use axum::{extract::{Query, State}, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::Arc;

#[derive(Deserialize)]
pub struct Pick { index: usize, meta: String }

fn chat_path(app: &App, path: &str) -> ApiResult<std::path::PathBuf> {
    if !chat::is_chat_file(path) { return Err(bad("это не чат")); }
    vault::resolve_writable(&app.vault(), path)
}

/// Выбранные сообщения, проверенные по подписи (чтобы не тронуть другое сообщение после чужой правки).
fn picked<'a>(messages: &'a [Message], items: &[Pick]) -> ApiResult<Vec<usize>> {
    let mut out = Vec::new();
    for p in items {
        let m = messages.get(p.index).ok_or_else(|| conflict("чат изменился — откройте его заново"))?;
        if m.meta != p.meta { return Err(conflict("чат изменился — откройте его заново")); }
        out.push(p.index);
    }
    Ok(out)
}

#[derive(Deserialize)]
pub struct Change { path: String, action: String, items: Vec<Pick>, #[serde(default)] text: String }

/// Удалить сообщения (их файлы из папки чата — в корзину) или изменить текст одного.
pub async fn change(State(app): State<Arc<App>>, Json(c): Json<Change>) -> ApiResult<Json<Value>> {
    let full = chat_path(&app, &c.path)?;
    let _lock = app.write_lock.lock().await;
    let original = std::fs::read_to_string(&full).map_err(|_| not_found("чат не найден"))?;
    let mut messages = chat::parse(&original);
    let mut idx = picked(&messages, &c.items)?;
    match c.action.as_str() {
        "edit" => {
            let [i] = idx[..] else { return Err(bad("изменить можно одно сообщение")) };
            if c.text.trim().is_empty() { return Err(bad("пустое сообщение")); }
            messages[i].text = c.text.trim().to_string();
            if !messages[i].meta.contains("изменено") { messages[i].meta.push_str(" · изменено"); }
        }
        "delete" => {
            idx.sort_unstable();
            idx.dedup();
            let gone: Vec<Message> = idx.iter().rev().map(|&i| messages.remove(i)).collect();
            trash_orphans(&app, &c.path, &gone, &messages);
        }
        _ => return Err(bad("действие — delete или edit")),
    }
    write_atomic(&full, chat::compose(&original, &messages).as_bytes())?;
    app.reindex.notify_one();
    crate::auto_sync::kick();
    Ok(Json(json!({ "ok": true, "count": messages.len() })))
}

/// Файлы удалённых сообщений из папки чата, на которые больше никто не ссылается, — в корзину (вместе со спутниками).
fn trash_orphans(app: &App, path: &str, gone: &[Message], left: &[Message]) {
    let Some(dir) = rooms::dir_of(path) else { return };
    let used: Vec<String> = left.iter().enumerate().flat_map(|(i, m)| rooms::media(i, m)).map(|it| it.target).collect();
    for it in gone.iter().enumerate().flat_map(|(i, m)| rooms::media(i, m)) {
        if !it.target.starts_with(&format!("{dir}/files/")) || used.contains(&it.target) { continue; }
        let Ok(file) = vault::resolve(&app.vault(), &it.target) else { continue };
        for extra in ["", crate::images::PREVIEW, ".transcript.json", ".words.json"] {
            let f = std::path::PathBuf::from(format!("{}{extra}", file.display()));
            if f.exists() { let _ = vault::to_trash(&app.data, &f); }
        }
    }
}

#[derive(Deserialize)]
pub struct Forward { from: String, items: Vec<Pick>, to: String }

/// Переслать сообщения в другой чат: текст с пометкой, файлы из папки исходного чата копируются в папку нового.
pub async fn forward(State(app): State<Arc<App>>, Json(f): Json<Forward>) -> ApiResult<Json<Value>> {
    if f.from == f.to { return Err(bad("это тот же чат")); }
    let root = app.vault();
    let source = std::fs::read_to_string(chat_path(&app, &f.from)?).map_err(|_| not_found("чат не найден"))?;
    let target = chat_path(&app, &f.to)?;
    let messages = chat::parse(&source);
    let idx = picked(&messages, &f.items)?;
    let title = rooms::dir_of(&f.from).map(|d| rooms::read(&root, d).title).unwrap_or_else(|| f.from.rsplit('/').next().unwrap_or("").trim_end_matches(".md").to_string());
    let (from_dir, to_dir) = (rooms::dir_of(&f.from).map(|d| format!("{d}/files/")), rooms::dir_of(&f.to).map(|d| format!("{d}/files")));
    let _lock = app.write_lock.lock().await;
    let mut block = String::new();
    for i in idx {
        let mut text = messages[i].text.clone();
        if let (Some(from), Some(to)) = (&from_dir, &to_dir) {
            for it in rooms::media(i, &messages[i]).into_iter().filter(|it| it.target.starts_with(from.as_str())) {
                let name = it.target.rsplit('/').next().unwrap_or("файл");
                let (stem, ext) = name.rsplit_once('.').map_or((name.to_string(), String::new()), |(s, e)| (s.to_string(), format!(".{e}")));
                let (rel, dest) = vault::free_path(&root, to, &stem, &ext)?;
                if let Ok(src) = vault::resolve(&root, &it.target) { let _ = std::fs::copy(&src, &dest); let _ = std::fs::copy(format!("{}{}", src.display(), crate::images::PREVIEW), format!("{}{}", dest.display(), crate::images::PREVIEW)); }
                text = text.replace(&it.target, &rel);
            }
        }
        block.push_str(&chat::format_message("user", &now_human(), &format!("↪ Переслано из «{title}»\n{text}")));
    }
    let current = std::fs::read_to_string(&target).map_err(|_| not_found("чат не найден"))?;
    write_atomic(&target, format!("{current}{block}").as_bytes())?;
    app.reindex.notify_one();
    crate::auto_sync::kick();
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct Paths { path: String, files: String }

/// Где уже лежат файлы сообщения: по каждой ноде, которая должна хранить чат, — готово, идёт (байты) или ждёт.
pub async fn delivery(State(app): State<Arc<App>>, Query(q): Query<Paths>) -> ApiResult<Json<Value>> {
    let Some(s) = swarm::load(&app) else { return Ok(Json(json!({ "nodes": [] }))) };
    let root = app.vault();
    let room = rooms::dir_of(&q.path).map(|d| (format!("{d}/"), rooms::read(&root, d)));
    let names: Vec<(String, String)> = mesh::live(&app).nodes.values().map(|n| (n.id.clone(), n.name.clone())).collect();
    let keepers: Vec<(String, String)> = match &room {
        Some((_, r)) if r.storage == "local" => Vec::new(),
        Some((_, r)) if r.storage == "nodes" => r.nodes.iter().filter(|n| **n != s.node).map(|n| (n.clone(), names.iter().find(|x| x.0 == *n).map_or(n.clone(), |x| x.1.clone()))).collect(),
        _ => names,
    };
    let files: Vec<&str> = q.files.split('|').filter(|f| vault::base_of(f) == "chats" || vault::base_of(f) == "notes").collect();
    let hashes: Vec<String> = files.iter().map(|f| vault::resolve(&root, f).ok().and_then(|p| std::fs::read(p).ok()).map(|d| Sha256::digest(&d).iter().map(|b| format!("{b:02x}")).collect()).unwrap_or_default()).collect();
    let out: Vec<Value> = keepers.iter().map(|(id, name)| {
        let base: sync::Manifest = crate::config::read_json(&match &room { Some((prefix, r)) if r.storage == "nodes" => sync_scope::state_file(&app, id, prefix), _ => sync::state_file(&app, id) });
        let (mut sent, mut total, mut done) = (0u64, 0u64, 0usize);
        for (f, h) in files.iter().zip(&hashes) {
            let size = vault::resolve(&root, f).ok().and_then(|p| std::fs::metadata(p).ok()).map_or(0, |m| m.len());
            total += size;
            if base.get(*f) == Some(h) { sent += size; done += 1; } else if let Some(p) = transfers::get(id, f) { sent += p.sent.min(size); }
        }
        json!({ "id": id, "name": name, "sent": sent, "total": total, "done": done == files.len() })
    }).collect();
    Ok(Json(json!({ "nodes": out })))
}
