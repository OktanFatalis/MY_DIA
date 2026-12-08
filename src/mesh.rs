//! Карта роя: какие ноды есть, по каким адресам, кто кого видит и с какой задержкой; кратчайший путь до каждой.
//! Каждая нода сама меряет свои прямые связи и рассказывает о них остальным; путь ищется по всем связям роя.
use crate::{config::{self, Settings}, swarm::{self, Swarm}, util::write_atomic, App};
use serde::{Deserialize, Serialize};
use std::{cmp::Reverse, collections::{BTreeMap, BinaryHeap}, sync::{Mutex, MutexGuard}};

#[derive(Clone, Serialize, Deserialize, Default, Debug, PartialEq)]
#[serde(default)]
pub struct Addr { pub url: String, pub kind: String }

#[derive(Clone, Serialize, Deserialize, Default, Debug)]
#[serde(default)]
pub struct Node {
    pub id: String,
    pub name: String,
    pub fp: String,
    pub addrs: Vec<Addr>,
    /// Кого эта нода достаёт напрямую: задержка в мс.
    pub links: BTreeMap<String, u32>,
    /// Кого эта нода достаёт через обратный канал, который те держат к ней.
    pub tunnels: BTreeMap<String, u32>,
    /// Время сведений по часам самой ноды: из двух версий верна более новая.
    pub version: i64,
}

/// Прямая связь, измеренная этой нодой.
#[derive(Clone, Serialize, Debug)]
pub struct Link { pub url: String, pub kind: String, pub rtt: u32 }

#[derive(Default)]
pub struct Live {
    pub nodes: BTreeMap<String, Node>,
    /// Когда сведения о ноде обновились у нас (по нашим часам).
    pub fresh: BTreeMap<String, i64>,
    pub direct: BTreeMap<String, Link>,
    /// Адреса, услышанные в локальной сети.
    pub heard: BTreeMap<String, Vec<Addr>>,
    pub errors: BTreeMap<String, String>,
}

#[derive(Default)]
pub struct State { live: Mutex<Live>, pub tunnels: crate::tunnel::Tunnels }

pub fn live(app: &App) -> MutexGuard<'_, Live> { app.mesh.live.lock().unwrap_or_else(|e| e.into_inner()) }
pub fn now() -> i64 { chrono::Utc::now().timestamp() }

/// Пересылка через ноду дороже прямой связи с той же задержкой; обратный канал — ещё дороже.
const HOP_COST: u32 = 15;
pub const TUNNEL_COST: u32 = 40;
/// Сведения, не обновлявшиеся столько секунд, в путях не учитываются.
const STALE: i64 = 300;
/// Ноду, о которой ничего не слышно месяц, забываем.
const FORGET: i64 = 30 * 86400;

pub type Graph = BTreeMap<String, Vec<(String, u32)>>;

fn graph(live: &Live, me: &str, attached: &[String], at: i64) -> Graph {
    let mut g = Graph::new();
    let mine = g.entry(me.to_string()).or_default();
    for (id, l) in &live.direct { mine.push((id.clone(), l.rtt.max(1))); }
    for id in attached.iter().filter(|id| !live.direct.contains_key(*id)) { mine.push((id.clone(), TUNNEL_COST)); }
    for (id, n) in &live.nodes {
        if id == me || at - live.fresh.get(id).copied().unwrap_or(0) > STALE { continue; }
        let out = g.entry(id.clone()).or_default();
        out.extend(n.links.iter().map(|(to, rtt)| (to.clone(), rtt + HOP_COST)));
        out.extend(n.tunnels.iter().map(|(to, rtt)| (to.clone(), rtt + HOP_COST)));
    }
    g
}

/// Дейкстра: путь (от from до to включительно) и его цена.
pub fn shortest<'a>(g: &'a Graph, from: &'a str, to: &str) -> Option<(Vec<String>, u32)> {
    let mut best: BTreeMap<&str, (u32, &str)> = BTreeMap::from([(from, (0, ""))]);
    let mut queue = BinaryHeap::from([Reverse((0u32, from))]);
    while let Some(Reverse((cost, at))) = queue.pop() {
        if at == to { break; }
        if best.get(at).is_some_and(|b| b.0 < cost) { continue; }
        for (next, w) in g.get(at).into_iter().flatten() {
            let c = cost.saturating_add(*w);
            if best.get(next.as_str()).is_none_or(|b| c < b.0) {
                best.insert(next, (c, at));
                queue.push(Reverse((c, next)));
            }
        }
    }
    let cost = best.get(to)?.0;
    let mut path = vec![to.to_string()];
    while let Some((_, prev)) = best.get(path.last()?.as_str()).filter(|b| !b.1.is_empty()) { path.push(prev.to_string()); }
    path.reverse();
    (path.len() > 1).then_some((path, cost))
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Hop { Direct, Via, Tunnel }

