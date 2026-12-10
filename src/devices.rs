//! Устройства роя и их языковые модели: что установлено и в каком состоянии
//! (off — не в памяти, idle — в памяти и ждёт, busy — отвечает прямо сейчас, cloud — облачная).
use crate::{asr::expand, config::{self, Config, Provider, Secrets}, local_models, mesh, models, swarm, App};
use axum::{extract::State, Json};
use serde_json::{json, Value};
use std::{collections::HashMap, path::Path, sync::{Arc, Mutex, MutexGuard, OnceLock}, time::Duration};

fn counters() -> MutexGuard<'static, HashMap<String, usize>> {
    static BUSY: OnceLock<Mutex<HashMap<String, usize>>> = OnceLock::new();
    BUSY.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

/// Пока значение живо, модель считается отвечающей.
pub struct Busy(String);
impl Drop for Busy {
    fn drop(&mut self) { if let Some(n) = counters().get_mut(&self.0) { *n = n.saturating_sub(1); } }
}
pub fn busy(id: &str) -> Busy {
    *counters().entry(id.to_string()).or_default() += 1;
    Busy(id.to_string())
}
fn working(id: &str) -> bool { counters().get(id).is_some_and(|n| *n > 0) }

pub fn kind() -> &'static str {
    if std::env::var_os("MYDIA_LIB").is_some() { "phone" }
    else if std::env::var("MYDIA_NAME").is_ok_and(|n| n == "server") || Path::new("/.dockerenv").exists() { "server" }
    else { "laptop" }
}

fn program_exists(name: &str) -> bool {
    if name.contains('/') { return Path::new(name).is_file(); }
    let local = std::env::var_os("HOME").map(|h| Path::new(&h).join(".local/bin"));
    std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect::<Vec<_>>()).unwrap_or_default().into_iter().chain(local).any(|d| d.join(name).is_file())
}

fn claude_signed_in() -> bool {
    if ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"].iter().any(|v| std::env::var(v).is_ok_and(|s| !s.is_empty())) { return true; }
    let dir = std::env::var("CLAUDE_CONFIG_DIR").unwrap_or_else(|_| expand("{home}/.claude"));
    Path::new(&dir).join(".credentials.json").is_file()
}

async fn sees_images(app: &App, p: &Provider, key: Option<&String>) -> bool {
    let url = format!("{}/props", p.url.trim_end_matches('/').trim_end_matches("/v1"));
    let mut request = app.http.get(url).timeout(Duration::from_millis(900));
    if let Some(k) = key { request = request.bearer_auth(k); }
    let Ok(res) = request.send().await else { return false };
    res.json::<Value>().await.is_ok_and(|v| v["modalities"]["vision"] == true)
}

async fn ollama_loaded(app: &App, base: &str, model: &str) -> bool {
    let Ok(res) = app.http.get(format!("{base}/api/ps")).timeout(Duration::from_millis(900)).send().await else { return false };
    res.json::<Value>().await.is_ok_and(|v| v["models"].as_array().is_some_and(|l| l.iter().any(|m| m["name"] == model)))
}

/// Скачанные модели телефона записывает приложение: нода сама их не видит.
fn phone_variants() -> Vec<Value> {
    if kind() != "phone" { return Vec::new(); }
    config::read_json(&std::path::PathBuf::from(expand("{files}/phone-models.json")))
}

fn entry(p: &Provider, name: &str, state: &str, vision: bool) -> Value {
    json!({ "id": p.id, "name": name, "cloud": p.cloud, "kind": p.kind, "state": state, "vision": vision,
        "service": p.service, "models": p.models, "efforts": p.efforts, "base": p.model })
}

