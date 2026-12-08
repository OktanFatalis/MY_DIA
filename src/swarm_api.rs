//! Хранилище и рой из интерфейса: создать, подключиться к ноде, выйти; карта нод с путями.
//! И маршруты роя на порту синхронизации: знакомство, замер, обмен сведениями.
use crate::{config::{self, Settings}, mesh::{self, Node}, mesh_net, pair, swarm::{self, Swarm}, util::{bad, write_atomic, ApiError, ApiResult}, App};
use axum::{extract::{Query, State}, http::StatusCode, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};

/// Адрес из поля ввода: «192.168.1.5», «host:8095» или «https://host:8095» → https://хост:порт.
pub fn normalize(address: &str, port: u16) -> Option<String> {
    let a = address.trim().trim_end_matches('/');
    let rest = a.strip_prefix("https://").or_else(|| a.strip_prefix("http://")).unwrap_or(a);
    if rest.is_empty() || rest.contains(['/', ' ', '?', '#', '@']) { return None; }
    let has_port = if rest.starts_with('[') { rest.contains("]:") } else { rest.matches(':').count() == 1 };
    let bare_v6 = !rest.starts_with('[') && rest.matches(':').count() > 1;
    Some(match (has_port, bare_v6) { (true, _) => format!("https://{rest}"), (_, true) => format!("https://[{rest}]:{port}"), _ => format!("https://{rest}:{port}") })
}

pub async fn status(State(app): State<Arc<App>>) -> Json<Value> {
    let Some(s) = swarm::load(&app) else { return Json(json!({ "active": false, "suggest": swarm::suggest(), "name": swarm::default_name() })) };
    let (nodes, direct, errors, fresh) = {
        let live = mesh::live(&app);
        (live.nodes.values().cloned().collect::<Vec<Node>>(), live.direct.clone(), live.errors.clone(), live.fresh.clone())
    };
    let name_of = |id: &str| nodes.iter().find(|n| n.id == id).map(|n| n.name.clone()).unwrap_or_else(|| id.to_string());
    let primary = mesh::primary(&app).map(|p| p.0);
    let list: Vec<Value> = nodes.iter().map(|n| {
        let route = mesh::route(&app, &n.id);
        json!({ "id": n.id, "name": n.name, "primary": primary.as_deref() == Some(&n.id), "seen": fresh.get(&n.id),
            "direct": direct.get(&n.id), "error": errors.get(&n.id), "addrs": n.addrs.iter().map(|a| &a.url).collect::<Vec<_>>(),
            "route": route.map(|r| json!({ "hop": r.hop, "cost": r.cost, "kind": r.kind,
                "via": r.path[1..r.path.len() - 1].iter().map(|id| name_of(id)).collect::<Vec<_>>() })) })
    }).collect();
    Json(json!({ "active": true, "node": s.node, "name": s.name, "nodes": list, "addrs": mesh_net::own_addrs(), "now": mesh::now(),
        "tunnels": app.mesh.tunnels.attached().iter().map(|id| name_of(id)).collect::<Vec<_>>(), "link": pair::link(&app).map(|l| l.0) }))
}

