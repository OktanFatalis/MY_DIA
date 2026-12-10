//! Порт роя: отдельный порт TLS, на нём — только маршруты синхронизации, моделей и самого роя.
//! Ссылка/QR несут ключ хранилища, адреса и отпечаток сертификата: отсканировать — то же, что ввести пароль.
use crate::{config, relay, swarm, swarm_api, sync, tunnel, App};
use crate::util::{bad, ApiError, ApiResult};
use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Query, Request, State},
    http::{header, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{any, get, post, put},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};

const PREFIX: &str = "mydia://pair?";

/// Ссылка: ключ роя (k), отпечаток сертификата (f) и адреса (u).
pub fn make_link(urls: &[String], key: &str, fp: &str) -> String { format!("{PREFIX}k={key}&f={fp}&u={}", urls.join(",")) }

pub fn parse_link(link: &str) -> Option<(Vec<String>, String, String)> {
    let query = link.trim().strip_prefix(PREFIX)?;
    let field = |name: &str| query.split('&').find_map(|p| p.strip_prefix(name));
    let (key, fp) = (field("k=")?, field("f=")?);
    let urls: Vec<String> = field("u=")?.split(',').filter(|u| u.starts_with("https://")).map(String::from).collect();
    let hex64 = |s: &str| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit());
    (!urls.is_empty() && hex64(key) && hex64(fp)).then(|| (urls, key.to_ascii_lowercase(), fp.to_ascii_lowercase()))
}

async fn guard(State(app): State<Arc<App>>, req: Request, next: Next) -> Response {
    let Some(_open) = app.data_session().await else {
        return ApiError(StatusCode::LOCKED, "данные заперты".into()).into_response();
    };
    let Some(s) = swarm::load(&app) else { return ApiError(StatusCode::UNAUTHORIZED, "нода не в рое".into()).into_response() };
    let path = req.uri().path().to_string();
    // Знакомство — без токена: в ответ идёт только доказательство, что у ноды тот же ключ.
    if path != "/api/mesh/hello" {
        let given = req.headers().get(header::AUTHORIZATION).and_then(|h| h.to_str().ok()).and_then(|v| v.strip_prefix("Bearer ")).unwrap_or("");
        if !crate::auth::same(given, &s.token()) {
            tokio::time::sleep(Duration::from_millis(500)).await;
            return ApiError(StatusCode::UNAUTHORIZED, "неверный ключ роя".into()).into_response();
        }
    }
    // Служебные запросы роя не продлевают время до запирания данных.
    // Запросы других устройств не держат открытым и вход по паролю: только зашифрованный диск.
    if !path.starts_with("/api/mesh/") && crate::crypt::password_locked(&app.data) { app.touch(); }
    // Запросы синхронизации (не моделей) видны на этой ноде в плашке состояния.
    if path.starts_with("/api/sync") || path == "/api/raw" { crate::sync_state::touched(&app); }
    next.run(req).await
}

fn share_router(app: &Arc<App>) -> Router {
    let cfg = config::load();
    Router::new()
        .route("/api/sync/manifest", get(sync::get_manifest))
        .route("/api/sync/file", put(sync::put_file).delete(sync::delete_file))
        .route("/api/raw", get(crate::files_api::raw))
        .route("/api/llm/models", get(crate::models::shared_list))
        .route("/api/llm/device", get(crate::devices::shared_device))
        .route("/api/llm/bases", get(crate::bases::list))
        .route("/api/llm/search", post(crate::peer::shared_search))
        .route("/api/llm/chat/completions", post(crate::models::shared_chat))
        .route("/api/llm/embeddings", get(crate::embed::shared_info).post(crate::embed::shared))
        .route("/api/mesh/hello", get(swarm_api::hello))
        .route("/api/mesh/ping", get(swarm_api::ping))
        .route("/api/mesh/log", get(crate::log::get))
        .route("/api/sync/scopes", get(crate::sync_scope::scopes))
        .route("/api/sync/space", get(crate::spaces::shared))
        .route("/api/llm/power", post(crate::remote_speech::shared_power))
        .route("/api/llm/manage", post(crate::local_models::manage::shared))
        .route("/api/llm/terminal", post(crate::harness::remote::shared))
        .route("/api/llm/transcribe", post(crate::remote_speech::shared_transcribe))
        .route("/api/mesh/peers", post(swarm_api::peers))
        .route("/api/mesh/tunnel", get(tunnel::poll))
        .route("/api/mesh/tunnel/{id}", post(tunnel::answer))
        .route("/api/mesh/via/{*rest}", any(relay::via))
        .layer(DefaultBodyLimit::max(cfg.max_upload_mb.max(1) * 1024 * 1024))
        .layer(middleware::from_fn_with_state(app.clone(), guard))
        .with_state(app.clone())
}

