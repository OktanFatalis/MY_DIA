//! Выбор модели: свои, модели другой ноды (телефон → ноутбук) и запуск локальных серверов по требованию.
use crate::{config::{self, Config, Provider, Secrets, Service}, llm, mesh, swarm, util::{bad, ApiError, ApiResult}, App};
use axum::{body::Body, extract::State, http::{header, StatusCode}, response::{IntoResponse, Response}, Json};
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};

pub async fn up(app: &App, url: &str) -> bool {
    app.http.get(url).timeout(Duration::from_millis(900)).send().await.is_ok_and(|r| r.status().is_success())
}

async fn command(argv: &[String]) -> Result<String, String> {
    let (program, args) = argv.split_first().ok_or("команда не задана в config.toml")?;
    let child = tokio::process::Command::new(program).args(args).output();
    let out = tokio::time::timeout(Duration::from_secs(320), child).await
        .map_err(|_| "сервер не запустился за отведённое время")?.map_err(|e| format!("{program}: {e}"))?;
    let text: String = String::from_utf8_lossy(&out.stdout).chars().take(1500).collect();
    if out.status.success() { Ok(text) } else { Err(text) }
}

pub async fn start_service(app: &App, cfg: &Config, service: &Service) -> Result<String, String> {
    let _one = app.service_lock.lock().await;
    if up(app, &service.health).await { return Ok("уже работает".into()); }
    // Освобождаем видеокарту от других серверов той же группы.
    for other in cfg.services.iter().filter(|o| !service.group.is_empty() && o.group == service.group && o.id != service.id) {
        if up(app, &other.health).await { command(&other.stop).await?; }
    }
    command(&service.start).await
}

pub async fn stop_service(app: &App, service: &Service) -> Result<String, String> {
    let _one = app.service_lock.lock().await;
    command(&service.stop).await
}

/// Если у модели есть свой сервер и он не запущен — запускаем.
pub async fn ensure(app: &App, cfg: &Config, provider: &Provider, sink: Option<&llm::Sink>) -> Result<(), String> {
    let provider = crate::harness::backend(cfg, provider);
    let Some(service) = cfg.services.iter().find(|s| s.id == provider.service) else { return Ok(()) };
    if up(app, &service.health).await { return Ok(()); }
    if let Some(s) = sink { s.status(&format!("Запускаю: {}…", service.name)); }
    start_service(app, cfg, service).await.map(|_| ())
}

fn secrets(app: &App) -> Secrets { config::read_json(&app.data.join("secrets.json")) }

/// Модель другой ноды роя: id вида "peer:модель@нода" (без @ — основная нода).
fn peer_provider(base: &str, node: &str, id: &str, name: &str, cloud: bool) -> Provider {
    let full = if node.is_empty() { format!("peer:{id}") } else { format!("peer:{id}@{node}") };
    Provider { id: full, name: format!("↗ {name}"), kind: "peer".into(), url: format!("{base}/api/llm"),
        model: id.into(), cloud, service: String::new(), models: Vec::new(), efforts: Vec::new(), effort: String::new(), choice: String::new() }
}

fn strings(v: &Value) -> Vec<String> { serde_json::from_value(v.clone()).unwrap_or_default() }

/// Модели этой ноды и всех нод роя, до которых сейчас есть путь.
pub async fn all(app: &App, cfg: &Config) -> (Vec<Provider>, bool) {
    let mut list = cfg.providers.clone();
    let Some(s) = swarm::load(app) else { return (list, true) };
    let nodes = mesh::reachable(app);
    let token = s.token();
    let token = &token;
    let asks = nodes.iter().map(|(_, _, url)| async move {
        let res = app.http.get(format!("{url}/api/llm/models")).bearer_auth(&token).timeout(Duration::from_millis(2500)).send().await.ok()?;
        res.error_for_status().ok()?.json::<Vec<Value>>().await.ok()
    });
    let answers = futures_util::future::join_all(asks).await;
    let online = answers.iter().any(Option::is_some) || mesh::live(app).nodes.is_empty();
    for ((node, node_name, url), remote) in nodes.iter().zip(answers) {
        for m in remote.unwrap_or_default() {
            if let (Some(id), Some(name)) = (m["id"].as_str(), m["name"].as_str()) {
                let mut p = peer_provider(url, node, id, &format!("{name} · {node_name}"), m["cloud"] == true);
                (p.models, p.efforts) = (strings(&m["models"]), strings(&m["efforts"]));
                list.push(p);
            }
        }
    }
    (list, online)
}

