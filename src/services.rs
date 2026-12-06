//! Запуск и остановка локальных серверов моделей. Команды берутся только из config.toml.
use crate::{config, models, util::{bad, ApiError, ApiResult}};
use axum::{extract::State, http::StatusCode, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;
use models::up;

pub async fn list(State(app): State<Arc<crate::App>>) -> Json<Vec<Value>> {
    let mut out = Vec::new();
    for s in config::load().services {
        out.push(json!({ "id": s.id, "name": s.name, "up": up(&app, &s.health).await }));
    }
    Json(out)
}

#[derive(Deserialize)]
pub struct Control { id: String, start: bool }

pub async fn control(State(app): State<Arc<crate::App>>, Json(c): Json<Control>) -> ApiResult<Json<Value>> {
    let cfg = config::load();
    let service = cfg.services.iter().find(|s| s.id == c.id).ok_or_else(|| bad("нет такого сервера"))?.clone();
    if service.stop.is_empty() { return Err(bad("команда не задана в config.toml")); }
    let result = if c.start { models::start_service(&app, &cfg, &service).await } else { models::stop_service(&app, &service).await };
    let text = result.map_err(|e| ApiError(StatusCode::BAD_GATEWAY, e))?;
    app.set_embed_error(None);
    app.reindex.notify_one();
    Ok(Json(json!({ "message": text.trim(), "up": up(&app, &service.health).await })))
}
