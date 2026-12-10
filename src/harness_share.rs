//! Claude Code или Qwen Code этого компьютера в чате другого своего устройства. С доступом «Компьютер» —
//! те же условия, что у терминала по сети (ноутбук, пароль пространства); без него инструментов нет.
use super::remote::allow;
use crate::{config::{Config, Provider}, llm, tools::Tools, util::ApiResult, App};
use axum::{body::{Body, Bytes}, http::header, response::{IntoResponse, Response}};
use serde_json::{json, Value};
use std::{convert::Infallible, sync::Arc, time::Duration};

/// Отвечает потоком в формате /chat/completions: ход работы — как рассуждения, в конце — ответ и список дел.
pub async fn chat(app: Arc<App>, cfg: Config, provider: Provider, system: String, turns: Vec<llm::Turn>, wish: Value) -> ApiResult<Response> {
    let computer = wish["access"] == "computer";
    if computer { allow(wish["password"].as_str().unwrap_or("")).await?; }
    let session = wish["session"].as_str().unwrap_or("").chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(64).collect();
    let (tx, mut events) = tokio::sync::mpsc::unbounded_channel::<Value>();
    let (send, receive) = tokio::sync::mpsc::unbounded_channel::<String>();
    tokio::spawn(async move {
        let Some(_open) = app.data_session().await else { return };
        let sink = llm::Sink::new(tx);
        let mut tools = Tools { app: app.clone(), can_read: false, can_write: computer, bases: Vec::new(), actions: Vec::new(),
            calendar_only: false, computer, session, password: String::new() };
        let line = |v: Value| format!("data: {v}\n\n");
        let thinking = |text: String| line(json!({ "choices": [{ "delta": { "reasoning_content": text } }] }));
        let work = async {
            let request = llm::Request { cfg: &cfg, provider: &provider, key: None, system: &system, turns: &turns, think: false };
            let run = llm::run(&app.http, request, Some(&mut tools), Some(&sink));
            tokio::pin!(run);
            loop {
                tokio::select! {
                    done = &mut run => return done,
                    // Ход работы виден на телефоне; сам ответ уходит целиком в конце.
                    Some(event) = events.recv() => if event["t"] == "status" { let _ = send.send(thinking(format!("{}\n", event["text"].as_str().unwrap_or("")))); },
                    // Пустые строки держат связь и дают заметить, что телефон отменил запрос.
                    _ = tokio::time::sleep(Duration::from_secs(2)) => { let _ = send.send(": ждём\n\n".into()); }
                }
            }
        };
        let result = tokio::select! { r = work => r, _ = send.closed() => return };
        let _ = send.send(match result {
            Ok(reply) => line(json!({ "choices": [{ "delta": { "content": reply } }], "mydia_actions": tools.actions, "mydia_session": tools.session })),
            Err(e) => line(json!({ "error": { "message": e } })),
        });
        let _ = send.send("data: [DONE]\n\n".into());
    });
    let stream = futures_util::stream::unfold(receive, |mut rx| async move { rx.recv().await.map(|s| (Ok::<_, Infallible>(Bytes::from(s)), rx)) });
    Ok(([(header::CONTENT_TYPE, "text/event-stream")], Body::from_stream(stream)).into_response())
}
