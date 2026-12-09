//! Чаты-папки (как в Telegram): chats/<название>/chat.md — сообщения, chat.json — настройки, files/ — вложения.
//! Чат бывает с ИИ или «заметочный» (сообщения без ответа модели, обработать их можно потом).
//! Хранение настраивается для каждого чата: везде, только на этом устройстве или на выбранных нодах —
//! остальные ноды тогда лишь пересылают его (см. sync_scope).
use crate::{attach, chat, swarm, util::{bad, not_found, now_human, write_atomic, ApiResult}, vault, App};
use axum::{extract::{Query, State}, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{path::Path, sync::Arc};

pub const SETTINGS: &str = "chat.json";
pub const MESSAGES: &str = "chat.md";

#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq)]
#[serde(default)]
pub struct Room {
    /// "ai" — отвечает модель; "notes" — сообщения без ответа.
    pub kind: String,
    pub title: String,
    /// "all" — синхронизируется со всеми; "local" — только здесь; "nodes" — только на перечисленных нодах.
    pub storage: String,
    /// Ноды, которые хранят чат (своя всегда в списке).
    pub nodes: Vec<String>,
    /// Значок чата: эмодзи или фото из его папки (files/…); пусто — инициалы, как в мессенджере.
    pub icon: String,
    pub photo: String,
    /// Когда менялись настройки (миллисекунды): из двух версий верна более новая.
    pub updated: i64,
}

impl Room {
    pub fn shared_everywhere(&self) -> bool { !matches!(self.storage.as_str(), "local" | "nodes") }
}

/// Папка чата для пути его сообщений: chats/<…>/chat.md → chats/<…>. Обычный чат-файл — None.
pub fn dir_of(path: &str) -> Option<&str> {
    path.strip_suffix(&format!("/{MESSAGES}")).filter(|d| vault::base_of(d) == "chats" && d.contains('/'))
}

pub fn read(root: &Path, dir: &str) -> Room {
    let mut r: Room = std::fs::read_to_string(root.join(dir).join(SETTINGS)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    if r.kind.is_empty() { r.kind = "ai".into(); }
    if r.storage.is_empty() { r.storage = "all".into(); }
    if r.title.is_empty() { r.title = dir.rsplit('/').next().unwrap_or("").to_string(); }
    r
}

fn write(root: &Path, dir: &str, r: &Room) -> ApiResult<()> {
    write_atomic(&root.join(dir).join(SETTINGS), serde_json::to_string_pretty(r)?.as_bytes())?;
    Ok(())
}

/// Настройки чата из другой ноды новее своих? (для разрешения расхождений без копии-конфликта)
pub fn newer_settings(path: &str, theirs: &[u8], mine: &[u8]) -> bool {
    if !path.ends_with(&format!("/{SETTINGS}")) { return false; }
    let at = |b: &[u8]| serde_json::from_slice::<Room>(b).map(|r| r.updated).unwrap_or(0);
    at(theirs) > at(mine)
}

/// Правила хранения всех чатов-папок этой ноды (вместе с архивом).
pub fn policies(root: &Path) -> Vec<(String, Room)> {
    vault::list(root).into_iter().filter(|e| !e.dir && vault::base_of(&e.path) == "chats" && e.path.ends_with(&format!("/{SETTINGS}")))
        .filter_map(|e| { let dir = e.path.strip_suffix(&format!("/{SETTINGS}"))?.to_string(); let r = read(root, &dir); Some((format!("{dir}/"), r)) })
        .collect()
}

/// Настройки, приведённые к правилам: своя нода всегда хранит чат, «везде» — без списка.
fn normalized(mut r: Room, me: &str) -> ApiResult<Room> {
    if !["ai", "notes"].contains(&r.kind.as_str()) { return Err(bad("вид чата — ai или notes")); }
    if !["all", "local", "nodes"].contains(&r.storage.as_str()) { return Err(bad("хранение — all, local или nodes")); }
    r.title = r.title.trim().chars().take(80).collect();
    r.icon = r.icon.trim().chars().take(8).collect();
    r.nodes.retain(|n| !n.is_empty() && n.len() <= 32 && n.bytes().all(|b| b.is_ascii_hexdigit()));
    match r.storage.as_str() {
        "all" => r.nodes.clear(),
        "local" => r.nodes = vec![me.to_string()],
        _ => if !r.nodes.iter().any(|n| n == me) { r.nodes.insert(0, me.to_string()); },
    }
    r.nodes.dedup();
    r.updated = chrono::Utc::now().timestamp_millis();
    Ok(r)
}

/// Фото-значок — только файл из папки самого чата.
fn check_photo(r: &mut Room, dir: &str) {
    if !r.photo.is_empty() && (!r.photo.starts_with(&format!("{dir}/files/")) || r.photo.contains("..") || attach::mime(&r.photo).is_none()) { r.photo.clear(); }
}

fn me(app: &App) -> String { swarm::load(app).map(|s| s.node).unwrap_or_default() }

#[derive(Deserialize)]
pub struct Create { title: String, #[serde(default)] kind: String, #[serde(default)] storage: String, #[serde(default)] nodes: Vec<String>, #[serde(default)] icon: String }

pub async fn create(State(app): State<Arc<App>>, Json(c): Json<Create>) -> ApiResult<Json<Value>> {
    let title = c.title.trim();
    if title.is_empty() { return Err(bad("нужно название чата")); }
    let room = normalized(Room { kind: if c.kind.is_empty() { "notes".into() } else { c.kind }, title: title.into(), storage: if c.storage.is_empty() { "all".into() } else { c.storage },
        nodes: c.nodes, icon: c.icon, ..Default::default() }, &me(&app))?;
    let root = app.vault();
    let _lock = app.write_lock.lock().await;
    let base = vault::safe_name(title);
    let dir = (1..100).map(|i| if i == 1 { format!("chats/{base}") } else { format!("chats/{base} {i}") })
        .find(|d| !root.join(d).exists()).ok_or_else(|| bad("слишком много чатов с таким названием"))?;
    std::fs::create_dir_all(vault::resolve_writable(&root, &format!("{dir}/files"))?)?;
    write_atomic(&root.join(&dir).join(MESSAGES), b"")?;
    write(&root, &dir, &room)?;
    Ok(Json(json!({ "path": format!("{dir}/{MESSAGES}"), "room": room })))
}

#[derive(Deserialize)]
pub struct PathQ { path: String }

fn room_dir(path: &str) -> ApiResult<&str> { dir_of(path).ok_or_else(|| bad("у этого чата нет настроек: это обычный чат-файл")) }

pub async fn get(State(app): State<Arc<App>>, Query(q): Query<PathQ>) -> ApiResult<Json<Value>> {
    let dir = room_dir(&q.path)?;
    if !app.vault().join(dir).join(MESSAGES).exists() { return Err(not_found("чат не найден")); }
    Ok(Json(json!({ "room": read(&app.vault(), dir), "me": me(&app) })))
}

#[derive(Deserialize)]
pub struct Update { path: String, room: Room }

pub async fn update(State(app): State<Arc<App>>, Json(u): Json<Update>) -> ApiResult<Json<Value>> {
    let dir = room_dir(&u.path)?.to_string();
    let root = app.vault();
    vault::resolve_writable(&root, &u.path)?;
    let mut room = normalized(u.room, &me(&app))?;
    check_photo(&mut room, &dir);
    let _lock = app.write_lock.lock().await;
    write(&root, &dir, &room)?;
    app.mesh_kick.store(true, std::sync::atomic::Ordering::Relaxed);
    Ok(Json(json!({ "room": room })))
}

#[derive(Deserialize)]
pub struct Note { path: String, text: String }

/// Сообщение без ответа модели: текст, вложения, ссылки на заметки.
pub async fn note(State(app): State<Arc<App>>, Json(n): Json<Note>) -> ApiResult<Json<Value>> {
    let text = n.text.trim();
    if text.is_empty() { return Err(bad("пустое сообщение")); }
    if vault::base_of(&n.path) != "chats" || !n.path.ends_with(".md") { return Err(bad("это не чат")); }
    let full = vault::resolve_writable(&app.vault(), &n.path)?;
    let meta = now_human();
    let _lock = app.write_lock.lock().await;
    let current = std::fs::read_to_string(&full).map_err(|_| not_found("чат не найден"))?;
    write_atomic(&full, format!("{current}{}", chat::format_message("user", &meta, text)).as_bytes())?;
    app.reindex.notify_one();
    Ok(Json(json!({ "meta": meta, "index": chat::parse(&current).len() })))
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Item { pub kind: &'static str, pub target: String, pub index: usize, pub meta: String, pub text: String }

const AUDIO: [&str; 8] = ["ogg", "oga", "opus", "webm", "m4a", "mp3", "wav", "flac"];

fn kind_of(path: &str) -> &'static str {
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    if attach::mime(path).is_some() { "photo" } else if AUDIO.contains(&ext.as_str()) { "voice" } else if ext == "md" || ext == "canvas" { "note" } else { "file" }
}

/// Что есть в сообщении: фото, файлы, голосовые, заметки и ссылки.
pub fn media(index: usize, m: &chat::Message) -> Vec<Item> {
    let snippet: String = attach::split(&m.text).text.chars().take(140).collect();
    let item = |kind, target: String| Item { kind, target, index, meta: m.meta.clone(), text: snippet.clone() };
    let mut out = Vec::new();
    for part in m.text.split("[[").skip(1) {
        let Some((target, _)) = part.split_once("]]") else { continue };
        let target = target.split('|').next().unwrap_or("").trim();
        if target.is_empty() { continue; }
        out.push(item(if target.contains('.') { kind_of(target) } else { "note" }, target.to_string()));
    }
    for word in m.text.split(|c: char| c.is_whitespace() || "<>()\"'".contains(c)) {
        if word.starts_with("https://") || word.starts_with("http://") { out.push(item("link", word.trim_end_matches(['.', ',', ';', '!', '?']).to_string())); }
    }
    out
}

#[derive(Deserialize)]
pub struct Find { path: String, #[serde(default)] kind: String, #[serde(default)] q: String }

/// Поиск внутри чата: по виду вложений (photo, file, link, voice, note) и по тексту.
pub async fn find(State(app): State<Arc<App>>, Query(f): Query<Find>) -> ApiResult<Json<Value>> {
    if vault::base_of(&f.path) != "chats" || !f.path.ends_with(".md") { return Err(bad("это не чат")); }
    let text = std::fs::read_to_string(vault::resolve(&app.vault(), &f.path)?).map_err(|_| not_found("чат не найден"))?;
    let q = f.q.trim().to_lowercase();
    let messages = chat::parse(&text);
    let hit = |s: &str| q.is_empty() || s.to_lowercase().contains(&q);
    let mut items: Vec<Item> = Vec::new();
    for (i, m) in messages.iter().enumerate() {
        if f.kind.is_empty() || f.kind == "text" {
            if !q.is_empty() && hit(&m.text) {
                let plain = attach::split(&m.text).text;
                let at = plain.to_lowercase().find(&q).unwrap_or(0);
                let start = plain[..at].char_indices().rev().nth(40).map_or(0, |c| c.0);
                items.push(Item { kind: "text", target: String::new(), index: i, meta: m.meta.clone(), text: plain[start..].chars().take(160).collect() });
            }
            continue;
        }
        items.extend(media(i, m).into_iter().filter(|it| it.kind == f.kind && (hit(&it.target) || hit(&it.text))));
    }
    items.reverse();
    Ok(Json(json!({ "items": items, "total": messages.len() })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn media_is_found_in_messages() {
        let m = chat::Message { role: "user", meta: "t".into(), text: "Смотри https://example.org/a, и [[notes/Идея]]\n![[chats/X/files/фото.jpg]]\n![[chats/X/files/запись.ogg]]\n![[chats/X/files/отчёт.pdf]]".into() };
        let kinds: Vec<&str> = media(3, &m).iter().map(|i| i.kind).collect();
        assert_eq!(kinds, ["note", "photo", "voice", "file", "link"]);
        assert_eq!(media(3, &m).last().unwrap().target, "https://example.org/a");
    }

    #[test]
    fn storage_rules_keep_own_node() {
        let r = |s: &str, n: &[&str]| normalized(Room { kind: "notes".into(), title: " Т ".into(), storage: s.into(), nodes: n.iter().map(|x| x.to_string()).collect(), ..Default::default() }, "aa").unwrap();
        let mut p = Room { photo: "chats/Чужой/files/a.jpg".into(), ..Default::default() };
        check_photo(&mut p, "chats/Мой");
        assert!(p.photo.is_empty());
        assert_eq!(r("local", &["bb"]).nodes, ["aa"]);
        assert_eq!(r("nodes", &["bb"]).nodes, ["aa", "bb"]);
        assert!(r("all", &["bb"]).nodes.is_empty());
        assert_eq!(r("all", &[]).title, "Т");
        assert!(normalized(Room { kind: "x".into(), ..Default::default() }, "aa").is_err());
        assert_eq!(dir_of("chats/Идеи/chat.md"), Some("chats/Идеи"));
        assert_eq!(dir_of("chats/2026-12/a.md"), None);
    }
}