/// Открывает порт роя в сеть (если ещё не открыт).
pub async fn listen(app: &Arc<App>) -> ApiResult<()> {
    let mut slot = app.share.lock().await;
    if slot.as_ref().is_some_and(|h| !h.is_finished()) { return Ok(()); }
    // Прежний сервер порта (после выхода из роя) мог ещё не отпустить порт: даём ему закрыться.
    if slot.take().is_some() { tokio::time::sleep(std::time::Duration::from_millis(300)).await; }
    let cfg = config::load();
    let router = share_router(app);
    relay::set_router(router.clone());
    // IPv6 и IPv4 сразу, где система это умеет; иначе только IPv4.
    crate::log!("swarm", "открываю порт роя {}", cfg.sync_port);
    let tcp = match tokio::net::TcpListener::bind(("::", cfg.sync_port)).await {
        Ok(t) => t,
        Err(_) => tokio::net::TcpListener::bind(("0.0.0.0", cfg.sync_port)).await.map_err(|e| bad(format!("не удалось открыть порт {}: {e}", cfg.sync_port)))?,
    };
    let listener = crate::tls::Listener::new(tcp, &app.data)?;
    *slot = Some(tokio::spawn(async move { let _ = axum::serve(listener, router).await; }));
    Ok(())
}

/// Ссылка для подключения и её адреса.
pub fn link(app: &App) -> Option<(String, Vec<String>)> {
    let s = swarm::load(app)?;
    let urls: Vec<String> = crate::mesh_net::own_addrs().into_iter().take(4).map(|a| a.url).collect();
    let fp = crate::tls::own_fingerprint(&app.data).ok()?;
    (!urls.is_empty()).then(|| (make_link(&urls, &s.key, &fp), urls))
}

/// Кратко для остальных частей интерфейса: есть ли рой и какая нода основная.
pub async fn status(State(app): State<Arc<App>>) -> Json<Value> {
    let peer = crate::mesh::primary(&app).map(|p| p.1).unwrap_or_default();
    let fp = crate::tls::own_fingerprint(&app.data).unwrap_or_default();
    Json(json!({ "active": swarm::load(&app).is_some(), "peer": peer, "fingerprint": fp,
        "channel": "TLS 1.3 · обмен ключами X25519 + ML-KEM-768 (постквантовый) · ноды узнают друг друга по ключу хранилища" }))
}

pub async fn qr(State(app): State<Arc<App>>) -> ApiResult<Response> {
    let (text, _) = link(&app).ok_or_else(|| bad("нода не в рое или нет сети"))?;
    let code = qrcode::QrCode::new(text.as_bytes()).map_err(|e| bad(e.to_string()))?;
    let svg = code.render::<qrcode::render::svg::Color>().min_dimensions(320, 320).build();
    Ok(([(header::CONTENT_TYPE, "image/svg+xml")], svg).into_response())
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
        let link = make_link(&["https://192.168.1.5:8095".into(), "https://10.0.0.2:8095".into()], &"ab12".repeat(16), &"cd".repeat(32));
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
        assert!(parse_link(&make_link(&["http://192.168.1.5:8095".into()], &"ab12".repeat(16), &"cd".repeat(32))).is_none(), "без шифрования не подключаемся");
        assert!(parse_link(&format!("{PREFIX}k={}&u=https://x", "ab12".repeat(16))).is_none(), "без отпечатка не подключаемся");
        assert!(parse_link(&format!("{PREFIX}t={}&f={}&u=https://x", "ab12".repeat(12), "cd".repeat(32))).is_none(), "старые ссылки не подходят");
        assert!(parse_link("https://evil").is_none());
    }
}
