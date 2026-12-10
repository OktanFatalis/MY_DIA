//! Доступ: с этого компьютера — свободно, из сети — по токену. Плюс защитные заголовки.
use crate::{config::{self, Secrets}, crypt, util::{bad, forbidden, ApiError, ApiResult}, App};
use axum::{
    extract::{ConnectInfo, Request, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use std::{net::SocketAddr, sync::Arc};

/// Запрос с этого же компьютера и на локальное имя (защита от DNS rebinding).
pub fn is_local(peer: SocketAddr, headers: &HeaderMap) -> bool {
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok()).unwrap_or("");
    let name = if host.starts_with('[') {
        host.split(']').next().map(|h| format!("{h}]")).unwrap_or_default()
    } else {
        host.split(':').next().unwrap_or("").to_string()
    };
    peer.ip().to_canonical().is_loopback() && matches!(name.as_str(), "localhost" | "127.0.0.1" | "[::1]")
}

pub fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && !a.is_empty() && a.bytes().zip(b.bytes()).fold(0, |d, (x, y)| d | (x ^ y)) == 0
}

fn presented(headers: &HeaderMap) -> Option<&str> {
    if let Some(v) = headers.get(header::AUTHORIZATION).and_then(|h| h.to_str().ok()) {
        return v.strip_prefix("Bearer ");
    }
    let cookies = headers.get(header::COOKIE)?.to_str().ok()?;
    cookies.split(';').find_map(|c| c.trim().strip_prefix("mydia_token="))
}

/// Токен входа: из secrets.json, а у зашифрованной ноды — из файла рядом с данными.
fn token(app: &App) -> String {
    if crypt::encrypted(&app.data) {
        return std::fs::read_to_string(crypt::token_file(&app.data)).unwrap_or_default().trim().to_string();
    }
    config::read_json::<Secrets>(&app.data.join("secrets.json")).token
}

pub async fn guard(State(app): State<Arc<App>>, ConnectInfo(peer): ConnectInfo<SocketAddr>, req: Request, next: Next) -> Response {
    let path = req.uri().path().to_string();
    if path.starts_with("/api/") {
        // Чужой сайт не может добавить свой заголовок без разрешения CORS — защита от CSRF.
        if req.method() != Method::GET && !req.headers().contains_key("x-mydia") {
            return forbidden("нет заголовка x-mydia").into_response();
        }
        let free = is_local(peer, req.headers()) && !config::load().require_token_local;
        if !free && path != "/api/login" && path != "/api/login-info" && !presented(req.headers()).is_some_and(|t| same(t, &token(&app))) {
            return ApiError(StatusCode::UNAUTHORIZED, "нужен токен доступа".into()).into_response();
        }
    }
    // Пока запрос выполняется, данные нельзя запереть.
    let mut _open = None;
    if path.starts_with("/api/") && !["/api/login", "/api/login-info", "/api/spaces", "/api/lock", "/api/backup", "/api/qr", "/api/pair/scan"].contains(&path.as_str()) {
        let Some(session) = app.open_session().await else {
            return ApiError(StatusCode::LOCKED, "данные заперты".into()).into_response();
        };
        _open = Some(session);
        app.touch();
    }
    let mut res = next.run(req).await;
    let h = res.headers_mut();
    if !h.contains_key(header::CONTENT_SECURITY_POLICY) {
        h.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(
            "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; frame-src 'self' blob:; \
             style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'"));
    }
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    h.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    // Файлы интерфейса можно хранить, но каждый раз сверяя: неизменённый не передаётся заново.
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static(if path.starts_with("/api/") { "no-store" } else { "no-cache" }));
    res
}

#[derive(serde::Deserialize)]
pub struct Login { #[serde(default)] token: String, #[serde(default)] login: String, #[serde(default)] password: String }

/// Что спрашивать при входе по сети: логин и пароль (если они заведены) или токен.
pub async fn login_info() -> Json<serde_json::Value> { Json(serde_json::json!({ "login": crate::spaces::any_login() })) }

pub async fn login(State(app): State<Arc<App>>, Json(body): Json<Login>) -> ApiResult<Response> {
    let expected = self::token(&app);
    if !body.login.is_empty() {
        crate::spaces::enter(&app, None, &body.login, &body.password).await?;
    } else if !same(body.token.trim(), &expected) {
        tokio::time::sleep(std::time::Duration::from_millis(800)).await;
        return Err(bad("неверный токен"));
    }
    let token = expected;
    let cookie = format!("mydia_token={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000");
    Ok(([(header::SET_COOKIE, cookie)], Json(serde_json::json!({ "ok": true }))).into_response())
}