/// Модели этой ноды, которыми действительно можно пользоваться (ненастроенные и неустановленные не показываются).
pub async fn own(app: &App, cfg: &Config) -> Vec<Value> {
    let secrets: Secrets = config::read_json(&app.data.join("secrets.json"));
    let mut out = Vec::new();
    for p in &cfg.providers {
        let busy = working(&p.id);
        match p.kind.as_str() {
            "claude-code" if program_exists(&cfg.claude_bin) => {
                let state = if busy { "busy" } else if claude_signed_in() { "cloud" } else { "auth" };
                out.push(entry(p, &p.name, state, true));
            }
            "qwen-code" if program_exists(&crate::harness::load().qwen_bin) => {
                let service = cfg.services.iter().find(|s| s.id == crate::harness::backend(cfg, p).service);
                let up = match service { Some(s) => models::up(app, &s.health).await, None => false };
                out.push(entry(p, &p.name, if busy { "busy" } else if up { "idle" } else { "off" }, false));
            }
            "anthropic" => {
                let state = if busy { "busy" } else if secrets.keys.contains_key(&p.id) { "cloud" } else { "key" };
                out.push(entry(p, &p.name, state, true));
            }
            "openai" if p.cloud => out.push(entry(p, &p.name, if busy { "busy" } else { "cloud" }, false)),
            "openai" => {
                let service = cfg.services.iter().find(|s| s.id == p.service);
                let health = service.map_or_else(|| format!("{}/health", p.url.trim_end_matches('/').trim_end_matches("/v1")), |s| s.health.clone());
                let mut up = models::up(app, &health).await;
                // Ollama отвечает и без модели в памяти — спрашиваем, что загружено.
                if up { if let Some(base) = health.strip_suffix("/api/version") { up = ollama_loaded(app, base, &p.model).await; } }
                let state = if busy { "busy" } else if up { "idle" } else { "off" };
                let variants = phone_variants();
                if p.id == "phone" && !variants.is_empty() {
                    for v in variants {
                        let selected = v["selected"] == true;
                        let mut item = entry(p, v["title"].as_str().unwrap_or(&p.name), if selected { state } else { "off" }, v["vision"] == true);
                        item["variant"] = v["id"].clone();
                        item["selected"] = json!(selected);
                        out.push(item);
                    }
                    continue;
                }
                let installed = match cfg.local_models.iter().find(|m| !p.service.is_empty() && m.service == p.service) {
                    Some(m) => local_models::installed(m),
                    None => service.is_some_and(|s| s.start.first().is_some_and(|f| Path::new(f).exists())),
                };
                if !up && !installed { continue; }
                let vision = up && sees_images(app, p, secrets.keys.get(&p.id)).await;
                out.push(entry(p, &p.name, state, vision));
            }
            _ => {}
        }
    }
    out
}

/// Что видят другие ноды роя: свои локальные модели и Claude Code.
pub async fn shared(app: &App) -> Vec<Value> {
    let cfg = config::effective(&app.data);
    own(app, &cfg).await.into_iter()
        .filter(|m| (crate::harness::is(m["kind"].as_str().unwrap_or("")) || (m["kind"] == "openai" && m["cloud"] != true)) && m["selected"] != false).collect()
}

pub async fn shared_device(State(app): State<Arc<App>>) -> Json<Value> {
    Json(json!({ "kind": kind(), "models": shared(&app).await, "speech": crate::remote_speech::offered(&app).await }))
}

/// Все устройства: это и остальные ноды роя (недоступные — тоже, без моделей).
pub async fn list(State(app): State<Arc<App>>) -> Json<Value> {
    let cfg = config::effective(&app.data);
    let own_swarm = swarm::load(&app);
    let mine: Vec<Value> = own(&app, &cfg).await.into_iter().map(|mut m| { m["pid"] = m["id"].clone(); m }).collect();
    let mut out = vec![json!({ "node": "", "name": own_swarm.as_ref().map_or_else(swarm::default_name, |s| s.name.clone()),
        "kind": kind(), "self": true, "online": true, "models": mine })];
    let Some(s) = own_swarm else { return Json(json!(out)) };
    let known: Vec<(String, String)> = mesh::live(&app).nodes.values().filter(|n| n.id != s.node).map(|n| (n.id.clone(), n.name.clone())).collect();
    let reachable = mesh::reachable(&app);
    let token = s.token();
    let asks = known.iter().map(|(id, _)| {
        let url = reachable.iter().find(|r| &r.0 == id).map(|r| r.2.clone());
        let (app, token) = (&app, &token);
        async move {
            let res = app.http.get(format!("{}/api/llm/device", url?)).bearer_auth(token).timeout(Duration::from_millis(3000)).send().await.ok()?;
            res.error_for_status().ok()?.json::<Value>().await.ok()
        }
    });
    let answers = futures_util::future::join_all(asks).await;
    for ((id, name), answer) in known.iter().zip(answers) {
        let online = answer.is_some();
        let mut device = answer.unwrap_or_else(|| json!({ "kind": "", "models": [] }));
        for m in device["models"].as_array_mut().into_iter().flatten() {
            m["pid"] = json!(format!("peer:{}@{id}", m["id"].as_str().unwrap_or("")));
        }
        out.push(json!({ "node": id, "name": name, "kind": device["kind"], "self": false, "online": online, "models": device["models"], "speech": device["speech"] }));
    }
    Json(json!(out))
}
