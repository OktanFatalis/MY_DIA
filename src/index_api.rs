//! Наблюдение за индексом и управление им: прогресс, пауза, пересборка.
use crate::{config, util::{bad, ApiResult}, App};
use axum::{extract::State, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::{atomic::Ordering, Arc};

/// Вектор куска есть, если посчитан моделью, назначенной его базе.
const DONE: &str = "EXISTS (SELECT 1 FROM cache v WHERE v.hash = c.hash AND v.model = COALESCE((SELECT model FROM engines e WHERE e.base = c.base), ?1))";

pub async fn status(State(app): State<Arc<App>>) -> ApiResult<Json<Value>> {
    let model = config::load().embeddings.model;
    let (files, chunks, vectors): (i64, i64, i64) = app.db().query_row(
        &format!("SELECT (SELECT count(*) FROM files), (SELECT count(*) FROM chunks), (SELECT count(*) FROM chunks c WHERE {DONE})"),
        [&model], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    // Сколько файлов уже целиком получили векторы.
    let ready: i64 = app.db().query_row(
        &format!("SELECT count(*) FROM files f WHERE NOT EXISTS (SELECT 1 FROM chunks c WHERE c.path = f.path AND NOT {DONE})"),
        [&model], |r| r.get(0))?;
    let current: Option<String> = app.db().query_row(&format!("SELECT c.path FROM chunks c WHERE NOT {DONE} LIMIT 1"), [&model], |r| r.get(0)).ok();
    let error = app.embed_error().or_else(|| app.peer_error().map(|e| format!("эмбеддинги другой ноды: {e}")));
    Ok(Json(json!({ "files": files, "chunks": chunks, "vectors": vectors, "ready": ready, "current": current,
        "model": model, "paused": app.paused.load(Ordering::Relaxed), "error": error })))
}

#[derive(Deserialize)]
pub struct Action { action: String }

pub async fn action(State(app): State<Arc<App>>, Json(a): Json<Action>) -> ApiResult<Json<Value>> {
    match a.action.as_str() {
        "pause" => app.paused.store(true, Ordering::Relaxed),
        "resume" => app.paused.store(false, Ordering::Relaxed),
        "rebuild" => {
            app.db().execute_batch("DELETE FROM fts; DELETE FROM cache; DELETE FROM chunks; DELETE FROM links; DELETE FROM files;")?;
            app.paused.store(false, Ordering::Relaxed);
        }
        _ => return Err(bad("неизвестное действие")),
    }
    app.set_embed_error(None);
    app.set_peer_error(None);
    app.reindex.notify_one();
    status(State(app)).await
}
