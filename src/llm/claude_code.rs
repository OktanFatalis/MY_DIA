//! Claude Code, установленный на этом компьютере: работает по вашей подписке, API-ключ не нужен.
//! Запускается без настроек и MCP пользователя, инструменты — только файловые и только внутри заметок.
use super::{Request, Sink};
use crate::tools::Tools;
use serde_json::{json, Value};
use std::process::Stdio;
use tokio::{io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader}, process::Command};

pub async fn run(req: Request<'_>, tools: Option<&mut Tools>, sink: Option<&Sink>) -> Result<String, String> {
    let mut command = Command::new(&req.cfg.claude_bin);
    command.args(["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
        "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence"]);
    command.arg("--append-system-prompt").arg(req.system);
    if !req.provider.model.is_empty() && req.provider.model != "default" { command.args(["--model", &req.provider.model]); }
    if !req.provider.effort.is_empty() { command.args(["--effort", &req.provider.effort]); }
    // Картинки передаются только потоковым вводом, блоками как в API.
    let pictures = req.turns.iter().any(|t| !t.images.is_empty());
    if pictures { command.args(["--input-format", "stream-json"]); }
    // Доступ к файлам — только при включённом «искать в базе»; писать можно лишь внутри notes/.
    match tools.as_deref().filter(|t| t.can_read) {
        Some(t) => {
            let vault = t.app.vault();
            let vault = vault.canonicalize().map_err(|e| e.to_string())?;
            command.current_dir(vault.join("notes"));
            if t.can_write {
                command.args(["--tools", "Read,Grep,Glob,Edit,Write", "--allowedTools", "Read,Grep,Glob,Edit,Write"]);
                command.args(["--permission-mode", "acceptEdits"]);
            } else {
                command.args(["--tools", "Read,Grep,Glob", "--allowedTools", "Read,Grep,Glob"]);
            }
        }
        None => {
            command.current_dir(std::env::temp_dir());
            command.args(["--tools", ""]);
        }
    }
    let history: String = req.turns.iter()
        .map(|t| format!("{}: {}\n\n", if t.role == "user" { "Пользователь" } else { "Ассистент" }, t.text)).collect();
    let prompt = if req.turns.len() == 1 { req.turns[0].text.clone() } else { format!("Диалог, ответь на последнюю реплику:\n\n{history}") };
    let input_bytes = if pictures {
        let mut content: Vec<Value> = req.turns.iter().flat_map(|t| &t.images).map(|i| i.claude_block()).collect();
        content.push(json!({ "type": "text", "text": prompt }));
        format!("{}\n", json!({ "type": "user", "message": { "role": "user", "content": content } }))
    } else { prompt };
    let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true)
        .spawn().map_err(|e| format!("Claude Code не запускается ({}): {e}", req.cfg.claude_bin))?;
    if let Some(mut input) = child.stdin.take() {
        input.write_all(input_bytes.as_bytes()).await.map_err(|e| e.to_string())?;
    }
    let mut errors = child.stderr.take().ok_or("нет потока ошибок")?;
    let error_text = tokio::spawn(async move { let mut s = String::new(); let _ = errors.read_to_string(&mut s).await; s });
    let mut lines = BufReader::new(child.stdout.take().ok_or("нет вывода")?).lines();
    let read = async {
        let mut result = None;
        while let Ok(Some(line)) = lines.next_line().await {
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            match v["type"].as_str() {
                Some("stream_event") => {
                    let delta = &v["event"]["delta"];
                    if let Some(s) = sink {
                        if let Some(t) = delta["text"].as_str() { s.delta(t); }
                        if let Some(t) = delta["thinking"].as_str() { s.think(t); }
                    }
                }
                Some("assistant") => {
                    for block in v["message"]["content"].as_array().into_iter().flatten().filter(|b| b["type"] == "tool_use") {
                        if let Some(s) = sink { s.restart(); s.status(&format!("Claude Code: {}", block["name"].as_str().unwrap_or(""))); }
                    }
                }
                Some("result") => {
                    let text = v["result"].as_str().unwrap_or("").to_string();
                    result = Some(if v["is_error"] == true { Err(text) } else { Ok(text) });
                }
                _ => {}
            }
        }
        result
    };
    let result = tokio::time::timeout(std::time::Duration::from_secs(req.cfg.llm_timeout_secs.max(60)), read).await
        .map_err(|_| "Claude Code не уложился в отведённое время".to_string())?;
    match result {
        Some(r) => r.map_err(|e| format!("Claude Code: {e}")),
        None => Err(format!("Claude Code завершился без ответа. {}", error_text.await.unwrap_or_default().chars().take(400).collect::<String>())),
    }
}
