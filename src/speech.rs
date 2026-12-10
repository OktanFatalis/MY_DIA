//! Модель распознавания речи: состояние, время загрузки, включение и выключение.
use crate::{asr, config::{self, Config, Service, Settings}, models, util::{bad, write_atomic, ApiResult}, voice, App};
use axum::{extract::State, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{sync::{Arc, MutexGuard}, time::Instant};

#[derive(Default)]
pub struct Status { since: Option<Instant>, error: String }

fn status_of(app: &App) -> MutexGuard<'_, Status> { app.speech.lock().unwrap_or_else(|e| e.into_inner()) }
fn settings(app: &App) -> Settings { config::read_json(&app.data.join("settings.json")) }

/// Выключено пользователем: тогда запись голоса не должна будить модель.
pub fn off(app: &App) -> bool { settings(app).speech_off }

/// config.toml с подставленной выбранной моделью распознавания.
pub fn config(app: &App) -> Config {
    let mut cfg = config::load();
    let chosen = settings(app).speech_model;
    if let Some(m) = chosen.and_then(|id| cfg.local_models.iter().find(|m| m.id == id && m.kind == "speech").cloned()) {
        let t = &mut cfg.transcribe;
        (t.url, t.server, t.command, t.service) = (m.url, m.server, m.command, m.service);
    }
    cfg
}

/// Какая модель из списка сейчас распознаёт; cfg — уже с подстановкой.
pub fn selected(app: &App, cfg: &Config) -> Option<String> {
    if let Some(id) = settings(app).speech_model.filter(|id| cfg.local_models.iter().any(|m| &m.id == id)) { return Some(id); }
    let t = &cfg.transcribe;
    cfg.local_models.iter().find(|m| m.kind == "speech" && m.url == t.url && m.server == t.server && m.command == t.command).map(|m| m.id.clone())
}

/// Переключает модель: прежняя выгружается, чтобы две не занимали память.
pub async fn choose(app: &Arc<App>, id: Option<String>) -> ApiResult<()> {
    if status_of(app).since.is_some() { return Err(bad("дождитесь загрузки текущей модели")); }
    crate::remote_speech::set(app, "").await?;
    let before = config(app);
    if selected(app, &before) == id { return Ok(()); }
    if let Some(s) = service(&before) {
        if models::up(app, &s.health).await { models::stop_service(app, s).await.map_err(bad)?; }
    }
    app.asr.lock().await.take();
    {
        let _lock = app.write_lock.lock().await;
        let mut s = settings(app);
        s.speech_model = id;
        s.speech_off = false;
        write_atomic(&app.data.join("settings.json"), serde_json::to_string_pretty(&s)?.as_bytes())?;
    }
    status_of(app).error.clear();
    let after = config(app);
    if mode(&after) != "command" { let _ready = action(State(app.clone()), Json(Action { action: "load".into() })).await?; }
    Ok(())
}

/// Кто распознаёт: отдельный сервер, постоянный процесс внутри ноды или разовая программа.
fn mode(cfg: &Config) -> &'static str {
    let t = &cfg.transcribe;
    if !t.url.is_empty() { "server" } else if !t.server.is_empty() { "daemon" } else if !t.command.is_empty() { "command" } else { "none" }
}

fn service(cfg: &Config) -> Option<&Service> { cfg.services.iter().find(|s| s.id == cfg.transcribe.service) }

async fn ready(app: &App, cfg: &Config) -> bool {
    match mode(cfg) {
        "server" => match service(cfg) {
            Some(s) => models::up(app, &s.health).await,
            None => models::up(app, &cfg.transcribe.url).await,
        },
        // Замок занят — процесс прямо сейчас работает.
        "daemon" => app.asr.try_lock().map_or(true, |d| d.is_some()),
        _ => false,
    }
}

/// Измеренное в прошлый раз время загрузки — по нему рисуется полоса.
fn expected(app: &App, cfg: &Config) -> f32 {
    let measured = config::read_json::<Value>(&app.data.join("speech.json"));
    measured["load_secs"].as_f64().filter(|_| measured["service"].as_str().unwrap_or("") == cfg.transcribe.service).map_or(cfg.transcribe.load_estimate_secs, |v| v as f32)
}