#[derive(Clone, Debug, Serialize)]
pub struct Route { pub path: Vec<String>, pub cost: u32, pub hop: Hop, pub url: String, pub kind: String }

pub fn route(app: &App, target: &str) -> Option<Route> {
    let me = swarm::load(app)?.node;
    let attached = app.mesh.tunnels.attached();
    let live = live(app);
    let (path, cost) = shortest(&graph(&live, &me, &attached, now()), &me, target)?;
    let first = &path[1];
    let (hop, url, kind) = match live.direct.get(first) {
        Some(l) => (if first == target { Hop::Direct } else { Hop::Via }, l.url.clone(), l.kind.clone()),
        None => (Hop::Tunnel, String::new(), "tunnel".to_string()),
    };
    Some(Route { path, cost, hop, url, kind })
}

/// Адрес, к которому приписывается маршрут API ноды target: напрямую, через первую ноду пути или через свой порт к обратному каналу.
pub fn base_url(app: &App, target: &str) -> Option<String> {
    let r = route(app, target)?;
    Some(match r.hop {
        Hop::Direct => r.url,
        Hop::Via => format!("{}/api/mesh/via/{target}", r.url),
        Hop::Tunnel => format!("https://127.0.0.1:{}/api/mesh/via/{target}", config::load().sync_port),
    })
}

/// Ноды, до которых есть путь: (номер, имя, адрес API), ближние первыми.
pub fn reachable(app: &App) -> Vec<(String, String, String)> {
    let ids: Vec<(String, String)> = live(app).nodes.values().map(|n| (n.id.clone(), n.name.clone())).collect();
    let mut out: Vec<(u32, String, String, String)> = ids.into_iter()
        .filter_map(|(id, name)| { let r = route(app, &id)?; Some((r.cost, id.clone(), name, base_url(app, &id)?)) }).collect();
    out.sort();
    out.into_iter().map(|(_, id, name, url)| (id, name, url)).collect()
}

/// Основная нода для моделей и баз: выбранная в настройках, если до неё есть путь, иначе ближайшая.
pub fn primary(app: &App) -> Option<(String, String, String)> {
    let all = reachable(app);
    let chosen = config::read_json::<Settings>(&app.data.join("settings.json")).mesh_primary;
    all.iter().find(|n| Some(&n.0) == chosen.as_ref()).or(all.first()).cloned()
}

/// Ноды, с которыми синхронизируемся сами: те, до кого есть прямая связь. Остальные получают правки по цепочке.
pub fn sync_targets(app: &App) -> Vec<(String, String, String)> {
    let live = live(app);
    live.direct.iter().map(|(id, l)| (id.clone(), live.nodes.get(id).map(|n| n.name.clone()).unwrap_or_default(), l.url.clone())).collect()
}

/// Сведения о себе для остальных нод.
pub fn own(app: &App, s: &Swarm) -> Node {
    let fp = crate::tls::own_fingerprint(&app.data).unwrap_or_default();
    let attached = app.mesh.tunnels.attached();
    let live = live(app);
    Node { id: s.node.clone(), name: s.name.clone(), fp, addrs: crate::mesh_net::own_addrs(),
        links: live.direct.iter().map(|(id, l)| (id.clone(), l.rtt)).collect(),
        tunnels: attached.into_iter().filter(|id| !live.direct.contains_key(id)).map(|id| (id, TUNNEL_COST)).collect(), version: now() }
}

pub fn snapshot(app: &App, s: &Swarm) -> Vec<Node> {
    let mut all = vec![own(app, s)];
    all.extend(live(app).nodes.values().cloned());
    all
}

