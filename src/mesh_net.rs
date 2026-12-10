//! Сеть роя: свои адреса (локальная сеть, VPN, интернет), поиск нод в локальной сети,
//! замер задержки до каждой ноды по каждому её адресу и обмен сведениями о рое.
use crate::{config, mesh::{self, Addr, Link}, swarm::{self, Swarm}, App};
use std::{collections::BTreeMap, net::{IpAddr, Ipv4Addr, Ipv6Addr}, sync::{Arc, Mutex}, time::{Duration, Instant}};

const VPN_NAMES: [&str; 12] = ["wg", "tun", "tap", "tailscale", "zt", "utun", "ppp", "nebula", "ipsec", "nordlynx", "mullvad", "proton"];
/// Мобильная сеть: свои серые адреса оператора снаружи недоступны, их не сообщаем.
const MOBILE: [&str; 5] = ["rmnet", "ccmni", "pdp", "wwan", "v4-rmnet"];
const VIRTUAL: [&str; 9] = ["docker", "br-", "veth", "virbr", "lxc", "vmnet", "vboxnet", "cni", "flannel"];

/// Вид адреса: "lan", "vpn" или "internet"; None — адрес снаружи не виден.
pub fn kind(iface: &str, ip: IpAddr) -> Option<&'static str> {
    if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() || VIRTUAL.iter().any(|p| iface.starts_with(p)) { return None; }
    // WireGuard и другие туннели в Linux — интерфейсы без канального уровня (type 65534), как бы они ни назывались.
    let tunnel = !iface.is_empty() && std::fs::read_to_string(format!("/sys/class/net/{iface}/type")).is_ok_and(|t| t.trim() == "65534");
    let vpn_iface = tunnel || VPN_NAMES.iter().any(|p| iface.starts_with(p));
    let mobile = MOBILE.iter().any(|p| iface.starts_with(p));
    match ip {
        IpAddr::V4(a) => {
            let o = a.octets();
            if a.is_link_local() || a.is_broadcast() { return None; }
            if mobile { return (!a.is_private() && !(o[0] == 100 && (o[1] & 0xc0) == 64)).then_some("internet"); }
            // 100.64.0.0/10 — адреса Tailscale и других оверлейных сетей.
            if vpn_iface || (o[0] == 100 && (o[1] & 0xc0) == 64) { return Some("vpn"); }
            Some(if a.is_private() { "lan" } else { "internet" })
        }
        IpAddr::V6(a) => {
            let s = a.segments()[0];
            if (s & 0xffc0) == 0xfe80 { return None; }
            if vpn_iface || (s & 0xff00) == 0xfd00 && a.segments()[1] == 0x7a11 { return Some("vpn"); }
            if (s & 0xfe00) == 0xfc00 { return (!mobile).then_some("lan"); }
            ((s & 0xe000) == 0x2000).then_some("internet")
        }
    }
}

/// Вид чужого адреса по одному IP (имени интерфейса не знаем).
pub fn kind_of_url(url: &str) -> &'static str {
    let host = url.trim_start_matches("https://").rsplit_once(':').map_or(url, |(h, _)| h).trim_matches(['[', ']']);
    host.parse::<IpAddr>().ok().and_then(|ip| kind("", ip)).unwrap_or("internet")
}

fn interfaces() -> Vec<(String, IpAddr)> {
    let mut out = Vec::new();
    // SAFETY: список от getifaddrs читается до freeifaddrs и не изменяется.
    unsafe {
        let mut head: *mut libc::ifaddrs = std::ptr::null_mut();
        if libc::getifaddrs(&mut head) != 0 { return out; }
        let mut cur = head;
        while !cur.is_null() {
            let ifa = &*cur;
            if !ifa.ifa_addr.is_null() && ifa.ifa_flags & libc::IFF_UP as u32 != 0 {
                let name = std::ffi::CStr::from_ptr(ifa.ifa_name).to_string_lossy().into_owned();
                match (*ifa.ifa_addr).sa_family as i32 {
                    libc::AF_INET => {
                        let sa = &*(ifa.ifa_addr as *const libc::sockaddr_in);
                        out.push((name, IpAddr::V4(Ipv4Addr::from(u32::from_be(sa.sin_addr.s_addr)))));
                    }
                    libc::AF_INET6 => {
                        let sa = &*(ifa.ifa_addr as *const libc::sockaddr_in6);
                        out.push((name, IpAddr::V6(Ipv6Addr::from(sa.sin6_addr.s6_addr))));
                    }
                    _ => {}
                }
            }
            cur = ifa.ifa_next;
        }
        libc::freeifaddrs(head);
    }
    out
}