pub async fn status(State(app): State<Arc<App>>) -> Json<Value> {
    // Распознаёт другое устройство: здесь нечего загружать.
    if let Some((node, model)) = crate::remote_speech::chosen(&app) {
        let name = crate::mesh::live(&app).nodes.get(&node).map(|n| n.name.clone()).unwrap_or_default();
        let online = crate::mesh::base_url(&app, &node).is_some();
        return Json(json!({ "mode": "remote", "state": if online { "ready" } else { "off" }, "controllable": false, "disabled": !online,
            "error": "", "model": format!("{model} · {name}"), "remote": format!("{node}/{model}") }));
    }
    let cfg = config(&app);
    let up = ready(&app, &cfg).await;
    let (loading, error) = { let s = status_of(&app); (s.since.map(|t| t.elapsed().as_secs_f32()), s.error.clone()) };
    let off = off(&app) && mode(&cfg) != "server";
    let state = if loading.is_some() { "loading" } else if up && !off { "ready" } else if !error.is_empty() { "error" } else { "off" };
    Json(json!({ "mode": mode(&cfg), "state": state, "seconds": loading, "expected": expected(&app, &cfg),
        "controllable": mode(&cfg) != "server" || service(&cfg).is_some(), "disabled": off, "error": error,
        "model": selected(&app, &cfg).and_then(|id| cfg.local_models.iter().find(|m| m.id == id).map(|m| m.name.clone())) }))
}

async fn set_off(app: &App, off: bool) -> ApiResult<()> {
    let _lock = app.write_lock.lock().await;
    let mut s = settings(app);
    s.speech_off = off;
    write_atomic(&app.data.join("settings.json"), serde_json::to_string_pretty(&s)?.as_bytes())?;
    Ok(())
}

async fn load(app: &Arc<App>, cfg: &Config) -> Result<(), String> {
    match mode(cfg) {
        "server" => {
            let s = service(cfg).ok_or("сервер распознавания не указан в config.toml")?;
            models::start_service(app, cfg, s).await.map(|_| ())
        }
        // Полсекунды тишины заставляют процесс загрузить модель.
        "daemon" => asr::recognize(app, voice::wav(&vec![0i16; 8000]), "").await.map(|_| ()),
        _ => Err("эта модель запускается заново на каждую запись".into()),
    }
}

#[derive(Deserialize)]
pub struct Action { action: String }

pub async fn action(State(app): State<Arc<App>>, Json(a): Json<Action>) -> ApiResult<Json<Value>> {
    let cfg = config(&app);
    match a.action.as_str() {
        "load" => {
            set_off(&app, false).await?;
            if status_of(&app).since.is_none() {
                let fresh = !ready(&app, &cfg).await;
                *status_of(&app) = Status { since: Some(Instant::now()), error: String::new() };
                let job = app.clone();
                tokio::spawn(async move {
                    let Some(_open) = job.data_session().await else { status_of(&job).since = None; return };
                    let result = load(&job, &cfg).await;
                    let mut s = status_of(&job);
                    let took = s.since.take().map(|t| t.elapsed().as_secs_f32());
                    match result {
                        Ok(()) => if let (true, Some(secs)) = (fresh, took) {
                            let _ = write_atomic(&job.data.join("speech.json"), json!({ "load_secs": secs.max(0.5), "service": cfg.transcribe.service }).to_string().as_bytes());
                        },
                        Err(e) => s.error = e,
                    }
                });
            }
        }
        "unload" => {
            if status_of(&app).since.is_some() { return Err(bad("модель ещё загружается")); }
            set_off(&app, true).await?;
            status_of(&app).error.clear();
            match mode(&cfg) {
                "server" => {
                    let s = service(&cfg).ok_or_else(|| bad("сервер распознавания не указан в config.toml"))?;
                    models::stop_service(&app, s).await.map_err(bad)?;
                }
                // Процесс завершается вместе с освобождением (kill_on_drop).
                _ => { app.asr.lock().await.take(); }
            }
        }
        _ => return Err(bad("неизвестное действие")),
    }
    Ok(status(State(app)).await)
}
