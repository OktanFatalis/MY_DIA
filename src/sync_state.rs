//! Что происходит с синхронизацией прямо сейчас и чем кончилась прошлая: плашка в настройках.
use crate::{config, mesh, swarm, sync::{self, Manifest, Peer}, sync_plan::{self, Step}, util::ApiResult, App};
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

/// check=true сравнивает эту ноду с каждой ближней нодой роя и считает, сколько файлов расходятся.
pub async fn status(State(app): State<Arc<App>>, Query(q): Query<Check>) -> ApiResult<Json<Value>> {
    let current = progress(&app).clone();
    let last: Last = config::read_json(&app.data.join("sync-last.json"));
    let s = swarm::load(&app);
    let names: Vec<String> = mesh::live(&app).nodes.values().map(|n| n.name.clone()).collect();
    let (mut pending, mut online, mut problem) = (None, None, None);
    if let (true, false, Some(s)) = (q.check, current.running, &s) {
        let targets = mesh::sync_targets(&app);
        if targets.is_empty() && !names.is_empty() { (online, problem) = (Some(false), Some("нет прямой связи ни с одной нодой роя".to_string())); }
        let root = app.vault();
        let local = tokio::task::spawn_blocking(move || sync::manifest(&root)).await??;
        for (id, name, url) in targets {
            let peer = Peer { app: &app, url, token: s.token(), node: id.clone() };
            match sync::remote_manifest(&peer, 15, "").await {
                Ok(mut remote) => {
                    let mut base: Manifest = config::read_json(&sync::state_file(&app, &id));
                    let skip: Vec<String> = crate::sync_scope::restricted(&app.vault()).into_iter().map(|p| p.0).collect();
                    for m in [&mut remote, &mut base] { m.retain(|k, _| !skip.iter().any(|p| k.starts_with(p))); }
                    let local: Manifest = local.iter().filter(|(k, _)| !skip.iter().any(|p| k.starts_with(p))).map(|(k, v)| (k.clone(), v.clone())).collect();
                    *pending.get_or_insert(0) += sync_plan::plan(&local, &remote, &base).iter().filter(|s| s.1 != Step::Agree).count();
                    online = Some(true);
                }
                Err(e) => { problem = Some(format!("{name}: {}", e.1)); online = online.or(Some(false)); }
            }
        }
    }
    Ok(Json(json!({ "peer": names.join(", "), "sharing": s.is_some(), "progress": current, "pending": pending,
        "online": online, "problem": problem, "last_at": last.at, "last_ok": last.ok, "now": now() })))
}