/// Свои адреса порта синхронизации: заданные вручную, затем локальная сеть, VPN, интернет.
pub fn own_addrs() -> Vec<Addr> {
    let cfg = config::load();
    // Вид адреса можно указать после #: "https://10.99.99.1:8095#vpn".
    let mut out: Vec<Addr> = cfg.sync_public_urls.iter().filter(|u| u.trim().starts_with("https://")).map(|u| {
        let (url, kind) = u.trim().split_once('#').map_or((u.trim(), ""), |(a, b)| (a, b.trim()));
        let url = url.trim_end_matches('/').to_string();
        Addr { kind: if ["lan", "vpn", "internet"].contains(&kind) { kind.to_string() } else { kind_of_url(&url).to_string() }, url }
    }).collect();
    let auto = if cfg.mesh.auto_addrs { interfaces() } else { Vec::new() };
    let mut found: Vec<(u8, Addr)> = auto.into_iter().filter_map(|(iface, ip)| {
        let k = kind(&iface, ip)?;
        let host = if ip.is_ipv6() { format!("[{ip}]") } else { ip.to_string() };
        Some(([ "lan", "vpn", "internet"].iter().position(|x| *x == k).unwrap_or(3) as u8, Addr { url: format!("https://{host}:{}", cfg.sync_port), kind: k.into() }))
    }).collect();
    found.sort_by_key(|f| f.0);
    for (_, a) in found { if !out.contains(&a) { out.push(a); } }
    out.truncate(12);
    out
}

// --- поиск в локальной сети ---

/// Недавно услышанные маяки: (нода, адрес, метка, когда). Проверяются ключом роя тем, кто их читает.
type Beacons = Vec<(String, String, String, Instant)>;
static BEACONS: Mutex<Beacons> = Mutex::new(Vec::new());

fn beacon_tag(s: &Swarm, node: &str, port: &str) -> String { s.sign(&["beacon", node, port])[..32].to_string() }

/// Адреса нод этого роя, услышанные в локальной сети за последние secs секунд.
pub fn heard(s: &Swarm, secs: u64) -> Vec<(String, String)> {
    let list = BEACONS.lock().unwrap_or_else(|e| e.into_inner());
    list.iter().filter(|b| b.3.elapsed() < Duration::from_secs(secs) && b.0 != s.node && crate::auth::same(&b.2, &beacon_tag(s, &b.0, b.1.rsplit(':').next().unwrap_or(""))))
        .map(|b| (b.0.clone(), b.1.clone())).collect()
}

/// Порт маяков открывается совместно: несколько нод на одной машине (например, нода и Docker) слышат все маяки.
fn beacon_socket(port: u16) -> std::io::Result<tokio::net::UdpSocket> {
    use socket2::{Domain, Protocol, Socket, Type};
    let s = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
    s.set_reuse_address(true)?;
    s.set_broadcast(true)?;
    s.set_nonblocking(true)?;
    s.bind(&std::net::SocketAddr::from((Ipv4Addr::UNSPECIFIED, port)).into())?;
    tokio::net::UdpSocket::from_std(s.into())
}

/// Сообщает о себе в локальную сеть и слушает другие ноды.
pub async fn beacon(app: Arc<App>) {
    let cfg = config::load().mesh;
    let socket = match beacon_socket(cfg.beacon_port) {
        Ok(s) => s,
        Err(e) => { eprintln!("поиск нод в локальной сети выключен: порт {}: {e}", cfg.beacon_port); return; }
    };
    let mut buf = [0u8; 256];
    let mut next = Instant::now();
    loop {
        if Instant::now() >= next {
            next = Instant::now() + Duration::from_secs(config::load().mesh.beacon_secs.max(1));
            if let (Some(s), Some(_open)) = (swarm::load(&app), app.data_session().await) {
                let port = config::load().sync_port.to_string();
                let text = format!("MYDIA1 {} {port} {}", s.node, beacon_tag(&s, &s.node, &port));
                let _ = socket.send_to(text.as_bytes(), (Ipv4Addr::BROADCAST, cfg.beacon_port)).await;
            }
        }
        let Ok(Ok((n, from))) = tokio::time::timeout(Duration::from_secs(1), socket.recv_from(&mut buf)).await else { continue };
        let parts: Vec<&str> = std::str::from_utf8(&buf[..n]).unwrap_or("").split(' ').collect();
        let [ "MYDIA1", node, port, tag ] = parts[..] else { continue };
        if node.len() > 32 || port.parse::<u16>().is_err() || tag.len() != 32 { continue; }
        let host = if from.ip().is_ipv6() { format!("[{}]", from.ip()) } else { from.ip().to_string() };
        let mut list = BEACONS.lock().unwrap_or_else(|e| e.into_inner());
        list.retain(|b| b.3.elapsed() < Duration::from_secs(120) && !(b.0 == node && b.1.ends_with(&host)));
        list.push((node.to_string(), format!("https://{host}:{port}"), tag.to_string(), Instant::now()));
        list.truncate(64);
    }
}