/// Провайдер и его ключ по идентификатору из интерфейса.
pub fn resolve(app: &App, cfg: &Config, id: &str) -> ApiResult<(Provider, Option<String>)> {
    let s = secrets(app);
    if let Some(remote) = id.strip_prefix("peer:") {
        let swarm = swarm::load(app).ok_or_else(|| bad("эта нода не в рое"))?;
        let (model, node) = remote.rsplit_once('@').map_or((remote, None), |(m, n)| (m, Some(n)));
        let base = match node { Some(n) => mesh::base_url(app, n), None => mesh::primary(app).map(|p| p.2) }
            .ok_or_else(|| ApiError(StatusCode::BAD_GATEWAY, "нода с этой моделью сейчас недоступна".into()))?;
        return Ok((peer_provider(&base, node.unwrap_or(""), model, model, false), Some(swarm.token())));
    }
    let p = cfg.providers.iter().find(|p| p.id == id).ok_or_else(|| bad("нет такой модели"))?.clone();
    let key = s.keys.get(id).cloned();
    Ok((p, key))
}

// --- сторона ноутбука: маршруты на порту синхронизации ---

/// Чужой ноде доступны только локальные модели и harness (без доступа к файлам).
fn shareable(p: &Provider) -> bool { crate::harness::is(&p.kind) || (p.kind == "openai" && !p.cloud) }

pub async fn shared_list(State(app): State<Arc<App>>) -> Json<Vec<Value>> { Json(crate::devices::shared(&app).await) }

fn upstream(e: String) -> ApiError { ApiError(StatusCode::BAD_GATEWAY, e) }

/// Реплика в формате OpenAI (строка или части с картинками) — обратно в нашу.
fn read_turn(role: &'static str, content: &Value) -> Option<llm::Turn> {
    if let Some(text) = content.as_str() { return Some(llm::Turn::text(role, text.to_string())); }
    let mut turn = llm::Turn::text(role, String::new());
    for part in content.as_array()? {
        if let Some(t) = part["text"].as_str() { turn.text.push_str(t); }
        let data = part["image_url"]["url"].as_str().and_then(|u| u.strip_prefix("data:")).and_then(|u| u.split_once(";base64,"));
        if let Some((mime, data)) = data { turn.images.push(llm::Image { mime: mime.into(), data: data.into() }); }
    }
    Some(turn)
}

/// Пересылает запрос в локальную модель этой ноды.
pub async fn shared_chat(State(app): State<Arc<App>>, Json(mut body): Json<Value>) -> ApiResult<Response> {
    let cfg = config::effective(&app.data);
    let id = body["model"].as_str().unwrap_or("").to_string();
    let mut provider = cfg.providers.iter().find(|p| p.id == id && shareable(p)).ok_or_else(|| bad("эта модель недоступна по сети"))?.clone();
    let wish = body.as_object_mut().and_then(|b| b.remove("mydia")).unwrap_or_default();
    provider.apply(wish["model"].as_str().unwrap_or(""), wish["effort"].as_str().unwrap_or(""));
    ensure(&app, &cfg, &provider, None).await.map_err(upstream)?;
    if crate::harness::is(&provider.kind) {
        let turns: Vec<llm::Turn> = body["messages"].as_array().into_iter().flatten().filter_map(|m| {
            let role = match m["role"].as_str()? { "assistant" => "assistant", "user" => "user", _ => return None };
            read_turn(role, &m["content"])
        }).collect();
        let system = body["messages"][0]["content"].as_str().unwrap_or("").to_string();
        if turns.is_empty() { return Err(bad("пустой запрос")); }
        if body["stream"] == true { return crate::harness::share::chat(app.clone(), cfg, provider, system, turns, wish).await; }
        let request = llm::Request { cfg: &cfg, provider: &provider, key: None, system: &system, turns: &turns, think: false };
        let text = llm::run(&app.http, request, None, None).await.map_err(upstream)?;
        return Ok(Json(json!({ "choices": [{ "message": { "role": "assistant", "content": text } }] })).into_response());
    }
    let working = crate::devices::busy(&provider.id);
    body["model"] = json!(provider.model);
    let key = secrets(&app).keys.get(&id).cloned();
    let mut builder = app.http.post(format!("{}/chat/completions", provider.url.trim_end_matches('/')));
    if let Some(k) = key { builder = builder.bearer_auth(k); }
    let res = llm::send(builder, &body, cfg.llm_timeout_secs).await.map_err(upstream)?;
    let kind = res.headers().get(header::CONTENT_TYPE).cloned();
    // Поток передаём как есть: обрыв со стороны телефона остановит и генерацию.
    let stream = futures_util::stream::unfold((res, working), |(mut r, working)| async move {
        match r.chunk().await { Ok(Some(b)) => Some((Ok::<_, std::io::Error>(b), (r, working))), _ => None }
    });
    let mut out = Body::from_stream(stream).into_response();
    if let Some(k) = kind { out.headers_mut().insert(header::CONTENT_TYPE, k); }
    Ok(out)
}
