//! Claude Code, установленный на этом компьютере: работает по вашей подписке, API-ключ не нужен.
//! Запускается без настроек и MCP пользователя. Инструменты: файлы заметок или, по выбору «Компьютер», всё в авто-режиме.
use super::{Request, Sink};
use crate::{harness::{self, Access}, tools::Tools};
use serde_json::{json, Value};
use std::process::Stdio;
use tokio::{io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader}, process::Command};

pub async fn run(req: Request<'_>, mut tools: Option<&mut Tools>, sink: Option<&Sink>) -> Result<String, String> {
    // Продолжаем тот же сеанс Claude Code: он помнит, что на самом деле видел и запускал.
    let resume = tools.as_deref().map(|t| t.session.clone()).unwrap_or_default();
    match attempt(&req, tools.as_deref_mut(), sink, &resume).await {
        Err(_) if !resume.is_empty() => attempt(&req, tools, sink, "").await,
        other => other,
    }
}

async fn attempt(req: &Request<'_>, tools: Option<&mut Tools>, sink: Option<&Sink>, resume: &str) -> Result<String, String> {
    let mut command = Command::new(&req.cfg.claude_bin);
    command.args(["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--strict-mcp-config", "--setting-sources", ""]);
    if !resume.is_empty() { command.args(["--resume", resume]); }
    if !req.provider.model.is_empty() && req.provider.model != "default" { command.args(["--model", &req.provider.model]); }
    if !req.provider.effort.is_empty() { command.args(["--effort", &req.provider.effort]); }
    // Картинки передаются только потоковым вводом, блоками как в API.
    let pictures = req.turns.iter().any(|t| !t.images.is_empty());
    if pictures { command.args(["--input-format", "stream-json"]); }
    let mut system = req.system.to_string();
    match tools.as_deref().filter(|t| t.can_read || t.computer) {
        // «Доступ: Компьютер» — команды, файлы и интернет; опасное отсекает авто-режим самого Claude Code.
        Some(t) if t.computer => {
            let notes = t.app.vault().join("notes").canonicalize().map_err(|e| e.to_string())?;
            let work = harness::work_dir().unwrap_or_else(|| notes.clone());
            command.current_dir(&work);
            command.arg("--add-dir").arg(&notes);
            command.args(["--tools", "Bash,Read,Edit,Write,Glob,Grep,WebSearch,WebFetch", "--permission-mode", "auto"]);
            system.push_str(&harness::rules(Access::Computer { work: &work, notes: &notes, shell: true }));
            system.push_str(&harness::calendar_note(&format!("{}/Календарь/", notes.display())));
        }
        // Иначе — только файлы заметок и только при включённом «искать в базе».
        Some(t) => {
            let vault = t.app.vault().canonicalize().map_err(|e| e.to_string())?;
            // Выбран только календарь — Claude Code работает внутри его папки.
            // Без --allowedTools: чтение вне этой папки требует подтверждения, а подтверждать некому — значит нельзя.
            let folder = if t.bases == ["calendar"] { crate::calendar::FOLDER } else { "notes" };
            let _ = std::fs::create_dir_all(vault.join(folder));
            command.current_dir(vault.join(folder));
            system.push_str(&harness::rules(Access::Notes));
            if t.can_write {
                system.push_str(&harness::calendar_note(if folder == "notes" { "Календарь/" } else { "" }));
                command.args(["--tools", "Read,Grep,Glob,Edit,Write"]);
                command.args(["--permission-mode", "acceptEdits"]);
            } else {
                command.args(["--tools", "Read,Grep,Glob"]);
            }
        }
        None => {
            command.current_dir(std::env::temp_dir());
            command.args(["--tools", ""]);
            system.push_str(&harness::rules(Access::Nothing));
        }
    }
    command.arg("--append-system-prompt").arg(system);
    let prompt = prompt_of(req, !resume.is_empty());
    let input_bytes = if pictures {
        let mut content: Vec<Value> = req.turns.iter().flat_map(|t| &t.images).map(|i| i.claude_block()).collect();
        content.push(json!({ "type": "text", "text": prompt }));
        format!("{}\n", json!({ "type": "user", "message": { "role": "user", "content": content } }))
    } else { prompt };
    follow(command, input_bytes, "Claude Code", req, sink, tools).await
}

/// В продолженном сеансе — только новая реплика, иначе весь разговор одним текстом.
pub fn prompt_of(req: &Request<'_>, resumed: bool) -> String {
    let last = req.turns.last().map(|t| t.text.clone()).unwrap_or_default();
    if resumed || req.turns.len() == 1 { return last; }
    let history: String = req.turns.iter().map(|t| format!("{}: {}\n\n", if t.role == "user" { "Пользователь" } else { "Ассистент" }, t.text)).collect();
    format!("Диалог, ответь на последнюю реплику:\n\n{history}")
}

/// Строка о настоящем действии harness: пользователь видит, что реально запускалось.
fn deed(block: &Value) -> Option<String> {
    let name = block["name"].as_str()?;
    let input = &block["input"];
    let what = ["command", "file_path", "path", "url", "query", "pattern"].iter().find_map(|k| input[*k].as_str())?;
    let short: String = what.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(90).collect();
    Some(format!("{name}: {short}"))
}

/// Запускает harness и читает его поток stream-json (Claude Code и Qwen Code пишут одинаково).
pub async fn follow(mut command: Command, input_bytes: String, name: &str, req: &Request<'_>, sink: Option<&Sink>, mut tools: Option<&mut Tools>) -> Result<String, String> {
    let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true)
        .spawn().map_err(|e| format!("{name} не запускается: {e}"))?;
    if let Some(mut input) = child.stdin.take() {
        input.write_all(input_bytes.as_bytes()).await.map_err(|e| e.to_string())?;
    }
    let mut errors = child.stderr.take().ok_or("нет потока ошибок")?;
    let error_text = tokio::spawn(async move { let mut s = String::new(); let _ = errors.read_to_string(&mut s).await; s });
    let mut lines = BufReader::new(child.stdout.take().ok_or("нет вывода")?).lines();
    let read = async {
        let (mut result, mut session, mut deeds) = (None, String::new(), Vec::new());
        while let Ok(Some(line)) = lines.next_line().await {
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            if let Some(id) = v["session_id"].as_str() { session = id.to_string(); }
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
                        deeds.extend(deed(block));
                        if let Some(s) = sink { s.restart(); s.status(&format!("{name}: {}", block["name"].as_str().unwrap_or(""))); }
                    }
                }
                Some("result") => {
                    let text = v["result"].as_str().unwrap_or("").to_string();
                    result = Some(if v["is_error"] == true { Err(text) } else { Ok(text) });
                }
                _ => {}
            }
        }
        (result, session, deeds)
    };
    let (result, session, deeds) = tokio::time::timeout(std::time::Duration::from_secs(req.cfg.llm_timeout_secs.max(60)), read).await
        .map_err(|_| format!("{name} не уложился в отведённое время"))?;
    // Дела показываем, только когда им было что делать вне разговора.
    if let (Some(t), Some(Ok(_))) = (tools.as_deref_mut(), &result) {
        t.session = session;
        if t.computer { t.actions.extend(deeds); }
    }
    match result {
        Some(r) => r.map_err(|e| format!("{name}: {e}")),
        None => Err(format!("{name} завершился без ответа. {}", error_text.await.unwrap_or_default().chars().take(400).collect::<String>())),
    }
}
