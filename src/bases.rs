//! Пользовательские тематические базы: папки vault/bases/<имя>.
use crate::{config, util::{conflict, ApiResult}, vault, App};
use axum::{extract::State, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

fn counts(app: &App, scope: &str, model: &str) -> ApiResult<(i64, i64, String)> {
    let db = app.db();
    let used: String = db.query_row("SELECT model FROM engines WHERE base=?1", [scope], |r| r.get(0)).unwrap_or_else(|_| model.to_string());
    let (files, pending) = db.query_row(
        "SELECT count(DISTINCT path), count(DISTINCT CASE WHEN hash NOT IN (SELECT hash FROM cache WHERE model=?2) THEN path END)
         FROM chunks WHERE base=?1", [scope, &used], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok((files, pending, used))
}

pub async fn list(State(app): State<Arc<App>>) -> ApiResult<Json<Vec<Value>>> {
    let model = config::load().embeddings.model;
    let mut scopes = vec![("notes".to_string(), "Заметки".to_string()), ("calendar".into(), "Календарь".into()), ("archive".into(), "Архив".into()), ("chats".into(), "Чаты ИИ".into())];
    let mut own: Vec<String> = std::fs::read_dir(app.vault().join("bases"))?.flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir())).map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| !n.starts_with('.')).collect();
    own.sort();
    scopes.extend(own.into_iter().map(|n| (format!("bases/{n}"), n)));
    let mut out = Vec::new();
    for (id, name) in scopes {
        let (files, pending, used) = counts(&app, &id, &model)?;
        out.push(json!({ "id": id, "name": name, "files": files, "pending": if used.is_empty() { 0 } else { pending }, "own": id.starts_with("bases/"),
            "engine": if used.starts_with(crate::embed::PEER) { "peer" } else { "local" }, "model": used }));
    }
    Ok(Json(out))
}

#[derive(Deserialize)]
pub struct New { name: String }

pub async fn create(State(app): State<Arc<App>>, Json(n): Json<New>) -> ApiResult<Json<Value>> {
    let name = vault::safe_name(&n.name);
    let full = vault::resolve(&app.vault(), &format!("bases/{name}"))?;
    if full.exists() { return Err(conflict("такая база уже есть")); }
    std::fs::create_dir_all(full)?;
    Ok(Json(json!({ "id": format!("bases/{name}") })))
}
