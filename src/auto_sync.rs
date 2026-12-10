//! Автоматическая синхронизация: режим, интервал и разрешённая сеть.
use crate::{config::{self, Config, Settings}, mesh, swarm, sync, util::{bad, write_atomic, ApiResult}, vault, App};
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{sync::Arc, time::{Duration, Instant}};

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Debug)]
pub struct Plan {
    pub auto: bool,
    /// Раз в столько минут; 0 — в реальном времени.
    pub every_mins: u64,
    pub wifi_only: bool,
}

pub fn plan(cfg: &Config, s: &Settings) -> Plan {
    // Устройства роя синхронизируются сами (0 минут — в реальном времени). По мобильной сети тоже:
    // тяжёлые файлы всё равно ждут Wi-Fi (mesh.mobile_max_mb).
    s.sync.unwrap_or(Plan { auto: true, every_mins: cfg.sync_interval_mins, wifi_only: false })
}

fn current(app: &App) -> Plan { plan(&config::load(), &config::read_json(&app.data.join("settings.json"))) }

/// "wifi", "mobile", "none" или "unknown". Телефонное приложение пишет это в файл; на ноутбуке файла нет.
pub fn network(app: &App) -> String {
    let text = std::fs::read_to_string(app.data.join("network")).unwrap_or_default();
    match text.trim() { v @ ("wifi" | "mobile" | "none") => v.to_string(), _ => "unknown".to_string() }
}

/// Предел размера файла сейчас: по мобильной сети тяжёлые файлы (аудио, видео, фото) ждут Wi-Fi.
pub fn mobile_limit(app: &App) -> Option<u64> {
    (network(app) == "mobile").then(|| config::load().mesh.mobile_max_mb.max(1) * 1024 * 1024)
}

/// Слишком тяжёлый для мобильной сети файл: такая ошибка не считается сбоем, файл просто ждёт Wi-Fi.
pub fn too_big(size: u64, limit: u64) -> crate::util::ApiError {
    crate::util::ApiError(axum::http::StatusCode::PAYLOAD_TOO_LARGE, format!("{} МБ — ждёт Wi-Fi (по мобильной сети до {} МБ)", size / 1048576, limit / 1048576))
}

/// Новое сообщение или файл: синхронизировать сразу, не дожидаясь интервала.
static KICK: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
pub fn kick() { KICK.store(true, std::sync::atomic::Ordering::Relaxed); }

/// Можно ли сейчас синхронизироваться в этой сети.
pub fn allowed(plan: Plan, network: &str) -> bool { network != "none" && !(plan.wifi_only && network == "mobile") }

pub async fn get(State(app): State<Arc<App>>) -> Json<Value> {
    let p = current(&app);
    let net = network(&app);
    Json(json!({ "plan": p, "network": net, "allowed": allowed(p, &net), "mobile_max_mb": config::load().mesh.mobile_max_mb }))
}

pub async fn save(State(app): State<Arc<App>>, Json(p): Json<Plan>) -> ApiResult<Json<Value>> {
    if p.every_mins > 10_080 { return Err(bad("интервал не больше недели")); }
    {
        let _lock = app.write_lock.lock().await;
        let path = app.data.join("settings.json");
        let mut s: Settings = config::read_json(&path);
        s.sync = Some(p);
        write_atomic(&path, serde_json::to_string_pretty(&s)?.as_bytes())?;
    }
    Ok(get(State(app)).await)
}

/// Отпечаток своей базы: меняется при любой правке, без чтения файлов.
fn fingerprint(app: &App) -> (usize, i64, u64) {
    vault::list(&app.vault()).iter().filter(|e| !e.dir).fold((0, 0, 0), |(n, t, size), e| (n + 1, t.max(e.mtime), size + e.size))
}

/// Пора ли: по интервалу, а в реальном времени — сразу после своей правки и регулярно ради чужих.
pub fn due(p: Plan, since: Duration, changed: bool, failed: bool, realtime_secs: u64) -> bool {
    if p.every_mins > 0 { return since >= Duration::from_secs(p.every_mins * 60); }
    let regular = Duration::from_secs(realtime_secs.max(10));
    // Если другая нода не отвечает, не стучимся после каждой правки.
    since >= regular || (changed && !failed && since >= Duration::from_secs(5))
}

pub async fn background(app: Arc<App>) {
    let (mut last, mut seen, mut failed) = (Instant::now(), None, false);
    loop {
        tokio::time::sleep(Duration::from_secs(5)).await;
        let p = current(&app);
        if !p.auto || !allowed(p, &network(&app)) { continue; }
        let Some(_open) = app.data_session().await else { continue };
        if swarm::load(&app).is_none() || mesh::sync_targets(&app).is_empty() { continue; }
        let now = (p.every_mins == 0).then(|| fingerprint(&app));
        let kicked = KICK.swap(false, std::sync::atomic::Ordering::Relaxed);
        if !kicked && !due(p, last.elapsed(), now != seen, failed, config::load().sync_realtime_secs) { continue; }
        failed = match sync::run(&app, false).await {
            Ok(_) => false,
            Err(e) => { crate::log!("sync", "автосинхронизация: {}", e.1); true }
        };
        last = Instant::now();
        seen = (p.every_mins == 0).then(|| fingerprint(&app));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn schedule_and_network_rules() {
        let live = Plan { auto: true, every_mins: 0, wifi_only: true };
        let hourly = Plan { every_mins: 60, ..live };
        let s = Duration::from_secs;
        assert!(due(live, s(6), true, false, 60) && !due(live, s(6), false, false, 60) && due(live, s(61), false, false, 60));
        assert!(!due(live, s(6), true, true, 60));
        assert!(!due(hourly, s(600), true, false, 60) && due(hourly, s(3600), false, false, 60));
        assert!(!allowed(live, "mobile") && allowed(live, "wifi") && allowed(live, "unknown") && !allowed(live, "none"));
        assert!(allowed(Plan { wifi_only: false, ..live }, "mobile"));
    }
}
