//! Терминал компьютера с другого своего устройства (телефона). Это удалённый доступ к компьютеру, поэтому:
//! ключ роя, TLS между устройствами, пароль пространства при каждом открытии, только прямая связь
//! (без пересылки через другие ноды), только на ноутбуке и только если разрешено в config.toml.
use super::terminal::{prepare, size, spawn};
use crate::{auth, config, devices, mesh, models, remote_speech::{answer, request}, spaces, util::{bad, forbidden, not_found, random_hex, ApiError, ApiResult}, App};
use axum::{extract::{ConnectInfo, State}, http::{HeaderMap, StatusCode}, Json};
use base64::{engine::general_purpose::STANDARD, Engine};
use portable_pty::{Child, MasterPty};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashMap, io::{Read, Write}, net::SocketAddr, sync::{Arc, Mutex, MutexGuard, OnceLock}, time::{Duration, Instant}};

const SESSIONS: usize = 3;
const BUFFER: usize = 512 * 1024;
const FORGOTTEN: Duration = Duration::from_secs(30 * 60);

struct Screen { data: Vec<u8>, closed: bool }

struct Session {
    screen: Mutex<Screen>,
    fresh: tokio::sync::Notify,
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Mutex<Box<dyn Write + Send>>,
    child: Mutex<Box<dyn Child + Send + Sync>>,
    asked: Mutex<Instant>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> { m.lock().unwrap_or_else(|e| e.into_inner()) }

fn all() -> MutexGuard<'static, HashMap<String, Arc<Session>>> {
    static ALL: OnceLock<Mutex<HashMap<String, Arc<Session>>>> = OnceLock::new();
    lock(ALL.get_or_init(Default::default))
}

fn close(id: &str) {
    let Some(s) = all().remove(id) else { return };
    let mut child = lock(&s.child);
    let _ = child.kill();
    let _ = child.wait();
}

#[derive(Deserialize, Serialize)]
pub struct Order {
    #[serde(default, skip_serializing)]
    node: String,
    action: String,
    #[serde(default)]
    id: String,
    #[serde(default)]
    provider: String,
    #[serde(default)]
    model: String,
    #[serde(default)]
    password: String,
    #[serde(default)]
    i: String,
    #[serde(default)]
    cols: u16,
    #[serde(default)]
    rows: u16,
    #[serde(default)]
    code: bool,
}

/// Можно ли распоряжаться этим компьютером с другого своего устройства.
pub async fn allow(password: &str) -> ApiResult<()> {
    let harness = super::load();
    if devices::kind() != "laptop" || !harness.terminal || !harness.remote_terminal { return Err(forbidden("на том устройстве доступ к нему по сети выключен")); }
    spaces::password_ok(password).await
}

async fn open(app: &Arc<App>, o: Order) -> ApiResult<Value> {
    allow(&o.password).await?;
    let finished: Vec<String> = all().iter().filter(|(_, s)| lock(&s.screen).closed).map(|(id, _)| id.clone()).collect();
    finished.iter().for_each(|id| close(id));
    if all().len() >= SESSIONS { return Err(bad("уже открыто слишком много терминалов — закройте один из них")); }
    let cfg = config::effective(&app.data);
    let (command, provider) = prepare(app, &cfg, &o.provider, &o.model, o.code)?;
    models::ensure(app, &cfg, &provider, None).await.map_err(|e| ApiError(StatusCode::BAD_GATEWAY, e))?;
    let (master, child, mut reader, writer) = spawn(command, size(o.cols, o.rows)).map_err(bad)?;
    let s = Arc::new(Session { screen: Mutex::new(Screen { data: Vec::new(), closed: false }), fresh: Default::default(),
        master: Mutex::new(master), writer: Mutex::new(writer), child: Mutex::new(child), asked: Mutex::new(Instant::now()) });
    let id = random_hex(24);
    all().insert(id.clone(), s.clone());
    crate::log!("terminal", "открыт терминал по сети: {}", provider.name);
    let feed = s.clone();
    std::thread::spawn(move || {
        let mut buffer = [0u8; 4096];
        while let Ok(n @ 1..) = reader.read(&mut buffer) {
            let mut screen = lock(&feed.screen);
            screen.data.extend_from_slice(&buffer[..n]);
            let extra = screen.data.len().saturating_sub(BUFFER);
            screen.data.drain(..extra);
            drop(screen);
            feed.fresh.notify_waiters();
        }
        lock(&feed.screen).closed = true;
        feed.fresh.notify_waiters();
    });
    // Брошенный сеанс (телефон выключили) не живёт вечно.
    let forgotten = id.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(60)).await;
            let Some(s) = all().get(&forgotten).cloned() else { return };
            if lock(&s.asked).elapsed() > FORGOTTEN { return close(&forgotten); }
        }
    });
    Ok(json!({ "id": id }))
}

/// Ждёт новый вывод (до 15 секунд) и отдаёт всё накопленное.
async fn read(s: &Session) -> Value {
    *lock(&s.asked) = Instant::now();
    let waiting = s.fresh.notified();
    let empty = { let screen = lock(&s.screen); screen.data.is_empty() && !screen.closed };
    if empty { let _ = tokio::time::timeout(Duration::from_secs(15), waiting).await; }
    let mut screen = lock(&s.screen);
    json!({ "data": STANDARD.encode(std::mem::take(&mut screen.data)), "closed": screen.closed })
}

/// POST /api/llm/terminal на порту роя.
pub async fn shared(State(app): State<Arc<App>>, Json(o): Json<Order>) -> ApiResult<Json<Value>> {
    if o.action == "open" { return Ok(Json(open(&app, o).await?)); }
    // «check» — только проверка пароля перед доступом из чата.
    if o.action == "check" { allow(&o.password).await?; return Ok(Json(json!({ "ok": true }))); }
    let s = all().get(&o.id).cloned().ok_or_else(|| not_found("сеанс терминала закрыт"))?;
    Ok(Json(match o.action.as_str() {
        "read" => read(&s).await,
        "input" => {
            if o.cols > 0 { let _ = lock(&s.master).resize(size(o.cols, o.rows)); }
            if !o.i.is_empty() { let mut w = lock(&s.writer); w.write_all(o.i.as_bytes()).and_then(|_| w.flush())?; }
            json!({ "ok": true })
        }
        "close" => { close(&o.id); json!({ "ok": true }) }
        _ => return Err(bad("неизвестное действие")),
    }))
}

/// POST /api/devices/terminal — своя страница просит терминал другого устройства.
pub async fn order(State(app): State<Arc<App>>, ConnectInfo(peer): ConnectInfo<SocketAddr>, headers: HeaderMap, Json(o): Json<Order>) -> ApiResult<Json<Value>> {
    if !auth::is_local(peer, &headers) { return Err(forbidden("терминал открывается только из приложения на самом устройстве")); }
    // Через посредника не ходим: он видел бы пароль и экран.
    let direct = mesh::route(&app, &o.node).is_some_and(|r| matches!(r.hop, mesh::Hop::Direct));
    if !direct { return Err(bad("нет прямой связи с компьютером — нужны одна сеть Wi-Fi или VPN")); }
    let upstream = |e: String| ApiError(StatusCode::BAD_GATEWAY, e);
    let builder = request(&app, &o.node, reqwest::Method::POST, "/api/llm/terminal").map_err(upstream)?.json(&o).timeout(Duration::from_secs(300));
    Ok(Json(answer(builder).await.map_err(upstream)?))
}
