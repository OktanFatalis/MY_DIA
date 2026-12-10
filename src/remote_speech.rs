//! Распознавание речи на другом устройстве роя и управление его моделями (включить, выключить).
use crate::{asr::{self, Heard}, config::{self, Settings}, local_models, mesh, models, swarm, util::{bad, write_atomic, ApiError, ApiResult}, App};
use axum::{body::Bytes, extract::{Query, State}, http::StatusCode, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};

/// (нода, модель), если выбрано распознавание на другом устройстве.
pub fn chosen(app: &App) -> Option<(String, String)> {
    let s: Settings = config::read_json(&app.data.join("settings.json"));
    s.speech_remote.split_once('/').map(|(n, m)| (n.to_string(), m.to_string()))
}

pub async fn set(app: &App, value: &str) -> ApiResult<()> {
    let _lock = app.write_lock.lock().await;
    let path = app.data.join("settings.json");
    let mut s: Settings = config::read_json(&path);
    s.speech_remote = value.to_string();
    write_atomic(&path, serde_json::to_string_pretty(&s)?.as_bytes())?;
    Ok(())
}

fn upstream(e: impl Into<String>) -> ApiError { ApiError(StatusCode::BAD_GATEWAY, e.into()) }

pub(crate) fn request(app: &App, node: &str, method: reqwest::Method, route: &str) -> Result<reqwest::RequestBuilder, String> {
    let s = swarm::load(app).ok_or("это устройство не в пространстве")?;
    let url = mesh::base_url(app, node).ok_or("устройство с этой моделью сейчас недоступно")?;
    Ok(app.http.request(method, format!("{url}{route}")).bearer_auth(s.token()).header("x-mydia", "1"))
}

pub(crate) async fn answer(builder: reqwest::RequestBuilder) -> Result<Value, String> {
    let res = builder.send().await.map_err(|e| crate::mesh_net::why(&e))?;
    let ok = res.status().is_success();
    let body: Value = res.json().await.map_err(|_| "другое устройство ответило непонятно (возможно, там старая версия)")?;
    if ok { Ok(body) } else { Err(body["error"].as_str().unwrap_or("другое устройство отказало").to_string()) }
}

/// None — выбрана своя модель.
pub async fn recognize(app: &App, wav: Vec<u8>, lang: &str) -> Option<Result<Heard, String>> {
    let (node, model) = chosen(app)?;
    Some(async {
        let builder = request(app, &node, reqwest::Method::POST, "/api/llm/transcribe")?.query(&[("model", model.as_str()), ("lang", lang)])
            .header("content-type", "audio/wav").timeout(Duration::from_secs(320)).body(wav);
        asr::from_json(&answer(builder).await?).ok_or_else(|| "непонятный ответ распознавания".to_string())
    }.await)
}

#[derive(Deserialize)]
pub struct Choice { #[serde(default)] node: String, #[serde(default)] model: String }

/// Выбор в чате: модель другого устройства (пустая нода — вернуться к своей).
pub async fn choose(State(app): State<Arc<App>>, Json(c): Json<Choice>) -> ApiResult<Json<Value>> {
    let plain = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
    if !c.node.is_empty() && !(plain(&c.node) && plain(&c.model)) { return Err(bad("нет такой модели")); }
    set(&app, &if c.node.is_empty() { String::new() } else { format!("{}/{}", c.node, c.model) }).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct Power { #[serde(default)] node: String, service: String, start: bool }

/// Включить или выключить модель на другом устройстве.
pub async fn power(State(app): State<Arc<App>>, Json(p): Json<Power>) -> ApiResult<Json<Value>> {
    let builder = request(&app, &p.node, reqwest::Method::POST, "/api/llm/power").map_err(upstream)?
        .json(&json!({ "service": p.service, "start": p.start })).timeout(Duration::from_secs(330));
    Ok(Json(answer(builder).await.map_err(upstream)?))
}

// --- сторона, у которой просят (порт роя) ---

/// Модели распознавания этого устройства, установленные и готовые к работе.
pub async fn offered(app: &App) -> Vec<Value> {
    let cfg = config::load();
    let mut out = Vec::new();
    for m in cfg.local_models.iter().filter(|m| m.kind == "speech" && local_models::installed(m)) {
        let service = cfg.services.iter().find(|s| s.id == m.service);
        let up = match service { Some(s) => models::up(app, &s.health).await, None => false };
        out.push(json!({ "id": m.id, "name": m.name, "service": service.map(|s| s.id.clone()).unwrap_or_default(), "up": up }));
    }
    out
}

/// Только серверы языковых моделей и распознавания, которые это устройство и так предлагает другим.
pub async fn shared_power(State(app): State<Arc<App>>, Json(p): Json<Power>) -> ApiResult<Json<Value>> {
    let cfg = config::effective(&app.data);
    let offered = cfg.providers.iter().any(|m| m.kind == "openai" && !m.cloud && m.service == p.service)
        || cfg.local_models.iter().any(|m| m.kind == "speech" && m.service == p.service);
    let service = cfg.services.iter().find(|s| s.id == p.service && offered).ok_or_else(|| bad("этой моделью нельзя управлять по сети"))?;
    if p.start { models::start_service(&app, &cfg, service).await } else { models::stop_service(&app, service).await }.map_err(upstream)?;
    Ok(Json(json!({ "up": models::up(&app, &service.health).await })))
}

#[derive(Deserialize)]
pub struct Which { model: String, #[serde(default)] lang: String }

pub async fn shared_transcribe(State(app): State<Arc<App>>, Query(q): Query<Which>, body: Bytes) -> ApiResult<Json<Value>> {
    if q.lang.len() > 3 || !q.lang.bytes().all(|b| b.is_ascii_lowercase()) { return Err(bad("неизвестный язык")); }
    if crate::voice::samples(&body).is_none() { return Err(bad("нужен WAV: 16 кГц, моно, 16 бит")); }
    let cfg = config::load();
    let m = cfg.local_models.iter().find(|m| m.id == q.model && m.kind == "speech" && local_models::installed(m)).ok_or_else(|| bad("этой модели здесь нет"))?;
    let mut t = cfg.transcribe.clone();
    (t.url, t.server, t.command, t.service) = (m.url.clone(), m.server.clone(), m.command.clone(), m.service.clone());
    if let Some(s) = cfg.services.iter().find(|s| s.id == t.service) {
        if !models::up(&app, &s.health).await { models::start_service(&app, &cfg, s).await.map_err(upstream)?; }
    }
    let heard = asr::recognize_with(&app, t, body.to_vec(), &q.lang).await.map_err(upstream)?;
    Ok(Json(json!({ "text": heard.text, "words": heard.words })))
}
