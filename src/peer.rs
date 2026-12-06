//! Базы другой ноды из чата: список, поиск и чтение без полной синхронизации.
use crate::{config::{self, Secrets}, search::{self, Hit}, util::{bad, ApiError, ApiResult}, vault, App};
use axum::{extract::{Query, State}, http::StatusCode, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};

fn request(app: &App, method: reqwest::Method, route: &str, wait: u64) -> Result<reqwest::RequestBuilder, String> {
    let s: Secrets = config::read_json(&app.data.join("secrets.json"));
    if s.peer_url.is_empty() { return Err("другая нода не подключена".into()); }
    Ok(app.http.request(method, format!("{}{route}", s.peer_url.trim_end_matches('/'))).bearer_auth(s.peer_token).timeout(Duration::from_secs(wait)))
}

async fn send(builder: reqwest::RequestBuilder) -> Result<reqwest::Response, String> {
    let res = builder.send().await.map_err(|e| format!("другая нода недоступна: {}", e.without_url()))?;
    if !res.status().is_success() { return Err(format!("другая нода ответила {} (возможно, на ней старая версия)", res.status())); }
    Ok(res)
}

async fn json_of<T: serde::de::DeserializeOwned>(builder: reqwest::RequestBuilder) -> Result<T, String> {
    send(builder).await?.json().await.map_err(|e| e.without_url().to_string())
}

pub async fn search(app: &App, q: &str, bases: &[String], limit: usize) -> Result<Vec<Hit>, String> {
    json_of(request(app, reqwest::Method::POST, "/api/llm/search", 20)?.json(&json!({ "q": q, "bases": bases, "limit": limit }))).await
}

fn upstream(e: String) -> ApiError { ApiError(StatusCode::BAD_GATEWAY, e) }

pub async fn bases(State(app): State<Arc<App>>) -> ApiResult<Json<Value>> {
    let list: Value = json_of(request(&app, reqwest::Method::GET, "/api/llm/bases", 6).map_err(upstream)?).await.map_err(upstream)?;
    Ok(Json(list))
}

#[derive(Deserialize)]
pub struct Base { base: String }

/// Файлы одной базы другой ноды.
pub async fn tree(State(app): State<Arc<App>>, Query(q): Query<Base>) -> ApiResult<Json<Vec<String>>> {
    if !vault::is_scope(&q.base) { return Err(bad("нет такой базы")); }
    let all: std::collections::BTreeMap<String, String> = json_of(request(&app, reqwest::Method::GET, "/api/sync/manifest", 60).map_err(upstream)?).await.map_err(upstream)?;
    Ok(Json(all.into_keys().filter(|p| vault::scope_of(p) == q.base && !p.ends_with(".words.json")).take(5000).collect()))
}

#[derive(Deserialize)]
pub struct FileQ { path: String }

pub async fn file(State(app): State<Arc<App>>, Query(q): Query<FileQ>) -> ApiResult<Json<Value>> {
    let builder = request(&app, reqwest::Method::GET, "/api/raw", 30).map_err(upstream)?.query(&[("path", q.path.as_str())]);
    let res = send(builder).await.map_err(upstream)?;
    if res.content_length().is_some_and(|n| n > 2_000_000) { return Err(bad("файл слишком большой для просмотра")); }
    let bytes = res.bytes().await.map_err(|e| upstream(e.without_url().to_string()))?;
    let content = String::from_utf8(bytes.to_vec()).map_err(|_| bad("это не текстовый файл"))?;
    Ok(Json(json!({ "content": content })))
}

// --- сторона, у которой спрашивают (порт синхронизации) ---

#[derive(Deserialize)]
pub struct Ask { q: String, #[serde(default)] bases: Vec<String>, #[serde(default)] limit: usize }

pub async fn shared_search(State(app): State<Arc<App>>, Json(mut a): Json<Ask>) -> ApiResult<Json<Vec<Hit>>> {
    a.bases.retain(|b| vault::is_scope(b));
    // Пустой список после отсева означал бы «искать везде» — чужой ноде такое не отдаём по ошибке.
    if a.bases.is_empty() { return Err(bad("не выбраны базы")); }
    crate::index::rescan(&app).await?;
    Ok(Json(search::search(&app, &a.q, &a.bases, a.limit.clamp(1, 24)).await?))
}
