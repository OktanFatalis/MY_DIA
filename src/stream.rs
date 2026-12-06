//! Потоковый ответ: строки JSON. Если клиент оборвал соединение, генерация отменяется.
use axum::{body::{Body, Bytes}, http::header, response::{IntoResponse, Response}};
use serde_json::{json, Value};
use std::{convert::Infallible, time::Duration};
use tokio::sync::mpsc::{self, UnboundedReceiver, UnboundedSender};

pub fn channel() -> (UnboundedSender<Value>, Response) {
    let (tx, rx) = mpsc::unbounded_channel();
    let stream = futures_util::stream::unfold(rx, |mut rx: UnboundedReceiver<Value>| async move {
        // Пустые сигналы раз в секунду позволяют заметить, что клиент ушёл, пока модель молчит.
        let next = match tokio::time::timeout(Duration::from_secs(1), rx.recv()).await {
            Ok(Some(v)) => v,
            Ok(None) => return None,
            Err(_) => json!({ "t": "ping" }),
        };
        Some((Ok::<_, Infallible>(Bytes::from(format!("{next}\n"))), rx))
    });
    let response = ([(header::CONTENT_TYPE, "application/x-ndjson")], Body::from_stream(stream)).into_response();
    (tx, response)
}