fn valid(n: &Node) -> bool {
    let hex = |s: &str, max: usize| !s.is_empty() && s.len() <= max && s.bytes().all(|b| b.is_ascii_hexdigit());
    hex(&n.id, 32) && n.fp.len() == 64 && hex(&n.fp, 64) && n.addrs.iter().all(|a| a.url.starts_with("https://")) && n.name.chars().count() <= 60
}

/// Принимает сведения от ноды роя. Возвращает true, если что-то поменялось.
pub fn merge(app: &App, s: &Swarm, nodes: Vec<Node>) -> bool {
    let t = now();
    let mut changed = false;
    {
        let mut live = live(app);
        for n in nodes.into_iter().filter(|n| n.id != s.node && valid(n) && n.version > t - FORGET) {
            if live.nodes.get(&n.id).is_none_or(|old| n.version > old.version) {
                live.fresh.insert(n.id.clone(), t);
                live.nodes.insert(n.id.clone(), n);
                changed = true;
            }
        }
        let before = live.nodes.len();
        live.nodes.retain(|_, n| n.version > t - FORGET);
        changed |= before != live.nodes.len();
    }
    if changed { persist(app); repin(app); }
    changed
}

/// Знакомство состоялось: нода с этим отпечатком знает ключ роя.
pub fn learn(app: &App, id: &str, name: &str, fp: &str, url: &str) {
    {
        let mut live = live(app);
        let node = live.nodes.entry(id.to_string()).or_insert_with(|| Node { id: id.into(), ..Default::default() });
        if node.fp != fp { node.fp = fp.into(); }
        if node.name.is_empty() { node.name = name.into(); }
        if !node.addrs.iter().any(|a| a.url == url) { node.addrs.push(Addr { url: url.into(), kind: crate::mesh_net::kind_of_url(url).into() }); }
    }
    persist(app);
    repin(app);
}

/// Доверяем сертификатам всех нод роя и своему (обратный канал идёт через свой порт).
pub fn repin(app: &App) {
    let mut fps: Vec<String> = live(app).nodes.values().map(|n| n.fp.clone()).collect();
    if swarm::load(app).is_some() { fps.extend(crate::tls::own_fingerprint(&app.data).ok()); }
    app.pin.set_all(fps);
}

fn file(app: &App) -> std::path::PathBuf { app.data.join("mesh.json") }

fn persist(app: &App) {
    let nodes = live(app).nodes.clone();
    if let Ok(text) = serde_json::to_vec_pretty(&nodes) { let _ = write_atomic(&file(app), &text); }
}

/// При открытии данных: прошлая карта роя (пути перемеряются заново).
pub fn restore(app: &App) {
    let nodes: BTreeMap<String, Node> = config::read_json(&file(app));
    *live(app) = Live { nodes, ..Default::default() };
    repin(app);
}

pub fn clear(app: &App) {
    *live(app) = Live::default();
    let _ = std::fs::remove_file(file(app));
    app.pin.set_all([]);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shortest_path_prefers_fast_relay_over_slow_direct() {
        let g: Graph = [("me", vec![("srv", 20), ("lap", 500)]), ("srv", vec![("lap", 30)]), ("lap", vec![])]
            .into_iter().map(|(a, e)| (a.to_string(), e.into_iter().map(|(b, w)| (b.to_string(), w)).collect())).collect();
        assert_eq!(shortest(&g, "me", "lap").unwrap(), (vec!["me".into(), "srv".into(), "lap".into()], 50));
        assert_eq!(shortest(&g, "me", "srv").unwrap().0.len(), 2);
        assert!(shortest(&g, "lap", "me").is_none());
    }

    #[test]
    fn phone_reaches_laptop_through_server() {
        let mut live = Live::default();
        live.direct.insert("srv".into(), Link { url: "https://s".into(), kind: "internet".into(), rtt: 40 });
        let mut srv = Node { id: "srv".into(), ..Default::default() };
        srv.links.insert("lap".into(), 10);
        live.nodes.insert("srv".into(), srv);
        live.fresh.insert("srv".into(), 1000);
        let (path, cost) = shortest(&graph(&live, "phone", &[], 1000), "phone", "lap").unwrap();
        assert_eq!((path.len(), cost), (3, 40 + 10 + HOP_COST));
        // Устаревшие сведения сервера не используются.
        assert!(shortest(&graph(&live, "phone", &[], 1000 + STALE + 1), "phone", "lap").is_none());
    }
}
