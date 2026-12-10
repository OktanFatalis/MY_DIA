//! Подключение по QR без набора пароля. QR показывает только открытое устройство (в нём ключ пространства);
//! отсканировавшее подключается и дальше пароль не спрашивает. На экране входа QR не показывается.
use crate::{auth, gate, mesh, pair, spaces, swarm, swarm_api, util::{bad, ApiResult}, App};
use axum::{extract::State, routing::post, Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

pub fn routes() -> Router<Arc<App>> { Router::new().route("/api/qr", post(scanned)) }

#[derive(Deserialize)]
pub struct Scanned { link: String }

/// Подключает по отсканированному коду и открывает это устройство.
async fn scanned(State(app): State<Arc<App>>, Json(q): Json<Scanned>) -> ApiResult<Json<Value>> {
    let link = q.link.trim();
    let (urls, key, fp) = pair::parse_link(link).ok_or_else(|| bad("это не QR MY_DIA"))?;
    // Запертое устройство открывается только своим ключом: чужой QR не должен снять пароль.
    let mine = swarm::load(&app);
    if gate::closed(&app) && !mine.as_ref().is_some_and(|s| auth::same(&s.key, &key)) {
        return Err(bad("этот QR от другого пространства — сначала введите пароль"));
    }
    let joined = match mine {
        Some(s) if s.key == key => s.name,
        _ => swarm_api::join(&app, key, "", urls, Some(fp)).await?,
    };
    spaces::trust(&app, true)?;
    if let Some(s) = swarm::load(&app) {
        for (_, _, url) in mesh::reachable(&app) { spaces::pull(&app, &url, &s.token()).await; }
    }
    Ok(Json(json!({ "joined": joined })))
}
