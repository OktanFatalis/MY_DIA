//! Хранение чатов по нодам. Чат с хранением «только здесь» или «на выбранных нодах» не участвует в общей
//! синхронизации; с нодами из своего списка он синхронизируется отдельно — по любому пути роя, так что
//! промежуточные ноды только пересылают его и ничего не сохраняют. Нода, которой нет в списке, свою
//! старую копию такого чата убирает в корзину.
use crate::{mesh, rooms::{self, Room}, swarm::Swarm, sync::{self, Peer, Report, Scope}, vault, App};
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{path::Path, sync::Arc, time::Duration};

#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
pub struct Policy { pub prefix: String, pub room: Room }

/// Чаты этой ноды с особым хранением: (папка с «/» на конце, настройки).
pub fn restricted(root: &Path) -> Vec<(String, Room)> {
    rooms::policies(root).into_iter().filter(|(_, r)| !r.shared_everywhere()).collect()
}

fn valid(prefix: &str) -> bool {
    vault::base_of(prefix) == "chats" && prefix.ends_with('/') && prefix.matches('/').count() >= 2 && !prefix.contains("..") && !prefix.contains('\\')
}

/// GET /api/sync/scopes на порту роя: какие чаты другим нодам не надо трогать общей синхронизацией.
pub async fn scopes(State(app): State<Arc<App>>) -> Json<Vec<Policy>> {
    Json(restricted(&app.vault()).into_iter().map(|(prefix, room)| Policy { prefix, room }).collect())
}

/// Папки, которые не участвуют в общей синхронизации с этой нодой: свои особые чаты и чаты с особым хранением у неё.
/// Если по более новым настройкам другой ноды наша нода такой чат хранить не должна, наша копия уходит в корзину.
pub async fn exclusions(peer: &Peer<'_>, s: &Swarm) -> Vec<String> {
    let app = peer.app;
    let root = app.vault();
    let mut out: Vec<String> = restricted(&root).into_iter().map(|p| p.0).collect();
    let request = peer.request(reqwest::Method::GET, "/api/sync/scopes", &[]).timeout(Duration::from_secs(15));
    let remote: Vec<Policy> = match peer.send(request).await { Ok(r) => r.json().await.unwrap_or_default(), Err(_) => Vec::new() };
    for p in remote.into_iter().filter(|p| valid(&p.prefix)) {
        let dir = p.prefix.trim_end_matches('/');
        let local = root.join(dir);
        if local.is_dir() && !p.room.nodes.contains(&s.node) && rooms::read(&root, dir).updated < p.room.updated {
            let _lock = app.write_lock.lock().await;
            match vault::to_trash(&app.data, &local) {
                Ok(()) => crate::log!("sync", "чат {dir} по новым настройкам хранится на других нодах — копия этой ноды в корзине"),
                Err(e) => crate::log!("sync", "чат {dir}: не удалось убрать копию: {e}"),
            }
        }
        if !out.contains(&p.prefix) { out.push(p.prefix); }
    }
    out
}

/// Чаты, которые надо синхронизировать отдельно: (папка, ноды-хранители кроме этой).
pub fn scoped_jobs(app: &App, s: &Swarm) -> Vec<(String, Vec<String>)> {
    restricted(&app.vault()).into_iter().filter(|(_, r)| r.storage == "nodes")
        .map(|(prefix, r)| (prefix, r.nodes.into_iter().filter(|n| *n != s.node).collect::<Vec<_>>()))
        .filter(|(_, nodes)| !nodes.is_empty()).collect()
}

/// Прошлое состояние пары «эта нода — нода-хранитель» для одного чата.
pub fn state_file(app: &App, node: &str, prefix: &str) -> std::path::PathBuf {
    let h: String = Sha256::digest(prefix.as_bytes()).iter().take(8).map(|b| format!("{b:02x}")).collect();
    app.data.join(format!("sync-chat-{node}-{h}.json"))
}

/// Синхронизирует особые чаты с их нодами-хранителями по лучшему пути роя. Возвращает, со сколькими удалось.
pub async fn run(app: &App, s: &Swarm, jobs: Vec<(String, Vec<String>)>, force: bool, total: &mut Report) -> usize {
    let mut reached = 0;
    for (prefix, nodes) in jobs {
        for node in nodes {
            // Настройки могли поменяться за время синхронизации: чат должен быть на месте, а нода — в списке хранящих.
            let dir = prefix.trim_end_matches('/');
            let room = rooms::read(&app.vault(), dir);
            if !app.vault().join(dir).join(rooms::MESSAGES).is_file() || room.storage != "nodes" || !room.nodes.contains(&node) { continue; }
            let name = mesh::live(app).nodes.get(&node).map(|n| n.name.clone()).unwrap_or_else(|| node.clone());
            let Some(url) = mesh::base_url(app, &node) else {
                crate::log::changed("sync", &format!("chat {prefix} {node}"), &format!("чат {prefix}: до ноды {name} сейчас нет пути — подождёт"));
                continue;
            };
            let route = mesh::route(app, &node).map(|r| format!("{:?} через [{}]", r.hop, r.path[1..].join(" → "))).unwrap_or_default();
            let peer = Peer { app, url, token: s.token(), node: node.clone() };
            match sync::exchange_with(&peer, &node, force, Scope::Chat(prefix.clone())).await {
                Ok(r) => {
                    crate::log!("sync", "чат {prefix} ↔ {name} ({route}): отправлено {}, получено {}, удалено {}", r.pushed, r.pulled, r.deleted);
                    reached += 1;
                    total.add(r, &format!("{name} · {}", prefix.trim_end_matches('/')));
                }
                Err(e) => { crate::log!("sync", "чат {prefix} ↔ {name}: {}", e.1); total.errors.push(format!("{name}: {}", e.1)); }
            }
        }
    }
    reached
}

#[cfg(test)]
mod tests {
    #[test]
    fn prefixes_are_checked() {
        assert!(super::valid("chats/Идеи/"));
        assert!(!super::valid("chats/"));
        assert!(!super::valid("notes/a/"));
        assert!(!super::valid("chats/../x/"));
    }
}