#[derive(Deserialize)]
pub struct Action { action: String, #[serde(default)] password: String, #[serde(default)] address: String,
    #[serde(default)] link: String, #[serde(default)] name: String, #[serde(default)] node: String }

pub async fn action(State(app): State<Arc<App>>, Json(a): Json<Action>) -> ApiResult<Json<Value>> {
    match a.action.as_str() {
        "create" => create(&app, &a.password, &a.name).await?,
        "join" => {
            let port = config::load().sync_port;
            let (key, urls, fp) = if a.link.trim().is_empty() {
                let urls = if a.address.trim().is_empty() { Vec::new() } else { vec![normalize(&a.address, port).ok_or_else(|| bad("непонятный адрес ноды"))?] };
                (swarm::derive(&a.password).await?, urls, None)
            } else {
                let (urls, key, fp) = pair::parse_link(&a.link).ok_or_else(|| bad("это не ссылка MY_DIA или она от старой версии: покажите QR заново"))?;
                (key, urls, Some(fp))
            };
            let met = join(&app, key, &a.name, urls, fp).await?;
            return Ok(Json(json!({ "joined": met })));
        }
        "leave" => {
            swarm::forget(&app.data);
            mesh::clear(&app);
            if let Some(h) = app.share.lock().await.take() { h.abort(); }
        }
        "rename" => {
            let mut s = swarm::load(&app).ok_or_else(|| bad("нода не в рое"))?;
            let name = a.name.trim();
            if name.is_empty() || name.chars().count() > 40 { return Err(bad("имя — от 1 до 40 знаков")); }
            s.name = name.into();
            swarm::save(&app.data, &s)?;
            app.mesh_kick.store(true, std::sync::atomic::Ordering::Relaxed);
        }
        "primary" => {
            let _lock = app.write_lock.lock().await;
            let path = app.data.join("settings.json");
            let mut s: Settings = config::read_json(&path);
            s.mesh_primary = (!a.node.is_empty()).then(|| a.node.clone());
            write_atomic(&path, serde_json::to_string_pretty(&s)?.as_bytes())?;
        }
        "refresh" => mesh_net::round(&app).await,
        _ => return Err(bad("неизвестное действие")),
    }
    Ok(status(State(app)).await)
}

async fn create(app: &Arc<App>, password: &str, name: &str) -> ApiResult<()> {
    if swarm::load(app).is_some() { return Err(bad("эта нода уже в рое: сначала выйдите из него")); }
    let s = swarm::new_swarm(swarm::derive(password).await?, name);
    swarm::save(&app.data, &s)?;
    mesh::clear(app);
    mesh::repin(app);
    pair::listen(app).await
}

/// Подключение к рою: находит ноду (по адресу или в локальной сети), проверяет, что у неё тот же ключ, и знакомится.
pub async fn join(app: &Arc<App>, key: String, name: &str, mut urls: Vec<String>, fp: Option<String>) -> ApiResult<String> {
    let current = swarm::load(app);
    if current.as_ref().is_some_and(|c| c.key != key) { return Err(bad("эта нода уже в другом рое: сначала выйдите из него")); }
    let s = current.unwrap_or_else(|| swarm::new_swarm(key, name));
    if urls.is_empty() {
        // Маяки приходят раз в несколько секунд: ждём немного.
        for _ in 0..(config::load().mesh.beacon_secs.max(1) * 2 + 2) {
            urls = mesh_net::heard(&s, 60).into_iter().map(|h| h.1).collect();
            if !urls.is_empty() { break; }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        if urls.is_empty() { return Err(bad("в локальной сети нет нод с этим паролем — укажите адрес ноды")); }
    }
    let mut problems = Vec::new();
    crate::log!("swarm", "подключение к рою: пробую {}", urls.join(", "));
    for url in &urls {
        let got = swarm::hello(&s, url).await;
        match &got { Ok((h, _)) => crate::log!("swarm", "{url}: ответила нода {} ({})", h.name, h.node), Err(e) => crate::log!("swarm", "{e}") }
        match got {
            Ok((_, got)) if fp.as_ref().is_some_and(|f| *f != got) => problems.push(format!("{url}: сертификат не совпал с QR")),
            Ok((h, got)) => {
                swarm::save(&app.data, &s)?;
                mesh::learn(app, &h.node, &h.name, &got, url);
                if let Err(e) = pair::listen(app).await { crate::log!("swarm", "{}", e.1); }
                mesh_net::round(app).await;
                let worker = app.clone();
                tokio::spawn(async move { if let Err(e) = crate::sync::run(&worker, false).await { eprintln!("синхронизация: {}", e.1); } });
                return Ok(h.name);
            }
            Err(e) => problems.push(e),
        }
    }
    crate::log!("swarm", "подключение не удалось: {}", problems.join("; "));
    Err(ApiError(StatusCode::BAD_GATEWAY, format!("не удалось подключиться: {}", problems.join("; "))))
}

/// Для сервера без интерфейса (Docker): MYDIA_SWARM_PASSWORD создаёт рой или, с MYDIA_SWARM_JOIN=адрес, подключается к нему.
pub async fn from_env(app: &Arc<App>) {
    let Ok(password) = std::env::var("MYDIA_SWARM_PASSWORD") else { return };
    if swarm::load(app).is_some() || password.is_empty() { return; }
    let join_to = std::env::var("MYDIA_SWARM_JOIN").unwrap_or_default();
    let name = std::env::var("MYDIA_NAME").unwrap_or_default();
    let result = if join_to.trim().is_empty() { create(app, &password, &name).await.map(|_| "создан".to_string()) } else {
        let port = config::load().sync_port;
        let urls: Vec<String> = join_to.split(',').filter_map(|a| normalize(a, port)).collect();
        match swarm::derive(&password).await { Ok(key) => join(app, key, &name, urls, None).await, Err(e) => Err(e) }
    };
    match result { Ok(r) => println!("Рой: {r}"), Err(e) => eprintln!("Рой: {}", e.1) }
}

// --- порт синхронизации ---

#[derive(Deserialize)]
pub struct Nonce { nonce: String }

pub async fn hello(State(app): State<Arc<App>>, Query(q): Query<Nonce>) -> ApiResult<Json<swarm::Hello>> { Ok(Json(swarm::answer(&app, &q.nonce)?)) }

pub async fn ping(State(app): State<Arc<App>>) -> Json<Value> { Json(json!({ "node": swarm::load(&app).map(|s| s.node) })) }

#[derive(Deserialize)]
pub struct Peers { #[serde(default)] nodes: Vec<Node> }

pub async fn peers(State(app): State<Arc<App>>, Json(p): Json<Peers>) -> ApiResult<Json<Value>> {
    let s: Swarm = swarm::load(&app).ok_or_else(|| bad("нода не в рое"))?;
    mesh::merge(&app, &s, p.nodes);
    Ok(Json(json!({ "nodes": mesh::snapshot(&app, &s) })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_from_the_input_field() {
        assert_eq!(normalize("192.168.1.5", 8095).unwrap(), "https://192.168.1.5:8095");
        assert_eq!(normalize("http://my.host:9000/", 8095).unwrap(), "https://my.host:9000");
        assert_eq!(normalize("2a00::1", 8095).unwrap(), "https://[2a00::1]:8095");
        assert_eq!(normalize("[2a00::1]:7000", 8095).unwrap(), "https://[2a00::1]:7000");
        assert!(normalize("evil.com/x?y", 8095).is_none() && normalize("", 8095).is_none());
    }
}
