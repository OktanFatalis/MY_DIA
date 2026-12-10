//! OpenAI-совместимый /chat/completions: поток, рассуждения и вызов инструментов.
use super::{send, Request, Sink};
use crate::tools::Tools;
use serde_json::{json, Value};

/// Убирает рассуждения вида <think>…</think> (Qwen и подобные).
pub fn strip_thinking(s: &str) -> String {
    match s.rsplit_once("</think>") {
        Some((_, tail)) => tail.trim().to_string(),
        None => if s.trim_start().starts_with("<think>") { String::new() } else { s.trim().to_string() },
    }
}

/// Некоторые маленькие модели присылают вызов инструмента обычным текстом:
/// <tool_call><function=имя><parameter=ключ>значение</parameter></function></tool_call>
pub fn text_calls(content: &str) -> Vec<(String, String, String)> {
    content.split("<function=").skip(1).filter_map(|block| {
        let (name, rest) = block.split_once('>')?;
        let body = rest.split("</function>").next()?;
        let args: serde_json::Map<String, Value> = body.split("<parameter=").skip(1).filter_map(|p| {
            let (key, value) = p.split_once('>')?;
            Some((key.trim().to_string(), json!(value.split("</parameter>").next()?.trim())))
        }).collect();
        Some((String::new(), name.trim().to_string(), Value::Object(args).to_string()))
    }).collect()
}

#[derive(Default)]
pub struct Reply { pub content: String, shown: usize, pub calls: Vec<(String, String, String)>,
    /// От harness другого устройства: что он сделал и номер его сеанса.
    actions: Vec<String>, session: String }

impl Reply {
    /// Разбирает один кусок потока и показывает новый видимый текст.
    pub fn feed(&mut self, chunk: &Value, sink: Option<&Sink>) {
        let delta = &chunk["choices"][0]["delta"];
        self.actions.extend(chunk["mydia_actions"].as_array().into_iter().flatten().filter_map(|a| a.as_str().map(String::from)));
        if let Some(id) = chunk["mydia_session"].as_str() { self.session = id.into(); }
        if let Some(t) = delta["reasoning_content"].as_str().or_else(|| delta["reasoning"].as_str()) {
            if let Some(s) = sink { if !t.is_empty() { s.think(t); } }
        }
        if let Some(t) = delta["content"].as_str() {
            self.content.push_str(t);
            let visible = strip_thinking(&self.content);
            if let Some(new) = visible.get(self.shown..).filter(|n| !n.is_empty()) {
                if let Some(s) = sink { s.delta(new); }
                self.shown = visible.len();
            }
        }
        for call in delta["tool_calls"].as_array().into_iter().flatten() {
            let index = call["index"].as_u64().unwrap_or(0) as usize;
            if index > 32 { continue; }
            while self.calls.len() <= index { self.calls.push(Default::default()); }
            let slot = &mut self.calls[index];
            if let Some(id) = call["id"].as_str() { slot.0 = id.into(); }
            if let Some(n) = call["function"]["name"].as_str() {
                // Аргументы могут писаться долго — показываем, что модель занята инструментом.
                if slot.1.is_empty() && !n.is_empty() { if let Some(s) = sink { s.status(&format!("Инструмент: {n}…")); } }
                slot.1.push_str(n);
            }
            match &call["function"]["arguments"] {
                Value::String(a) => slot.2.push_str(a),
                Value::Null => {}
                other => slot.2 = other.to_string(),
            }
        }
    }
}

/// Читает ответ: поток SSE или, если сервер не умеет, обычный JSON.
async fn read(mut res: reqwest::Response, sink: Option<&Sink>) -> Result<Reply, String> {
    let mut reply = Reply::default();
    let streaming = res.headers().get("content-type").and_then(|v| v.to_str().ok()).is_some_and(|v| v.contains("event-stream"));
    if !streaming {
        let body: Value = res.json().await.map_err(|e| format!("непонятный ответ модели: {}", e.without_url()))?;
        let message = &body["choices"][0]["message"];
        reply.feed(&json!({ "choices": [{ "delta": message }] }), sink);
        return Ok(reply);
    }
    let mut buffer: Vec<u8> = Vec::new();
    while let Some(bytes) = res.chunk().await.map_err(|e| format!("обрыв ответа модели: {}", e.without_url()))? {
        buffer.extend_from_slice(&bytes);
        while let Some(end) = buffer.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = buffer.drain(..=end).collect();
            let line = String::from_utf8_lossy(&line);
            let Some(data) = line.trim().strip_prefix("data:").map(str::trim) else { continue };
            if data == "[DONE]" { return Ok(reply); }
            let Ok(chunk) = serde_json::from_str::<Value>(data) else { continue };
            if let Some(e) = chunk["error"]["message"].as_str() { return Err(e.to_string()); }
            reply.feed(&chunk, sink);
        }
    }
    Ok(reply)
}

/// Отказ из-за картинки объясняем по-человечески.
fn explain(error: String, pictures: bool) -> String {
    let lower = error.to_lowercase();
    if pictures && ["image", "mmproj", "multimodal", "vision"].iter().any(|w| lower.contains(w)) {
        return "эта модель не видит изображения (серверу нужен файл mmproj). Выберите Claude Code, Claude API или модель с поддержкой картинок".into();
    }
    error
}

