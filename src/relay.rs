//! Пересылка запросов роя: нода передаёт запрос дальше по кратчайшему пути до нужной ноды.
//! Путь каждая нода выбирает сама по своей карте роя; число пересылок ограничено (mesh.max_hops).
use crate::{config, mesh::{self, Hop}, swarm::{self, Swarm}, tunnel, App};
use axum::{body::{Body, Bytes}, extract::{Request, State}, http::{header, Method, StatusCode}, response::{IntoResponse, Response}, Json, Router};
use std::{sync::{Arc, OnceLock}, time::Duration};
use tower::ServiceExt;

static ROUTER: OnceLock<Router> = OnceLock::new();

/// Маршруты порта роя: по ним выполняются запросы, пришедшие пересылкой или по обратному каналу.
pub fn set_router(r: Router) { let _ = ROUTER.set(r); }

pub fn fail(status: StatusCode, msg: &str) -> Response { (status, Json(serde_json::json!({ "error": msg }))).into_response() }

/// Выполняет запрос роя на этой ноде, как будто он пришёл на порт роя.
pub async fn local(app: &App, method: &str, path: &str, ctype: &str, body: Bytes, hops: u32) -> Response {
    let (Some(router), Some(s)) = (ROUTER.get().cloned(), swarm::load(app)) else { return fail(StatusCode::SERVICE_UNAVAILABLE, "порт роя не открыт") };
    let mut req = Request::builder().method(method).uri(path).header(header::AUTHORIZATION, format!("Bearer {}", s.token()))
        .header("x-mydia", "1").header("x-mesh-hops", hops.to_string());
    if !ctype.is_empty() { req = req.header(header::CONTENT_TYPE, ctype); }
    let Ok(req) = req.body(Body::from(body)) else { return fail(StatusCode::BAD_REQUEST, "неверный запрос") };
    match router.oneshot(req).await { Ok(r) => r, Err(never) => match never {} }
}

async fn forward(app: &App, s: &Swarm, url: &str, method: &str, ctype: &str, body: Bytes, hops: u32) -> Response {
    let Ok(method) = Method::from_bytes(method.as_bytes()) else { return fail(StatusCode::BAD_REQUEST, "неверный метод") };
    let wait = Duration::from_secs(config::load().llm_timeout_secs.max(600));
    let mut builder = app.http.request(method, url).bearer_auth(s.token()).header("x-mydia", "1").header("x-mesh-hops", hops.to_string()).timeout(wait).body(body);
    if !ctype.is_empty() { builder = builder.header(header::CONTENT_TYPE, ctype); }
    let res = match builder.send().await {
        Ok(r) => r,
        Err(e) => {
            let why = crate::mesh_net::why(&e);
            crate::log!("relay", "пересылка {url} не удалась: {why}");
            return fail(StatusCode::BAD_GATEWAY, &format!("пересылка не удалась: {why}"));
        }
    };
    let (status, kind) = (res.status(), res.headers().get(header::CONTENT_TYPE).cloned());
    // Ответ идёт потоком: ответ модели виден по мере генерации.
    let stream = futures_util::stream::unfold(res, |mut r| async move {
        match r.chunk().await { Ok(Some(b)) => Some((Ok::<_, std::io::Error>(b), r)), _ => None }
    });
    let mut out = (status, Body::from_stream(stream)).into_response();
    if let Some(k) = kind { out.headers_mut().insert(header::CONTENT_TYPE, k); }
    out
}

/// /api/mesh/via/{нода}/{маршрут}: доставить запрос ноде — себе, напрямую, через следующую ноду или по обратному каналу.
pub async fn via(State(app): State<Arc<App>>, req: Request) -> Response {
    let cfg = config::load();
    let hops: u32 = req.headers().get("x-mesh-hops").and_then(|v| v.to_str().ok()?.parse().ok()).unwrap_or(0);
    if hops >= cfg.mesh.max_hops { return fail(StatusCode::LOOP_DETECTED, "слишком длинный путь по рою"); }
    let raw = req.uri().path().strip_prefix("/api/mesh/via/").unwrap_or("").to_string();
    let (target, rest) = raw.split_once('/').unwrap_or((&raw, ""));
    let path = format!("/{rest}{}", req.uri().query().map(|q| format!("?{q}")).unwrap_or_default());
    let target = target.to_string();
    let method = req.method().to_string();
    let ctype = req.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let Ok(body) = axum::body::to_bytes(req.into_body(), cfg.max_upload_mb.max(1) * 1024 * 1024).await else {
        return fail(StatusCode::PAYLOAD_TOO_LARGE, "слишком большой запрос");
    };
    let Some(s) = swarm::load(&app) else { return fail(StatusCode::SERVICE_UNAVAILABLE, "нода не в рое") };
    if target == s.node { return local(&app, &method, &path, &ctype, body, hops + 1).await; }
    let Some(route) = mesh::route(&app, &target) else { crate::log!("relay", "запрос к {target}: нет пути"); return fail(StatusCode::BAD_GATEWAY, "нет пути до ноды") };
    let first = route.path[1].clone();
    let onward = if first == target { path } else { format!("/api/mesh/via/{target}{path}") };
    match route.hop {
        Hop::Tunnel => tunnel::send(&app, &first, &method, &onward, &ctype, body).await,
        _ => forward(&app, &s, &format!("{}{onward}", route.url), &method, &ctype, body, hops + 1).await,
    }
}
