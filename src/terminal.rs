//! Терминальный вид harness: Claude Code или Qwen Code в псевдотерминале, экран — по WebSocket.
//! Это полноценный доступ к компьютеру, поэтому: только с этого же компьютера, только со своей страницы,
//! только программы из настроек и только пока вход открыт.
use crate::{auth, config, models, util::{bad, forbidden, ApiResult}, App};
use axum::{extract::{ws::{Message, WebSocket, WebSocketUpgrade}, ConnectInfo, Query, State}, http::{header, HeaderMap}, response::Response, routing::get};
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Deserialize;
use std::{io::{Read, Write}, net::SocketAddr, sync::Arc, time::Duration};

#[derive(Deserialize)]
pub struct Open { provider: String, #[serde(default)] model: String, #[serde(default)] cols: u16, #[serde(default)] rows: u16, #[serde(default)] code: u8 }

/// Страница другого сайта тоже может открыть WebSocket на localhost — пускаем только свою.
fn same_origin(headers: &HeaderMap) -> bool {
    let text = |n| headers.get(n).and_then(|v| v.to_str().ok()).unwrap_or("");
    let origin = text(header::ORIGIN);
    let at = origin.strip_prefix("http://").or_else(|| origin.strip_prefix("https://"));
    at.is_some_and(|a| a == text(header::HOST))
}

pub(super) fn size(cols: u16, rows: u16) -> PtySize { PtySize { cols: cols.clamp(20, 400), rows: rows.clamp(5, 200), pixel_width: 0, pixel_height: 0 } }

/// Готовит запуск оболочки: только программы из настроек, в рабочей папке, с описанием программ этого компьютера.
pub(super) fn prepare(app: &App, cfg: &config::Config, id: &str, model: &str, code_mode: bool) -> ApiResult<(CommandBuilder, config::Provider)> {
    let mut provider = cfg.providers.iter().find(|p| p.id == id && super::is(&p.kind)).cloned().ok_or_else(|| bad("это не harness"))?;
    provider.apply(model, "");
    let mut command = CommandBuilder::new(super::bin(cfg, &provider.kind));
    if provider.kind == "qwen-code" {
        // Команды и правки — с подтверждением: без этого Qwen Code сам одобряет часть действий (режим меняется Shift+Tab).
        command.args(["--approval-mode", "default"]);
        command.args(super::qwen_model_args(cfg, &provider).map_err(bad)?);
    } else if provider.model != "default" && !provider.model.is_empty() {
        command.args(["--model", &provider.model]);
    }
    let notes = app.vault().join("notes");
    std::fs::create_dir_all(&notes)?;
    let notes = notes.canonicalize()?;
    let work = super::work_dir().unwrap_or_else(|| notes.clone());
    command.args(["--add-dir", &notes.to_string_lossy()]);
    command.args(["--append-system-prompt", &format!("Заметки пользователя: {}.\n{}", notes.display(), super::load().about.trim())]);
    command.cwd(work);
    command.env("TERM", "xterm-256color");
    // Экспериментальный Code Mode есть только у Claude Code и только в интерактивном сеансе.
    if code_mode && provider.kind == "claude-code" { command.env("CLAUDE_CODE_EXPERIMENTAL_CODE_MODE", "1"); }
    Ok((command, provider))
}

pub(super) type Pty = (Box<dyn MasterPty + Send>, Box<dyn Child + Send + Sync>, Box<dyn Read + Send>, Box<dyn Write + Send>);

pub(super) fn spawn(command: CommandBuilder, first: PtySize) -> Result<Pty, String> {
    let pair = native_pty_system().openpty(first).map_err(|e| e.to_string())?;
    let child = pair.slave.spawn_command(command).map_err(|e| e.to_string())?;
    drop(pair.slave);
    let reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    Ok((pair.master, child, reader, writer))
}

async fn open(State(app): State<Arc<App>>, ConnectInfo(peer): ConnectInfo<SocketAddr>, headers: HeaderMap, Query(q): Query<Open>, ws: WebSocketUpgrade) -> ApiResult<Response> {
    if !super::load().terminal || !auth::is_local(peer, &headers) || !same_origin(&headers) { return Err(forbidden("терминал открывается только на самом компьютере")); }
    let cfg = config::effective(&app.data);
    let (command, provider) = prepare(&app, &cfg, &q.provider, &q.model, q.code == 1)?;
    let first = size(q.cols, q.rows);
    Ok(ws.on_upgrade(move |socket| async move {
        // Qwen Code работает на локальной модели — сначала поднимаем её сервер.
        if let Err(e) = models::ensure(&app, &cfg, &provider, None).await {
            crate::log!("terminal", "модель не запустилась: {e}");
        }
        if let Err(e) = run(app, socket, command, first).await { crate::log!("terminal", "{e}"); }
    }))
}

#[derive(Deserialize)]
struct Input { #[serde(default)] i: String, #[serde(default)] resize: Option<(u16, u16)> }

async fn run(app: Arc<App>, mut socket: WebSocket, command: CommandBuilder, first: PtySize) -> Result<(), String> {
    let (master, mut child, mut reader, mut writer) = spawn(command, first)?;
    let (tx, mut output) = tokio::sync::mpsc::channel::<Vec<u8>>(64);
    std::thread::spawn(move || {
        let mut buffer = [0u8; 4096];
        while let Ok(n) = reader.read(&mut buffer) {
            if n == 0 || tx.blocking_send(buffer[..n].to_vec()).is_err() { break; }
        }
    });
    let mut check = tokio::time::interval(Duration::from_secs(3));
    loop {
        tokio::select! {
            piece = output.recv() => {
                let Some(piece) = piece else { break };
                if socket.send(Message::Binary(piece.into())).await.is_err() { break; }
            }
            got = socket.recv() => {
                let Some(Ok(message)) = got else { break };
                let Message::Text(t) = message else { continue };
                let Ok(input) = serde_json::from_str::<Input>(&t) else { continue };
                if let Some((cols, rows)) = input.resize { let _ = master.resize(size(cols, rows)); }
                if !input.i.is_empty() {
                    // Работа в терминале — не простой.
                    app.touch();
                    if writer.write_all(input.i.as_bytes()).and_then(|_| writer.flush()).is_err() { break; }
                }
            }
            // Вход закрыли — закрываем и терминал.
            _ = check.tick() => if app.open_session().await.is_none() { break },
        }
    }
    let _ = child.kill();
    let _ = tokio::task::spawn_blocking(move || child.wait()).await;
    let _ = socket.send(Message::Close(None)).await;
    Ok(())
}

pub fn routes() -> axum::Router<Arc<App>> {
    axum::Router::new().route("/api/terminal", get(open)).route("/api/devices/terminal", axum::routing::post(super::remote::order))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn foreign_pages_are_refused() {
        let head = |origin: &str| { let mut h = HeaderMap::new(); h.insert(header::HOST, "localhost:8090".parse().unwrap()); if !origin.is_empty() { h.insert(header::ORIGIN, origin.parse().unwrap()); } h };
        assert!(same_origin(&head("http://localhost:8090")));
        for bad in ["", "http://evil.example", "http://localhost:3000", "null"] { assert!(!same_origin(&head(bad)), "{bad}"); }
    }
}