// --- замеры и обмен сведениями ---

/// Полный текст ошибки запроса без адреса: вид (таймаут, нет соединения…) и цепочка причин (TLS, DNS, отказ).
pub fn why(e: &reqwest::Error) -> String {
    let kind = if e.is_timeout() { "таймаут" } else if e.is_connect() { "нет соединения" } else if e.is_decode() { "неверный ответ" } else { "ошибка запроса" };
    let mut out = match e.status() { Some(st) => format!("{kind} {st}"), None => kind.to_string() };
    let mut src = std::error::Error::source(e);
    while let Some(x) = src { let t = x.to_string(); if !out.contains(&t) { out = format!("{out}: {t}"); } src = x.source(); }
    plain(out)
}

/// Частые причины — словами: устройство не пускает, когда приложение закрыто или диск заперт.
fn plain(error: String) -> String {
    if error.contains("close_notify") { "связь оборвалась: приложение на том устройстве перезапускается".into() }
    else if error.contains("Connection refused") { "приложение на том устройстве не запущено".into() } else { error }
}

/// Задержка до ноды по адресу (второй запрос, когда соединение уже открыто) или причина, почему адрес не отвечает.
async fn ping(app: &App, s: &Swarm, id: &str, url: &str) -> Result<u32, String> {
    let mut rtt = 0;
    for _ in 0..2 {
        let started = Instant::now();
        let res = app.http.get(format!("{url}/api/mesh/ping")).bearer_auth(s.token()).timeout(Duration::from_secs(3)).send().await.map_err(|e| why(&e))?;
        let res = res.error_for_status().map_err(|e| why(&e))?;
        let body: serde_json::Value = res.json().await.map_err(|e| why(&e))?;
        if body["node"] != id { return Err(format!("по адресу отвечает другая нода ({})", body["node"])); }
        rtt = started.elapsed().as_millis().clamp(1, 60_000) as u32;
    }
    Ok(rtt)
}

/// Небольшая надбавка по виду адреса: при равной задержке — локальная сеть, потом VPN, потом интернет.
fn penalty(kind: &str) -> u32 { match kind { "lan" => 0, "vpn" => 2, _ => 5 } }

/// Лучший прямой путь до ноды из всех её адресов. Итог по каждому адресу — в журнал (при изменении).
async fn measure(app: &App, s: &Swarm, id: &str, name: &str, addrs: Vec<Addr>) -> Option<Link> {
    let tries = addrs.into_iter().map(|a| async move { (ping(app, s, id, &a.url).await, a) });
    let mut best: Option<Link> = None;
    for (got, a) in futures_util::future::join_all(tries).await {
        let text = match &got { Ok(rtt) => format!("{rtt} мс"), Err(e) => format!("нет: {e}") };
        crate::log::changed("mesh", &format!("{id} {}", a.url), &format!("{name} {} ({}) — {text}", a.url, a.kind));
        if let Ok(rtt) = got {
            if best.as_ref().is_none_or(|b| rtt + penalty(&a.kind) < b.rtt + penalty(&b.kind)) { best = Some(Link { url: a.url, kind: a.kind, rtt }); }
        }
    }
    best
}

/// Обмен сведениями о рое с нодой по прямой связи.
pub async fn gossip(app: &App, s: &Swarm, url: &str) -> Result<(), String> {
    let body = serde_json::json!({ "nodes": mesh::snapshot(app, s) });
    let res = app.http.post(format!("{url}/api/mesh/peers")).bearer_auth(s.token()).header("x-mydia", "1").json(&body)
        .timeout(Duration::from_secs(10)).send().await.map_err(|e| why(&e))?;
    let reply: serde_json::Value = res.error_for_status().map_err(|e| why(&e))?.json().await.map_err(|e| why(&e))?;
    mesh::merge(app, s, serde_json::from_value(reply["nodes"].clone()).unwrap_or_default());
    Ok(())
}

/// Знакомится с нодами, услышанными в локальной сети, которых ещё нет на карте.
async fn meet_heard(app: &App, s: &Swarm) {
    let known: Vec<String> = mesh::live(app).nodes.keys().cloned().collect();
    for (node, url) in heard(s, 60) {
        if known.contains(&node) {
            let mut live = mesh::live(app);
            let list = live.heard.entry(node).or_default();
            if !list.iter().any(|a| a.url == url) { list.push(Addr { url, kind: "lan".into() }); }
            continue;
        }
        match swarm::hello(s, &url).await {
            Ok((h, fp)) => { crate::log!("mesh", "знакомство в локальной сети: {} {url}", h.name); mesh::learn(app, &h.node, &h.name, &fp, &url); }
            Err(e) => crate::log::changed("mesh", &format!("heard {url}"), &format!("маяк {url}, знакомство не удалось: {e}")),
        }
    }
}