pub async fn run(http: &reqwest::Client, req: Request<'_>, mut tools: Option<&mut Tools>, sink: Option<&Sink>) -> Result<String, String> {
    let url = format!("{}/chat/completions", req.provider.url.trim_end_matches('/'));
    let mut messages = vec![json!({ "role": "system", "content": req.system })];
    messages.extend(req.turns.iter().map(|t| json!({ "role": t.role, "content": t.openai_content() })));
    let pictures = req.turns.iter().any(|t| !t.images.is_empty());
    for round in 0..=req.cfg.tool_rounds {
        let mut body = json!({ "model": req.provider.model, "messages": messages, "stream": sink.is_some(),
            // llama.cpp читает первое поле, Ollama — второе; лишнее сервер пропускает.
            "chat_template_kwargs": { "enable_thinking": req.think, "reasoning_effort": if req.think { "high" } else { "off" } } });
        if !req.think { body["reasoning_effort"] = json!("none"); }
        // Другой ноде передаём выбранные модель и глубину рассуждений Claude Code.
        if req.provider.kind == "peer" {
            body["mydia"] = json!({ "model": req.provider.choice, "effort": req.provider.effort });
            if let Some(t) = tools.as_deref() {
                body["mydia"]["session"] = json!(t.session);
                if t.computer {
                    // Пароль и вывод команд не должны идти через посредника.
                    if req.provider.url.contains("/api/mesh/via/") { return Err("нет прямой связи с компьютером — нужны одна сеть Wi-Fi или VPN".into()); }
                    body["mydia"]["access"] = json!("computer");
                    body["mydia"]["password"] = json!(t.password);
                }
            }
        }
        if let Some(t) = tools.as_deref() {
            if round < req.cfg.tool_rounds {
                body["tools"] = t.specs().iter().map(|s| json!({ "type": "function", "function": {
                    "name": s.name, "description": s.description, "parameters": s.schema } })).collect();
            }
        }
        let mut builder = http.post(&url);
        if let Some(k) = req.key { builder = builder.bearer_auth(k); }
        let response = send(builder, &body, req.cfg.llm_timeout_secs).await.map_err(|e| explain(e, pictures))?;
        let mut reply = read(response, sink).await?;
        if let Some(t) = tools.as_deref_mut().filter(|_| !reply.session.is_empty()) {
            t.session = std::mem::take(&mut reply.session);
            t.actions.append(&mut reply.actions);
        }
        if reply.calls.is_empty() && reply.content.contains("<tool_call>") {
            reply.calls = text_calls(&reply.content);
            reply.content = reply.content.split("<tool_call>").next().unwrap_or("").to_string();
        }
        let calls: Vec<_> = reply.calls.iter().filter(|c| !c.1.is_empty()).collect();
        let Some(t) = tools.as_deref_mut().filter(|_| !calls.is_empty()) else {
            let text = strip_thinking(&reply.content);
            return if text.is_empty() { Err("модель вернула пустой ответ".into()) } else { Ok(text) };
        };
        let ids: Vec<String> = calls.iter().enumerate()
            .map(|(i, c)| if c.0.is_empty() { format!("call_{round}_{i}") } else { c.0.clone() }).collect();
        messages.push(json!({ "role": "assistant", "content": reply.content, "tool_calls": calls.iter().zip(&ids).map(|(c, id)|
            json!({ "id": id, "type": "function", "function": { "name": c.1, "arguments": c.2 } })).collect::<Vec<_>>() }));
        if let Some(s) = sink { s.restart(); }
        for (call, id) in calls.iter().zip(&ids) {
            if let Some(s) = sink { s.status(&format!("Инструмент: {}", call.1)); }
            let args = if call.2.trim().is_empty() { Some(json!({})) } else { serde_json::from_str::<Value>(&call.2).ok() };
            let output = match args {
                Some(a) => t.call(&call.1, &a).await.unwrap_or_else(|e| format!("Ошибка: {e}")),
                None => "Ошибка: аргументы не являются JSON".into(),
            };
            messages.push(json!({ "role": "tool", "tool_call_id": id, "content": output }));
        }
    }
    Err("модель не закончила работу с инструментами — увеличьте tool_rounds".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thinking_is_removed() {
        assert_eq!(strip_thinking("<think>a\nb</think>\n\nОтвет"), "Ответ");
        assert_eq!(strip_thinking("<think>ещё думаю"), "");
        assert_eq!(strip_thinking(" Ответ "), "Ответ");
    }

    #[test]
    fn textual_tool_call_is_understood() {
        let calls = text_calls("<tool_call>\n<function=read_note>\n<parameter=path>\nnotes/a.md\n</parameter>\n</function>\n</tool_call>");
        assert_eq!(calls, vec![(String::new(), "read_note".into(), "{\"path\":\"notes/a.md\"}".into())]);
    }

    #[test]
    fn stream_pieces_are_joined() {
        let mut r = Reply::default();
        for c in [json!({"content": "При"}), json!({"content": "вет"}),
            json!({"tool_calls": [{"index": 0, "id": "x", "function": {"name": "f", "arguments": "{\"a\":"}}]}),
            json!({"tool_calls": [{"index": 0, "function": {"arguments": "1}"}}]})] {
            r.feed(&json!({ "choices": [{ "delta": c }] }), None);
        }
        assert_eq!(r.content, "Привет");
        assert_eq!(r.calls, vec![("x".into(), "f".into(), "{\"a\":1}".into())]);
    }
}
