//! Ход передачи файлов между нодами: сколько байт ушло/пришло по каждому файлу и каждой ноде.
//! Интерфейс рисует по нему полоски или кольца загрузки у фото и файлов в чате.
use axum::body::Bytes;
use futures_util::StreamExt;
use std::{collections::HashMap, sync::Mutex, time::Instant};

#[derive(Clone, Copy)]
pub struct Progress { pub sent: u64, pub at: Instant }

static MAP: Mutex<Option<HashMap<(String, String), Progress>>> = Mutex::new(None);

fn put(node: &str, path: &str, sent: u64) {
    let mut m = MAP.lock().unwrap_or_else(|e| e.into_inner());
    let m = m.get_or_insert_with(HashMap::new);
    m.retain(|_, p| p.at.elapsed().as_secs() < 600);
    m.insert((node.to_string(), path.to_string()), Progress { sent, at: Instant::now() });
}

/// Ход передачи файла на ноду (или с ноды), если она шла недавно.
pub fn get(node: &str, path: &str) -> Option<Progress> {
    MAP.lock().unwrap_or_else(|e| e.into_inner()).as_ref()?.get(&(node.to_string(), path.to_string())).copied()
}

const CHUNK: usize = 256 * 1024;

/// Тело запроса, которое отмечает, сколько уже отправлено.
pub fn upload_body(node: &str, path: &str, data: Vec<u8>) -> reqwest::Body {
    let (node, path) = (node.to_string(), path.to_string());
    put(&node, &path, 0);
    let chunks: Vec<Bytes> = data.chunks(CHUNK).map(Bytes::copy_from_slice).collect();
    let mut sent = 0u64;
    let stream = futures_util::stream::iter(chunks).map(move |c| {
        sent += c.len() as u64;
        put(&node, &path, sent);
        Ok::<_, std::io::Error>(c)
    });
    reqwest::Body::wrap_stream(stream)
}

/// Читает ответ, отмечая, сколько уже получено.
pub async fn download(node: &str, path: &str, res: reqwest::Response) -> Result<Vec<u8>, String> {
    let total = res.content_length().unwrap_or(0);
    let mut out = Vec::with_capacity(total as usize);
    let mut stream = res.bytes_stream();
    put(node, path, 0);
    while let Some(chunk) = stream.next().await {
        out.extend_from_slice(&chunk.map_err(|e| e.to_string())?);
        put(node, path, out.len() as u64);
    }
    Ok(out)
}
