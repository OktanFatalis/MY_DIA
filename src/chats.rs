//! Список чатов с пометкой, на какой модели шёл разговор.
use crate::{chat, config::{self, Config}, vault, App};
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

pub async fn list(State(app): State<Arc<App>>) -> Json<Vec<Info>> {
    let cfg = config::effective(&app.data);
    let root = app.vault();
    Json(tokio::task::spawn_blocking(move || {
        let mut out: Vec<Info> = vault::list(&root).into_iter()
            .filter(|e| !e.dir && vault::base_of(&e.path) == "chats" && e.path.ends_with(".md"))
            .map(|e| {
                let text = std::fs::read_to_string(root.join(&e.path)).unwrap_or_default();
                let meta = chat::parse(&text).into_iter().rev().find(|m| m.role == "assistant").map(|m| m.meta).unwrap_or_default();
                let (model, place) = place_of(&cfg, meta.split(" · ").nth(1).unwrap_or(""));
                Info { archived: e.path.starts_with(ARCHIVE), path: e.path, mtime: e.mtime, model, place }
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