/// Один круг: знакомство, замеры всех путей, обмен сведениями, обратные каналы.
pub async fn round(app: &Arc<App>) {
    let Some(s) = swarm::load(app) else { return };
    meet_heard(app, &s).await;
    let targets: Vec<(String, String, Vec<Addr>)> = {
        let live = mesh::live(app);
        live.nodes.values().map(|n| {
            let mut addrs = n.addrs.clone();
            for a in live.heard.get(&n.id).into_iter().flatten() { if !addrs.contains(a) { addrs.push(a.clone()); } }
            (n.id.clone(), n.name.clone(), addrs)
        }).collect()
    };
    let found = futures_util::future::join_all(targets.into_iter().map(|(id, name, addrs)| { let s = &s; async move { (id.clone(), measure(app, s, &id, &name, addrs).await) } })).await;
    let direct: BTreeMap<String, Link> = found.into_iter().filter_map(|(id, l)| Some((id, l?))).collect();
    mesh::live(app).direct = direct.clone();
    for (id, link) in &direct {
        let result = gossip(app, &s, &link.url).await;
        if let Err(e) = &result { crate::log::changed("mesh", &format!("gossip {id}"), &format!("обмен сведениями с {id} ({}) не удался: {e}", link.url)); }
        else { crate::log::changed("mesh", &format!("gossip {id}"), &format!("обмен сведениями с {id} идёт ({})", link.url)); }
        let mut live = mesh::live(app);
        match result { Ok(()) => live.errors.remove(id), Err(e) => live.errors.insert(id.clone(), e) };
    }
    crate::tunnel::maintain(app, &s);
    summary(app);
}

/// Пути до всех нод одной строкой — в журнал, когда меняется вид пути (не задержка).
fn summary(app: &App) {
    let nodes: Vec<(String, String)> = mesh::live(app).nodes.values().map(|n| (n.id.clone(), n.name.clone())).collect();
    let parts: Vec<String> = nodes.iter().map(|(id, name)| match mesh::route(app, id) {
        Some(r) => format!("{name}: {:?} {} через [{}]", r.hop, r.kind, r.path[1..].join(" → ")),
        None => format!("{name}: нет пути"),
    }).collect();
    crate::log::changed("mesh", "summary", &format!("сеть {} · пути: {}", crate::auto_sync::network(app), if parts.is_empty() { "нод нет".into() } else { parts.join("; ") }));
}

pub async fn background(app: Arc<App>) {
    let mut last: Option<Instant> = None;
    loop {
        tokio::time::sleep(Duration::from_secs(2)).await;
        let every = Duration::from_secs(config::load().mesh.probe_secs.max(5));
        let kick = app.mesh_kick.swap(false, std::sync::atomic::Ordering::Relaxed);
        if !kick && last.is_some_and(|t| t.elapsed() < every) { continue; }
        if crate::auto_sync::network(&app) == "none" { continue; }
        let Some(_open) = app.data_session().await else { continue };
        last = Some(Instant::now());
        round(&app).await;
        if let Some(s) = swarm::load(&app) {
            for (_, _, url) in mesh::reachable(&app) { crate::spaces::pull(&app, &url, &s.token()).await; }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn address_kinds() {
        let ip = |s: &str| s.parse::<IpAddr>().unwrap();
        assert_eq!(kind("wlan0", ip("192.168.1.5")), Some("lan"));
        assert_eq!(kind("wg0", ip("10.99.99.2")), Some("vpn"));
        assert_eq!(kind("tailscale0", ip("100.101.1.2")), Some("vpn"));
        assert_eq!(kind("eth0", ip("100.70.1.2")), Some("vpn"));
        assert_eq!(kind("eth0", ip("85.1.2.3")), Some("internet"));
        assert_eq!(kind("docker0", ip("172.17.0.1")), None);
        assert_eq!(kind("lo", ip("127.0.0.1")), None);
        assert_eq!(kind("wlan0", ip("fe80::1")), None);
        assert_eq!(kind("wlan0", ip("2a00:1450::1")), Some("internet"));
        assert_eq!(kind("rmnet_data4", ip("100.82.164.47")), None);
        assert_eq!(kind("rmnet_data4", ip("85.1.2.3")), Some("internet"));
        assert_eq!(kind_of_url("https://[2a00:1450::1]:8095"), "internet");
        assert_eq!(kind_of_url("https://192.168.0.7:8095"), "lan");
        assert_eq!(kind_of_url("https://my.server.org:8095"), "internet");
    }
}
