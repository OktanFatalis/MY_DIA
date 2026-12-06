//! Claude Messages API (прямой HTTP: официального SDK для Rust нет).
use super::{post, Request};
use crate::tools::Tools;
use serde_json::{json, Value};

const VERSION: &str = "2026-10-21";
const FALLBACK_BETA: &str = "server-side-fallback-2026-07-01";

/// Модели, для которых включаем серверный запасной вариант при отказе.
fn has_fallback(model: &str) -> bool {
    ["claude-opus-5", "claude-sonnet-5-5", "claude-fable-5-1", "claude-fable-5-2"].iter().any(|m| model.starts_with(m))
}

fn text_of(content: &[Value]) -> String {
    content.iter().filter(|b| b["type"] == "text").filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("\n").trim().to_string()
}

pub async fn run(http: &reqwest::Client, req: Request<'_>, mut tools: Option<&mut Tools>) -> Result<String, String> {
    let key = req.key.ok_or("не задан API-ключ Claude — добавьте его в настройках")?;
    let url = format!("{}/v1/messages", req.provider.url.trim_end_matches('/'));
    let model = &req.provider.model;
    let mut messages: Vec<Value> = req.turns.iter().map(|t| json!({ "role": t.role, "content": t.claude_content() })).collect();
    for _ in 0..=req.cfg.tool_rounds {
        let mut body = json!({ "model": model, "max_tokens": req.cfg.max_tokens, "system": req.system, "messages": messages });
        if !req.cfg.effort.is_empty() && !model.starts_with("claude-haiku-4") && !model.starts_with("claude-sonnet-4-5") {
            body["output_config"] = json!({ "effort": req.cfg.effort });
        }
        if let Some(t) = tools.as_deref() {
            body["tools"] = t.specs().iter()
                .map(|s| json!({ "name": s.name, "description": s.description, "input_schema": s.schema }))
                .collect();
        }
        let mut builder = http.post(&url).header("x-api-key", key).header("anthropic-version", VERSION);
        if has_fallback(model) {
            builder = builder.header("anthropic-beta", FALLBACK_BETA);
            body["fallbacks"] = json!("default");
        }
        let res = post(builder, &body, req.cfg.llm_timeout_secs).await?;
        let content = res["content"].as_array().cloned().unwrap_or_default();
        match res["stop_reason"].as_str().unwrap_or("") {
            "refusal" => return Err("Claude отклонил запрос (refusal). Переформулируйте или выберите другую модель.".into()),
            "tool_use" => {
                let t = tools.as_deref_mut().ok_or("модель вызвала инструмент, которого не давали")?;
                let mut results = Vec::new();
                for block in content.iter().filter(|b| b["type"] == "tool_use") {
                    let out = t.call(block["name"].as_str().unwrap_or(""), &block["input"]).await;
                    let failed = out.is_err();
                    results.push(json!({ "type": "tool_result", "tool_use_id": block["id"],
                        "content": out.unwrap_or_else(|e| e), "is_error": failed }));
                }
                // Ответ модели (включая блоки thinking) возвращаем без изменений.
                messages.push(json!({ "role": "assistant", "content": content }));
                messages.push(json!({ "role": "user", "content": results }));
            }
            reason => {
                let mut text = text_of(&content);
                if text.is_empty() { return Err(format!("Claude вернул пустой ответ ({reason})")); }
                if reason == "max_tokens" { text.push_str("\n\n_(ответ обрезан: достигнут max_tokens)_"); }
                return Ok(text);
            }
        }
    }
    Err("Claude не закончил работу с инструментами — увеличьте tool_rounds".into())
}
