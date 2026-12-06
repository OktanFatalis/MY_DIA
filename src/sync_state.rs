//! Что происходит с синхронизацией прямо сейчас и чем кончилась прошлая: плашка в настройках.
use crate::{config::{self, Secrets}, sync::{self, Manifest, Peer, Step}, util::ApiResult, App};
use axum::{extract::{Query, State}, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::{Arc, MutexGuard};

#[derive(Default, Clone, Serialize)]
pub struct Progress {
    pub running: bool,
    pub done: usize,
    pub total: usize,
    pub current: String,
    pub error: String,
    /// Когда в последний раз к этой ноде обращалась другая (секунды Unix).
    pub incoming: i64,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Last { pub at: i64, pub ok: bool }

pub fn progress(app: &App) -> MutexGuard<'_, Progress> { app.syncing.lock().unwrap_or_else(|e| e.into_inner()) }
pub fn now() -> i64 { chrono::Utc::now().timestamp() }
pub fn touched(app: &App) { progress(app).incoming = now(); }

#[derive(Deserialize)]
pub struct Check { #[serde(default)] check: bool }

/// check=true сравнивает обе ноды и считает, сколько файлов расходятся.
pub async fn status(State(app): State<Arc<App>>, Query(q): Query<Check>) -> ApiResult<Json<Value>> {
    let secrets: Secrets = config::read_json(&app.data.join("secrets.json"));
    let current = progress(&app).clone();
    let last: Last = config::read_json(&app.data.join("sync-last.json"));
    let (mut pending, mut online, mut problem) = (None, None, None);
    if q.check && !current.running && !secrets.peer_url.is_empty() {
        let url = secrets.peer_url.trim_end_matches('/').to_string();
        let peer = Peer { app: &app, url: url.clone(), token: secrets.peer_token.clone() };
        match sync::remote_manifest(&peer, 15).await {
            Ok(remote) => {
                let root = app.vault();
                let local = tokio::task::spawn_blocking(move || sync::manifest(&root)).await??;
                let base: Manifest = config::read_json(&sync::state_file(&app, &url));
                pending = Some(sync::plan(&local, &remote, &base).iter().filter(|s| s.1 != Step::Agree).count());
                online = Some(true);
            }
            Err(e) => (online, problem) = (Some(false), Some(e.1)),
        }
    }
    Ok(Json(json!({ "peer": secrets.peer_url, "sharing": secrets.sharing, "progress": current, "pending": pending,
        "online": online, "problem": problem, "last_at": last.at, "last_ok": last.ok, "now": now() })))
}
