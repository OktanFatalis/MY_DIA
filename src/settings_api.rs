//! Настройки из интерфейса. API-ключи только записываются: обратно в браузер не отдаются.
use crate::{auth, config::{self, Override, Secrets, Settings}, util::{bad, forbidden, write_atomic, ApiResult}, App};
use axum::{extract::{ConnectInfo, State}, http::HeaderMap, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{net::SocketAddr, sync::Arc};

pub async fn status(State(app): State<Arc<App>>) -> ApiResult<Json<Value>> {
    let cfg = config::effective(&app.data);
    let secrets: Secrets = config::read_json(&app.data.join("secrets.json"));
    let (all, peer_online) = crate::models::all(&app, &cfg).await;
    let providers: Vec<Value> = all.iter().map(|p| json!({
        "id": p.id, "name": p.name, "kind": p.kind, "url": p.url, "model": p.model, "cloud": p.cloud,
        "has_key": secrets.keys.contains_key(&p.id), "kind_remote": p.kind == "peer",
        "models": p.models, "efforts": p.efforts, "service": p.service,
    })).collect();
    let data = std::fs::canonicalize(&app.data).unwrap_or_else(|_| app.data.clone());
    Ok(Json(json!({
        "title": cfg.title, "space": crate::spaces::current_name(), "providers": providers, "default_provider": cfg.default_provider,
        "vault": cfg.vault, "data_dir": data, "transcribe": crate::asr::available(&app),
        "peer_online": peer_online, "image_max_side": cfg.image_max_side, "max_images": cfg.max_images, "chat_max_files": cfg.chat_max_files, "chat_max_file_mb": cfg.chat_max_file_mb,
        "expand_chars": cfg.expand_chars, "expand_words": cfg.expand_words, "video_side": cfg.video_side, "video_kbps": cfg.video_kbps,
    })))
}

#[derive(Deserialize)]
pub struct Save {
    default_provider: Option<String>,
    id: Option<String>,
    url: Option<String>,
    model: Option<String>,
    key: Option<String>,
}

pub async fn save(State(app): State<Arc<App>>, Json(s): Json<Save>) -> ApiResult<Json<Value>> {
    let _lock = app.write_lock.lock().await;
    let path = app.data.join("settings.json");
    let mut settings: Settings = config::read_json(&path);
    if let Some(d) = s.default_provider { settings.default_provider = Some(d); }
    if let Some(id) = s.id {
        let cfg = config::effective(&app.data);
        let current = cfg.providers.iter().find(|p| p.id == id).ok_or_else(|| bad("нет такой модели"))?;
        let mut secrets: Secrets = config::read_json(&app.data.join("secrets.json"));
        let entry: &mut Override = settings.providers.entry(id.clone()).or_default();
        if let Some(url) = s.url.map(|u| u.trim().to_string()) {
            if !(url.starts_with("http://") || url.starts_with("https://")) { return Err(bad("адрес должен начинаться с http:// или https://")); }
            // Ключ не должен уехать на новый адрес.
            if url != current.url { secrets.keys.remove(&id); }
            entry.url = Some(url);
        }
        if let Some(m) = s.model.filter(|m| !m.trim().is_empty()) { entry.model = Some(m.trim().into()); }
        if let Some(k) = s.key {
            if k.trim().is_empty() { secrets.keys.remove(&id); } else { secrets.keys.insert(id, k.trim().into()); }
        }
        config::save_secrets(&app.data, &secrets)?;
    }
    write_atomic(&path, serde_json::to_string_pretty(&settings)?.as_bytes())?;
    Ok(Json(json!({ "ok": true })))
}

/// Токен для входа с других устройств — показываем только на самом компьютере с нодой.
pub async fn token(State(app): State<Arc<App>>, ConnectInfo(peer): ConnectInfo<SocketAddr>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    if !auth::is_local(peer, &headers) { return Err(forbidden("токен виден только на самой ноде")); }
    let secrets: Secrets = config::read_json(&app.data.join("secrets.json"));
    Ok(Json(json!({ "token": secrets.token, "peer": crate::mesh::primary(&app).map(|p| p.1) })))
}
