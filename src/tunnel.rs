//! Обратный канал: нода за NAT (например, телефон в мобильной сети) сама держит долгий запрос к ноде,
//! которая её напрямую не видит, и получает по нему адресованные ей запросы роя.
use crate::{config, mesh, relay, swarm::{self, Swarm}, util::random_hex, App};
use axum::{body::Bytes, extract::{Path, State}, http::{header, HeaderMap, StatusCode}, response::{IntoResponse, Response}};
use std::{collections::{HashMap, HashSet}, sync::{Arc, Mutex, MutexGuard}, time::{Duration, Instant}};
use tokio::sync::{mpsc, oneshot};

pub struct Job { method: String, path: String, ctype: String, body: Bytes, reply: oneshot::Sender<Reply> }
pub struct Reply { status: u16, ctype: String, body: Bytes }

type Queue = (mpsc::Sender<Job>, Arc<tokio::sync::Mutex<mpsc::Receiver<Job>>>);

#[derive(Default)]
pub struct Tunnels {
    queues: Mutex<HashMap<String, Queue>>,
    waiting: Mutex<HashMap<String, oneshot::Sender<Reply>>>,
    polled: Mutex<HashMap<String, Instant>>,
    /// Ноды, к которым эта нода сама держит канал.
    holding: Mutex<HashSet<String>>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> { m.lock().unwrap_or_else(|e| e.into_inner()) }
fn wait() -> Duration { Duration::from_secs(config::load().mesh.tunnel_wait_secs.clamp(5, 120)) }

impl Tunnels {
    fn queue(&self, node: &str) -> Queue {
        lock(&self.queues).entry(node.to_string()).or_insert_with(|| {
            let (tx, rx) = mpsc::channel(32);
            (tx, Arc::new(tokio::sync::Mutex::new(rx)))
        }).clone()
    }
    /// Ноды, которые держат канал к этой ноде прямо сейчас.
    pub fn attached(&self) -> Vec<String> {
        let fresh = wait() + Duration::from_secs(15);
        lock(&self.polled).iter().filter(|(_, t)| t.elapsed() < fresh).map(|(k, _)| k.clone()).collect()
    }
}

fn text(h: &HeaderMap, name: &str) -> String { h.get(name).and_then(|v| v.to_str().ok()).unwrap_or("").to_string() }

// --- сторона, к которой держат канал ---

pub async fn poll(State(app): State<Arc<App>>, headers: HeaderMap) -> Response {
    let node = text(&headers, "x-mesh-node");
    if node.is_empty() || node.len() > 32 || !node.bytes().all(|b| b.is_ascii_hexdigit()) { return StatusCode::BAD_REQUEST.into_response(); }
    let tunnels = &app.mesh.tunnels;
    lock(&tunnels.polled).insert(node.clone(), Instant::now());
    let (_, rx) = tunnels.queue(&node);
    let job = tokio::time::timeout(wait(), async { rx.lock().await.recv().await }).await;
    lock(&tunnels.polled).insert(node, Instant::now());
    let Ok(Some(job)) = job else { return StatusCode::NO_CONTENT.into_response() };
    let id = random_hex(12);
    {
        let mut waiting = lock(&tunnels.waiting);
        waiting.retain(|_, s| !s.is_closed());
        waiting.insert(id.clone(), job.reply);
    }
    let head = [("x-mesh-id", id), ("x-mesh-method", job.method), ("x-mesh-path", job.path), ("content-type", job.ctype)];
    let mut res = job.body.into_response();
    for (k, v) in head { if let Ok(v) = v.parse() { res.headers_mut().insert(k, v); } }
    res
}

pub async fn answer(State(app): State<Arc<App>>, Path(id): Path<String>, headers: HeaderMap, body: Bytes) -> StatusCode {
    let Some(tx) = lock(&app.mesh.tunnels.waiting).remove(&id) else { return StatusCode::NOT_FOUND };
    let status = text(&headers, "x-mesh-status").parse().unwrap_or(502);
    let _ = tx.send(Reply { status, ctype: text(&headers, "content-type"), body });
    StatusCode::OK
}

/// Отправляет запрос ноде через канал, который она держит к этой ноде.
pub async fn send(app: &App, node: &str, method: &str, path: &str, ctype: &str, body: Bytes) -> Response {
    let (tx, _) = app.mesh.tunnels.queue(node);
    let (reply, rx) = oneshot::channel();
    let job = Job { method: method.into(), path: path.into(), ctype: ctype.into(), body, reply };
    if tx.try_send(job).is_err() { return relay::fail(StatusCode::SERVICE_UNAVAILABLE, "обратный канал ноды занят или закрыт"); }
    let limit = Duration::from_secs(config::load().llm_timeout_secs.max(600));
    match tokio::time::timeout(limit, rx).await {
        Ok(Ok(r)) => {
            let mut res = (StatusCode::from_u16(r.status).unwrap_or(StatusCode::BAD_GATEWAY), r.body).into_response();
            if let Ok(v) = r.ctype.parse() { res.headers_mut().insert(header::CONTENT_TYPE, v); }
            res
        }
        _ => relay::fail(StatusCode::GATEWAY_TIMEOUT, "нода не ответила по обратному каналу"),
    }
}

// --- сторона за NAT ---

/// Нужен ли канал к ноде: мы её видим, а она нас — нет.
fn wanted(app: &App, s: &Swarm, relay: &str) -> Option<String> {
    let live = mesh::live(app);
    let blind = live.nodes.get(relay).is_some_and(|n| !n.links.contains_key(&s.node));
    live.direct.get(relay).filter(|_| blind).map(|l| l.url.clone())
}

/// Держит каналы к нодам, которые не видят эту напрямую (не больше трёх, ближние первыми).
pub fn maintain(app: &Arc<App>, s: &Swarm) {
    let mut list: Vec<(u32, String)> = mesh::live(app).direct.iter().map(|(id, l)| (l.rtt, id.clone())).collect();
    list.sort();
    let chosen: Vec<String> = list.into_iter().map(|x| x.1).filter(|id| wanted(app, s, id).is_some()).take(3).collect();
    let mut holding = lock(&app.mesh.tunnels.holding);
    for id in chosen { if holding.insert(id.clone()) { tokio::spawn(hold(app.clone(), id)); } }
}

async fn hold(app: Arc<App>, relay: String) {
    crate::log!("tunnel", "держу обратный канал к {relay}: та нода не видит эту напрямую");
    loop {
        let Some(s) = swarm::load(&app) else { break };
        let Some(url) = wanted(&app, &s, &relay) else { break };
        if app.data_session().await.is_none() { break; }
        let res = app.http.get(format!("{url}/api/mesh/tunnel")).bearer_auth(s.token()).header("x-mesh-node", &s.node)
            .timeout(wait() + Duration::from_secs(10)).send().await;
        match res {
            Ok(r) if r.status() == StatusCode::OK => {
                let h = r.headers().clone();
                let Ok(body) = r.bytes().await else { continue };
                let (id, method, path, ctype) = (text(&h, "x-mesh-id"), text(&h, "x-mesh-method"), text(&h, "x-mesh-path"), text(&h, "content-type"));
                let (app, url, token) = (app.clone(), url.clone(), s.token());
                tokio::spawn(async move {
                    let res = relay::local(&app, &method, &path, &ctype, body, 1).await;
                    let status = res.status().as_u16().to_string();
                    let kind = res.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
                    let body = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap_or_default();
                    let _ = app.http.post(format!("{url}/api/mesh/tunnel/{id}")).bearer_auth(token).header("x-mydia", "1")
                        .header("x-mesh-status", status).header(header::CONTENT_TYPE, kind).body(body).timeout(Duration::from_secs(600)).send().await;
                });
            }
            Ok(r) if r.status() == StatusCode::NO_CONTENT => crate::log::changed("tunnel", &relay, &format!("канал к {relay} открыт")),
            Ok(r) => { crate::log::changed("tunnel", &relay, &format!("канал к {relay}: ответ {}", r.status())); tokio::time::sleep(Duration::from_secs(5)).await }
            Err(e) => { crate::log::changed("tunnel", &relay, &format!("канал к {relay}: {}", crate::mesh_net::why(&e))); tokio::time::sleep(Duration::from_secs(5)).await }
        }
    }
    crate::log!("tunnel", "обратный канал к {relay} больше не нужен");
    lock(&app.mesh.tunnels.holding).remove(&relay);
}
