//! Единый вход к моделям: OpenAI-совместимые (Ollama, llama.cpp), Claude API и локальный Claude Code.
pub mod anthropic;
pub mod claude_code;
pub mod openai;
pub mod qwen_code;

use crate::{config::{Config, Embeddings, Provider}, tools::Tools};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use tokio::sync::mpsc::UnboundedSender;

/// Картинка (или PDF-скан для Claude) в реплике: тип и содержимое в base64.
pub struct Image { pub mime: String, pub data: String }

impl Image {
    pub fn claude_block(&self) -> Value {
        let kind = if self.mime == "application/pdf" { "document" } else { "image" };
        json!({ "type": kind, "source": { "type": "base64", "media_type": self.mime, "data": self.data } })
    }
}

/// Реплика диалога: роль "user" или "assistant".
pub struct Turn { pub role: &'static str, pub text: String, pub images: Vec<Image> }

impl Turn {
    pub fn text(role: &'static str, text: String) -> Self { Turn { role, text, images: Vec::new() } }
    /// Содержимое реплики в формате OpenAI: строка, а с картинками — список частей.
    pub fn openai_content(&self) -> Value {
        if self.images.is_empty() { return json!(self.text); }
        let mut parts = vec![json!({ "type": "text", "text": self.text })];
        parts.extend(self.images.iter().map(|i| json!({ "type": "image_url", "image_url": { "url": format!("data:{};base64,{}", i.mime, i.data) } })));
        json!(parts)
    }
    /// То же для Claude (API и Claude Code).
    pub fn claude_content(&self) -> Value {
        if self.images.is_empty() { return json!(self.text); }
        let mut parts: Vec<Value> = self.images.iter().map(Image::claude_block).collect();
        parts.push(json!({ "type": "text", "text": self.text }));
        json!(parts)
    }
}

pub struct Request<'a> {
    pub cfg: &'a Config,
    pub provider: &'a Provider,
    pub key: Option<&'a str>,
    pub system: &'a str,
    pub turns: &'a [Turn],
    /// Разрешить долгие рассуждения.
    pub think: bool,
}

/// Куда отправлять текст по мере генерации; накопленное сохраняется, если пользователь остановил ответ.
#[derive(Clone)]
pub struct Sink { pub tx: UnboundedSender<Value>, pub text: Arc<Mutex<String>> }

impl Sink {
    pub fn new(tx: UnboundedSender<Value>) -> Self { Sink { tx, text: Default::default() } }
    pub fn delta(&self, s: &str) {
        self.text.lock().unwrap_or_else(|e| e.into_inner()).push_str(s);
        let _ = self.tx.send(json!({ "t": "delta", "text": s }));
    }
    pub fn think(&self, s: &str) { let _ = self.tx.send(json!({ "t": "think", "text": s })); }
    pub fn status(&self, s: &str) { let _ = self.tx.send(json!({ "t": "status", "text": s })); }
    /// Текст до вызова инструмента был промежуточным: начинаем ответ заново.
    pub fn restart(&self) {
        self.text.lock().unwrap_or_else(|e| e.into_inner()).clear();
        let _ = self.tx.send(json!({ "t": "restart" }));
    }
    pub fn partial(&self) -> String { self.text.lock().unwrap_or_else(|e| e.into_inner()).clone() }
}

pub async fn run(http: &reqwest::Client, req: Request<'_>, tools: Option<&mut Tools>, sink: Option<&Sink>) -> Result<String, String> {
    let _working = crate::devices::busy(&req.provider.id);
    match req.provider.kind.as_str() {
        "openai" | "peer" => openai::run(http, req, tools, sink).await,
        "claude-code" => claude_code::run(req, tools, sink).await,
        "qwen-code" => qwen_code::run(req, tools, sink).await,
        "anthropic" => {
            let out = anthropic::run(http, req, tools).await?;
            if let Some(s) = sink { s.delta(&out); }
            Ok(out)
        }
        other => Err(format!("неизвестный тип модели: {other}")),
    }
}

/// POST с JSON; ошибки сервера модели возвращаются читаемым текстом.
pub(crate) async fn send(builder: reqwest::RequestBuilder, body: &Value, timeout: u64) -> Result<reqwest::Response, String> {
    let res = builder.json(body).timeout(std::time::Duration::from_secs(timeout.max(5))).send().await
        .map_err(|e| format!("модель недоступна: {}", e.without_url()))?;
    let status = res.status();
    if !status.is_success() {
        let text = res.text().await.unwrap_or_default();
        return Err(format!("модель вернула {status}: {}", text.chars().take(400).collect::<String>()));
    }
    Ok(res)
}

pub(crate) async fn post(builder: reqwest::RequestBuilder, body: &Value, timeout: u64) -> Result<Value, String> {
    send(builder, body, timeout).await?.json().await.map_err(|e| format!("непонятный ответ модели: {}", e.without_url()))
}

pub async fn embed(http: &reqwest::Client, cfg: &Embeddings, key: Option<&str>, texts: &[&str]) -> Result<Vec<Vec<f32>>, String> {
    let url = format!("{}/embeddings", cfg.url.trim_end_matches('/'));
    let mut builder = http.post(url);
    if let Some(k) = key { builder = builder.bearer_auth(k); }
    let res = post(builder, &json!({ "model": cfg.model, "input": texts }), 120).await?;
    let data = res["data"].as_array().ok_or("в ответе нет векторов")?;
    let out: Vec<Vec<f32>> = data.iter()
        .filter_map(|d| serde_json::from_value(d["embedding"].clone()).ok())
        .collect();
    if out.len() != texts.len() { return Err("число векторов не совпало".into()); }
    Ok(out)
}
