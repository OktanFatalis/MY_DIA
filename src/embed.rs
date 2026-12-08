//! Кто считает векторы базы: эта нода или сопряжённая (например, ноутбук для телефона).
//! Ключ модели в индексе: имя своей модели или "peer:имя" для модели другой ноды.
use crate::{config::{self, Settings}, llm, mesh, models, swarm, util::{bad, write_atomic, ApiError, ApiResult}, vault, App};
use axum::{extract::State, http::StatusCode, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};

pub const PEER: &str = "peer:";

fn settings(app: &App) -> Settings { config::read_json(&app.data.join("settings.json")) }

/// Переносит выбор из настроек в индекс: по этой таблице запросы знают, чьи векторы нужны базе.
pub fn sync_table(app: &App) -> rusqlite::Result<()> {
    let chosen = settings(app).base_engines;
    let db = app.db();
    db.execute("DELETE FROM engines", [])?;
    for (base, model) in chosen { db.execute("INSERT INTO engines(base, model) VALUES(?1,?2)", [base, model])?; }
    Ok(())
}

/// Считает векторы моделью с данным ключом. query = true — это поисковый запрос, а не текст базы.
pub async fn vectors(app: &App, model: &str, texts: &[&str], query: bool) -> Result<Vec<Vec<f32>>, String> {
    let cfg = config::load().embeddings;
    if !model.starts_with(PEER) {
        let prefixed: Vec<String> = texts.iter().map(|t| if query { format!("{}{t}", cfg.query_prefix) } else { t.to_string() }).collect();
        let refs: Vec<&str> = prefixed.iter().map(String::as_str).collect();
        return llm::embed(&app.http, &cfg, app.embed_key().as_deref(), &refs).await;
    }
    let s = swarm::load(app).ok_or("эта нода не в рое")?;
    // Сначала основная нода, затем остальные по близости: векторы посчитает любая с той же моделью.
    let mut nodes = mesh::reachable(app);
    if let Some(first) = mesh::primary(app) { nodes.retain(|n| n.0 != first.0); nodes.insert(0, first); }
    let mut problem = "нет связи с нодами роя".to_string();
    for (_, name, url) in nodes {
        match peer_vectors(app, &s.token(), &url, model, texts, query).await {
            Ok(v) => return Ok(v),
            Err(e) => problem = format!("{name}: {e}"),
        }
    }
    Err(problem)
}

async fn peer_vectors(app: &App, token: &str, url: &str, model: &str, texts: &[&str], query: bool) -> Result<Vec<Vec<f32>>, String> {
    // Запрос поиска не должен долго ждать выключенный ноутбук.
    let wait = Duration::from_secs(if query { 8 } else { 600 });
    let builder = app.http.post(format!("{url}/api/llm/embeddings")).bearer_auth(token).header("x-mydia", "1");
    let res = builder.json(&json!({ "input": texts, "query": query })).timeout(wait).send().await
        .map_err(|e| format!("нода недоступна: {}", e.without_url()))?;
    if !res.status().is_success() { return Err(format!("другая нода ответила {}", res.status())); }
    let body: Value = res.json().await.map_err(|e| e.without_url().to_string())?;
    if format!("{PEER}{}", body["model"].as_str().unwrap_or("")) != model {
        return Err("на ноде другая модель эмбеддингов — выберите модель для базы заново".into());
    }
    let out: Vec<Vec<f32>> = serde_json::from_value(body["data"].clone()).map_err(|_| "непонятный ответ другой ноды")?;
    if out.len() != texts.len() { return Err("число векторов не совпало".into()); }
    Ok(out)
}

async fn peer_model(app: &App) -> Result<String, String> {
    let s = swarm::load(app).ok_or("сначала создайте хранилище или подключитесь к рою в «Настройках»")?;
    let (_, _, url) = mesh::primary(app).ok_or("нет связи ни с одной нодой роя")?;
    let res = app.http.get(format!("{url}/api/llm/embeddings")).bearer_auth(s.token())
        .timeout(Duration::from_secs(5)).send().await.and_then(|r| r.error_for_status())
        .map_err(|e| format!("другая нода недоступна или старой версии: {}", e.without_url()))?;
    let body: Value = res.json().await.map_err(|e| e.without_url().to_string())?;
    body["model"].as_str().filter(|m| !m.is_empty()).map(String::from).ok_or_else(|| "на другой ноде эмбеддинги выключены".into())
}

#[derive(Deserialize)]
pub struct Choose { id: String, engine: String }

/// Выбор из интерфейса: "local" или "peer".
pub async fn choose(State(app): State<Arc<App>>, Json(c): Json<Choose>) -> ApiResult<Json<Value>> {
    if !vault::is_scope(&c.id) { return Err(bad("нет такой базы")); }
    let model = match c.engine.as_str() {
        "local" => None,
        "peer" => Some(format!("{PEER}{}", peer_model(&app).await.map_err(|e| ApiError(StatusCode::BAD_GATEWAY, e))?)),
        _ => return Err(bad("неизвестный вариант")),
    };
    {
        let _lock = app.write_lock.lock().await;
        let mut s = settings(&app);
        match &model { Some(m) => s.base_engines.insert(c.id, m.clone()), None => s.base_engines.remove(&c.id) };
        write_atomic(&app.data.join("settings.json"), serde_json::to_string_pretty(&s)?.as_bytes())?;
    }
    sync_table(&app)?;
    app.set_peer_error(None);
    app.reindex.notify_one();
    Ok(Json(json!({ "ok": true })))
}

// --- сторона ноутбука: маршруты на порту синхронизации ---

pub async fn shared_info() -> Json<Value> { Json(json!({ "model": config::load().embeddings.model })) }

#[derive(Deserialize)]
pub struct Shared { input: Vec<String>, #[serde(default)] query: bool }

pub async fn shared(State(app): State<Arc<App>>, Json(s): Json<Shared>) -> ApiResult<Json<Value>> {
    let cfg = config::load();
    let model = cfg.embeddings.model.clone();
    if model.is_empty() { return Err(bad("эмбеддинги выключены")); }
    if s.input.is_empty() || s.input.len() > 64 { return Err(bad("от 1 до 64 текстов")); }
    let upstream = |e: String| ApiError(StatusCode::BAD_GATEWAY, e);
    // Если сервер векторов не запущен — запускаем.
    if let Some(service) = cfg.services.iter().find(|x| x.id == cfg.embeddings.service) {
        if !models::up(&app, &service.health).await { models::start_service(&app, &cfg, service).await.map_err(upstream)?; }
    }
    let texts: Vec<&str> = s.input.iter().map(String::as_str).collect();
    let data = vectors(&app, &model, &texts, s.query).await.map_err(upstream)?;
    Ok(Json(json!({ "model": model, "data": data })))
}
