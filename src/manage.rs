//! Модели другого устройства роя: список, скачать, включить, перезагрузить, выключить, удалить.
//! Действуют только модели из [[local_models]] того устройства — путей и команд по сети не передают.
use crate::{config, models, remote_speech::{answer, request}, util::{bad, ApiError, ApiResult}, App};
use axum::{extract::State, http::StatusCode, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};

#[derive(Deserialize, Serialize)]
pub struct Order { #[serde(default, skip_serializing)] node: String, #[serde(default)] id: String, action: String }

fn upstream(e: String) -> ApiError { ApiError(StatusCode::BAD_GATEWAY, e) }

/// POST /api/devices/manage — приказ этому устройству (node пустой) или пересылка выбранному.
pub async fn order(State(app): State<Arc<App>>, Json(o): Json<Order>) -> ApiResult<Json<Value>> {
    if o.node.is_empty() { return shared(State(app), Json(o)).await; }
    let builder = request(&app, &o.node, reqwest::Method::POST, "/api/llm/manage").map_err(upstream)?.json(&o).timeout(Duration::from_secs(330));
    Ok(Json(answer(builder).await.map_err(upstream)?))
}

/// POST /api/llm/manage на порту роя.
pub async fn shared(State(app): State<Arc<App>>, Json(o): Json<Order>) -> ApiResult<Json<Value>> {
    match o.action.as_str() {
        "list" => Ok(Json(super::list(State(app)).await.0)),
        "log" => Ok(Json(json!({ "lines": crate::log::last(200) }))),
        "download" | "cancel" | "delete" => super::action(State(app), Json(super::Action { id: o.id, action: o.action })).await,
        "start" | "stop" | "restart" => {
            let cfg = config::load();
            let service = cfg.local_models.iter().find(|m| m.id == o.id).and_then(|m| cfg.services.iter().find(|s| s.id == m.service))
                .ok_or_else(|| bad("этой моделью нельзя управлять"))?;
            if o.action != "start" { models::stop_service(&app, service).await.map_err(upstream)?; }
            if o.action != "stop" { models::start_service(&app, &cfg, service).await.map_err(upstream)?; }
            Ok(Json(json!({ "up": models::up(&app, &service.health).await })))
        }
        _ => Err(bad("неизвестное действие")),
    }
}
