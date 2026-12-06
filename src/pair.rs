//! Сопряжение нод: ссылка или QR с адресом и отдельным ключом синхронизации.
//! В сеть открывается только отдельный порт, и на нём — только маршруты синхронизации.
use crate::{config::{self, Secrets}, sync, util::{bad, random_hex, ApiError, ApiResult}, App};
use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Query, Request, State},
    http::{header, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, put},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{net::{Ipv4Addr, UdpSocket}, sync::Arc, time::Duration};

const PREFIX: &str = "mydia://pair?";

/// Адреса этой машины, самый вероятный — первым.
fn addresses() -> Vec<Ipv4Addr> {
    let mut found = Vec::new();
    // Соединение по UDP ничего не отправляет, но показывает, с какого адреса пошёл бы пакет.
    for probe in ["1.1.1.1:9", "192.168.0.1:9", "10.255.255.254:9"] {
        let local = UdpSocket::bind("0.0.0.0:0").and_then(|s| { s.connect(probe)?; s.local_addr() });
        if let Ok(std::net::SocketAddr::V4(a)) = local { found.push(*a.ip()); }
    }
    if let Ok(out) = std::process::Command::new("hostname").arg("-I").output() {
        found.extend(String::from_utf8_lossy(&out.stdout).split_whitespace().filter_map(|s| s.parse::<Ipv4Addr>().ok()));
    }
    let mut unique = Vec::new();
    for a in found {
        // Мосты Docker и виртуальных машин снаружи не видны.
        let virtual_net = (a.octets()[0] == 172 && a.octets()[1] == 17) || (a.octets()[..3] == [192, 168, 122]);
        if !a.is_loopback() && !a.is_unspecified() && !virtual_net && !unique.contains(&a) { unique.push(a); }
    }
    unique
}

/// Ссылка несёт адреса, ключ синхронизации и отпечаток сертификата (f): без него подключиться нельзя.
pub fn make_link(urls: &[String], token: &str, fp: &str) -> String { format!("{PREFIX}t={token}&f={fp}&u={}", urls.join(",")) }

pub fn parse_link(link: &str) -> Option<(Vec<String>, String, String)> {
    let query = link.trim().strip_prefix(PREFIX)?;
    let field = |name: &str| query.split('&').find_map(|p| p.strip_prefix(name));
    let (token, fp) = (field("t=")?, field("f=")?);
    let urls: Vec<String> = field("u=")?.split(',').filter(|u| u.starts_with("https://")).map(String::from).collect();
    let hex = |s: &str, n: usize| s.len() >= n && s.bytes().all(|b| b.is_ascii_hexdigit());
    (!urls.is_empty() && hex(token, 16) && hex(fp, 64) && fp.len() == 64).then(|| (urls, token.to_string(), fp.to_ascii_lowercase()))
}

async fn guard(State(app): State<Arc<App>>, req: Request, next: Next) -> Response {
    let Some(_open) = app.open_session().await else {
        return ApiError(StatusCode::LOCKED, "данные заперты".into()).into_response();
    };
    let secrets: Secrets = config::read_json(&app.data.join("secrets.json"));
    let given = req.headers().get(header::AUTHORIZATION).and_then(|h| h.to_str().ok()).and_then(|v| v.strip_prefix("Bearer ")).unwrap_or("");
    if !secrets.sharing || !crate::auth::same(given, &secrets.sync_token) {
        tokio::time::sleep(Duration::from_millis(500)).await;
        return ApiError(StatusCode::UNAUTHORIZED, "неверный ключ синхронизации".into()).into_response();
    }
    app.touch();
    // Запросы синхронизации (не моделей) видны на этой ноде в плашке состояния.
    if req.uri().path().starts_with("/api/sync") || req.uri().path() == "/api/raw" { crate::sync_state::touched(&app); }
    next.run(req).await
}

/// Открывает порт синхронизации в сеть (если ещё не открыт).
pub async fn listen(app: &Arc<App>) -> ApiResult<()> {
    let mut slot = app.share.lock().await;
    if slot.as_ref().is_some_and(|h| !h.is_finished()) { return Ok(()); }
    let cfg = config::load();
    let router = Router::new()
        .route("/api/sync/manifest", get(sync::get_manifest))
        .route("/api/sync/file", put(sync::put_file).delete(sync::delete_file))
        .route("/api/raw", get(crate::files_api::raw))
        .route("/api/llm/models", get(crate::models::shared_list))
        .route("/api/llm/bases", get(crate::bases::list))
        .route("/api/llm/search", axum::routing::post(crate::peer::shared_search))
        .route("/api/llm/chat/completions", axum::routing::post(crate::models::shared_chat))
        .route("/api/llm/embeddings", get(crate::embed::shared_info).post(crate::embed::shared))
        .layer(DefaultBodyLimit::max(cfg.max_upload_mb.max(1) * 1024 * 1024))
        .layer(middleware::from_fn_with_state(app.clone(), guard))
        .with_state(app.clone());
    let tcp = tokio::net::TcpListener::bind(("0.0.0.0", cfg.sync_port)).await
        .map_err(|e| bad(format!("не удалось открыть порт {}: {e}", cfg.sync_port)))?;
    let listener = crate::tls::Listener::new(tcp, &app.data)?;
    *slot = Some(tokio::spawn(async move { let _ = axum::serve(listener, router).await; }));
    Ok(())
}

fn secrets(app: &App) -> Secrets { config::read_json(&app.data.join("secrets.json")) }

async fn update(app: &App, change: impl FnOnce(&mut Secrets)) -> ApiResult<()> {
    let _lock = app.write_lock.lock().await;
    let mut s = secrets(app);
    change(&mut s);
    config::save_secrets(&app.data, &s)?;
    Ok(())
}

