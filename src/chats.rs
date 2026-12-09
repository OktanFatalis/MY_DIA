//! Список чатов с пометкой, на какой модели шёл разговор.
use crate::{chat, config::{self, Config}, rooms, vault, App};
use axum::{extract::State, Json};
use serde::Serialize;
use std::sync::Arc;

pub const ARCHIVE: &str = "chats/Архив/";

#[derive(Serialize)]
pub struct Info {
    pub path: String,
    pub mtime: i64,
    pub archived: bool,
    pub model: String,
    /// local — на этой ноде, peer — на другой, cloud — в облаке; пусто — ответа ещё не было.
    pub place: &'static str,
    /// Чат-папка: вид (ai/notes), название, хранение; у обычного чата-файла — ai, имя файла, all.
    pub kind: String,
    pub title: String,
    pub storage: String,
    /// Начало последнего сообщения и число сообщений — для списка, как в мессенджере.
    pub preview: String,
    pub count: usize,
    /// Значок чата-папки: эмодзи или путь к фото.
    pub icon: String,
    pub photo: String,
}

/// По имени модели из подписи ответа определяет, где она работала.
pub fn place_of(cfg: &Config, model: &str) -> (String, &'static str) {
    if model.is_empty() { return (String::new(), ""); }
    let side = |cloud: bool, other: &'static str| if cloud { "cloud" } else { other };
    if let Some(p) = cfg.providers.iter().find(|p| p.model == model) { return (p.name.clone(), side(p.cloud, "local")); }
    if let Some(p) = cfg.providers.iter().find(|p| p.models.iter().any(|m| m == model)) { return (format!("{} · {model}", p.name), side(p.cloud, "local")); }
    // Модель другой ноды подписана её идентификатором.
    if let Some(p) = cfg.providers.iter().find(|p| p.id == model) { return (p.name.clone(), side(p.cloud, "peer")); }
    (model.to_string(), side(model.starts_with("claude"), "peer"))
}

/// Строка списка, как в мессенджере: начало текста без разметки, а вместо вложений — «🖼 Фото», «🎵 Аудио» или «📎 Файл».
fn preview(m: &chat::Message, index: usize) -> String {
    let text: String = m.text.lines().filter(|l| !l.trim_start().starts_with("![[")).collect::<Vec<_>>().join(" ");
    let clean = text.replace(['*', '_', '#', '`', '>'], "").split_whitespace().collect::<Vec<_>>().join(" ");
    if !clean.is_empty() { return clean.chars().take(90).collect(); }
    match rooms::media(index, m).first().map(|i| i.kind) { Some("photo") => "🖼 Фото".into(), Some("voice") => "🎵 Аудио".into(), Some(_) => "📎 Файл".into(), None => String::new() }
}

pub async fn list(State(app): State<Arc<App>>) -> Json<Vec<Info>> {
    let cfg = config::effective(&app.data);
    let root = app.vault();
    Json(tokio::task::spawn_blocking(move || {
        let mut out: Vec<Info> = vault::list(&root).into_iter()
            .filter(|e| !e.dir && vault::base_of(&e.path) == "chats" && e.path.ends_with(".md") && !e.path.contains("/files/"))
            .map(|e| {
                let text = std::fs::read_to_string(root.join(&e.path)).unwrap_or_default();
                let messages = chat::parse(&text);
                let meta = messages.iter().rev().find(|m| m.role == "assistant").map(|m| m.meta.clone()).unwrap_or_default();
                let (model, place) = place_of(&cfg, meta.split(" · ").nth(1).unwrap_or(""));
                let last = messages.last().map(|m| preview(m, messages.len() - 1));
                let room = rooms::dir_of(&e.path).map(|d| rooms::read(&root, d));
                Info { archived: e.path.starts_with(ARCHIVE), mtime: e.mtime, model, place, preview: last.unwrap_or_default(), count: messages.len(),
                    kind: room.as_ref().map_or("ai".into(), |r| r.kind.clone()), title: room.as_ref().map_or(String::new(), |r| r.title.clone()),
                    icon: room.as_ref().map_or(String::new(), |r| r.icon.clone()), photo: room.as_ref().map_or(String::new(), |r| r.photo.clone()),
                    storage: room.map_or("all".into(), |r| r.storage), path: e.path }
            }).collect();
        out.sort_by_key(|i| std::cmp::Reverse(i.mtime));
        out
    }).await.unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Provider;

    #[test]
    fn model_place_is_recognised() {
        let p = |id: &str, model: &str, cloud| Provider { id: id.into(), name: id.to_uppercase(), kind: "openai".into(), url: String::new(), model: model.into(), cloud,
            service: String::new(), models: if cloud { vec!["opus".into()] } else { Vec::new() }, efforts: Vec::new(), effort: String::new(), choice: String::new() };
        let cfg = Config { providers: vec![p("light", "qwen-small", false), p("claude-code", "default", true)], ..Default::default() };
        assert_eq!(place_of(&cfg, "qwen-small").1, "local");
        assert_eq!(place_of(&cfg, "opus"), ("CLAUDE-CODE · opus".into(), "cloud"));
        assert_eq!(place_of(&cfg, "light").1, "peer");
        assert_eq!(place_of(&cfg, "unknown-35b").1, "peer");
        assert_eq!(place_of(&cfg, "").1, "");
    }
}