fn link(app: &App) -> Option<(String, Vec<String>)> {
    let s = secrets(app);
    let port = config::load().sync_port;
    let urls: Vec<String> = addresses().iter().take(4).map(|a| format!("https://{a}:{port}")).collect();
    let fp = crate::tls::own_fingerprint(&app.data).ok()?;
    (s.sharing && !urls.is_empty()).then(|| (make_link(&urls, &s.sync_token, &fp), urls))
}

pub async fn status(State(app): State<Arc<App>>) -> Json<Value> {
    let s = secrets(&app);
    let (link, urls) = link(&app).map_or((None, Vec::new()), |(l, u)| (Some(l), u));
    let fp = crate::tls::own_fingerprint(&app.data).unwrap_or_default();
    Json(json!({ "sharing": s.sharing, "link": link, "addresses": urls, "peer": s.peer_url, "fingerprint": fp,
        "channel": "TLS 1.3 · обмен ключами X25519 + ML-KEM-768 (постквантовый) · сертификат закреплён при сопряжении" }))
}

pub async fn qr(State(app): State<Arc<App>>) -> ApiResult<Response> {
    let (text, _) = link(&app).ok_or_else(|| bad("доступ по сети выключен или нет сети"))?;
    let code = qrcode::QrCode::new(text.as_bytes()).map_err(|e| bad(e.to_string()))?;
    let svg = code.render::<qrcode::render::svg::Color>().min_dimensions(320, 320).build();
    Ok(([(header::CONTENT_TYPE, "image/svg+xml")], svg).into_response())
}

#[derive(Deserialize)]
pub struct Action { action: String, #[serde(default)] link: String }

pub async fn action(State(app): State<Arc<App>>, Json(a): Json<Action>) -> ApiResult<Json<Value>> {
    match a.action.as_str() {
        "share" => {
            listen(&app).await?;
            update(&app, |s| { s.sharing = true; if s.sync_token.is_empty() { s.sync_token = random_hex(24); } }).await?;
        }
        "stop" => {
            // Ключ меняется: старые ссылки и QR перестают действовать.
            update(&app, |s| { s.sharing = false; s.sync_token.clear(); }).await?;
            if let Some(h) = app.share.lock().await.take() { h.abort(); }
        }
        "connect" => {
            let (urls, token, fp) = parse_link(&a.link).ok_or_else(|| bad("это не ссылка MY_DIA или она от старой версии: обновите обе ноды и покажите QR заново"))?;
            app.pin.set(&fp);
            let mut chosen = None;
            for url in &urls {
                let probe = app.http.get(format!("{url}/api/sync/manifest")).bearer_auth(&token).timeout(Duration::from_secs(5)).send().await;
                if probe.is_ok_and(|r| r.status().is_success()) { chosen = Some(url.clone()); break; }
            }
            let url = chosen.ok_or_else(|| bad(format!("другая нода не отвечает: {}. Проверьте, что устройства в одной сети.", urls.join(", "))))?;
            update(&app, |s| { s.peer_url = url; s.peer_token = token; s.peer_fp = fp; }).await?;
            let report = sync::run(&app, false).await?;
            return Ok(Json(json!({ "report": report })));
        }
        "forget" => { app.pin.set(""); update(&app, |s| { s.peer_url.clear(); s.peer_token.clear(); s.peer_fp.clear(); }).await? }
        _ => return Err(bad("неизвестное действие")),
    }
    Ok(status(State(app)).await)
}

#[derive(Deserialize)]
pub struct Size { w: usize, h: usize }

/// Ищет QR в кадре камеры: тело — яркости пикселей, по байту на точку.
pub async fn scan(Query(s): Query<Size>, body: Bytes) -> ApiResult<Json<Value>> {
    if s.w == 0 || s.h == 0 || s.w > 2000 || s.h > 2000 || body.len() != s.w * s.h { return Err(bad("неверный кадр")); }
    let found = tokio::task::spawn_blocking(move || decode(s.w, s.h, &body)).await?;
    Ok(Json(json!({ "link": found })))
}

fn decode(w: usize, h: usize, gray: &[u8]) -> Option<String> {
    let mut image = rqrr::PreparedImage::prepare_from_greyscale(w, h, |x, y| gray[y * w + x]);
    image.detect_grids().iter().find_map(|g| g.decode().ok().map(|(_, text)| text)).filter(|t| parse_link(t).is_some())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn link_roundtrip_through_qr_picture() {
        let link = make_link(&["https://192.168.1.5:8095".into(), "https://10.0.0.2:8095".into()], &"ab12".repeat(12), &"cd".repeat(32));
        let code = qrcode::QrCode::new(link.as_bytes()).unwrap();
        let n = code.width();
        let colors = code.to_colors();
        let (scale, quiet) = (6usize, 4usize);
        let side = (n + quiet * 2) * scale;
        let mut gray = vec![255u8; side * side];
        for y in 0..n * scale {
            for x in 0..n * scale {
                if colors[(y / scale) * n + x / scale] == qrcode::Color::Dark { gray[(y + quiet * scale) * side + x + quiet * scale] = 0; }
            }
        }
        let found = decode(side, side, &gray).expect("QR не прочитан");
        assert_eq!(parse_link(&found).unwrap().0.len(), 2);
        assert!(parse_link("mydia://pair?t=zz&f=00&u=https://x").is_none());
        assert!(parse_link(&make_link(&["http://192.168.1.5:8095".into()], &"ab12".repeat(12), &"cd".repeat(32))).is_none(), "без шифрования не подключаемся");
        assert!(parse_link(&format!("{PREFIX}t={}&u=https://x", "ab12".repeat(12))).is_none(), "без отпечатка не подключаемся");
        assert!(parse_link("https://evil").is_none());
    }
}
