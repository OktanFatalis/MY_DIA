//! Qwen Code с локальной моделью: тот же поток stream-json, что у Claude Code. Настройки, MCP и расширения
//! пользователя отключены, оболочка и сеть запрещены всегда: в чате некому подтверждать команды (для этого — терминал).
use super::{claude_code::{follow, prompt_of}, Request, Sink};
use crate::{harness::{self, Access}, tools::Tools};
use std::process::Stdio;
use tokio::process::Command;

/// Всё, что в обычном чате не нужно: команды, сеть, подагенты, расписания, память и обходной вызов инструментов.
const NEVER: &str = "run_shell_command,web_fetch,web_search,agent,list_agents,send_message,task_stop,skill,tool_search,tool_call,read_mcp_resource,\
cron_create,cron_list,cron_delete,loop_wakeup,enter_worktree,exit_worktree,manage_memory,search_memory,record_artifact,report_findings,get_goal,update_goal";

pub async fn run(req: Request<'_>, mut tools: Option<&mut Tools>, sink: Option<&Sink>) -> Result<String, String> {
    if req.turns.iter().any(|t| !t.images.is_empty()) { return Err("Qwen Code не принимает изображения — выберите другую модель".into()); }
    let resume = tools.as_deref().map(|t| t.session.clone()).unwrap_or_default();
    let first = match attempt(&req, tools.as_deref_mut(), sink, &resume).await {
        Err(_) if !resume.is_empty() => attempt(&req, tools.as_deref_mut(), sink, "").await,
        other => other,
    }?;
    if !first.trim().is_empty() { return Ok(first); }
    // Небольшие модели иногда прочитают файл и молчат — просим ответить в том же сеансе.
    let session = tools.as_deref().map(|t| t.session.clone()).unwrap_or_default();
    let nudge = [super::Turn::text("user", "Теперь ответь на мой вопрос по тому, что получил от инструментов.".into())];
    let again = Request { cfg: req.cfg, provider: req.provider, key: req.key, system: req.system, turns: &nudge, think: req.think };
    let reply = attempt(&again, tools, sink, &session).await?;
    if reply.trim().is_empty() { Err("Qwen Code ничего не ответил — переформулируйте или выберите модель побольше".into()) } else { Ok(reply) }
}

async fn attempt(req: &Request<'_>, tools: Option<&mut Tools>, sink: Option<&Sink>, resume: &str) -> Result<String, String> {
    let mut command = Command::new(harness::load().qwen_bin);
    command.args(["--safe-mode", "--chat-recording", "true", "-o", "stream-json", "--include-partial-messages"]);
    command.args(harness::qwen_model_args(req.cfg, req.provider)?);
    if !resume.is_empty() { command.args(["--resume", resume]); }
    let mut system = req.system.to_string();
    let mut excluded = NEVER.to_string();
    let mut mode = "default";
    match tools.as_deref().filter(|t| t.can_read || t.computer) {
        Some(t) => {
            let vault = t.app.vault().canonicalize().map_err(|e| e.to_string())?;
            let notes = vault.join("notes");
            let folder = if t.bases == ["calendar"] { crate::calendar::FOLDER } else { "notes" };
            let _ = std::fs::create_dir_all(vault.join(folder));
            match harness::work_dir().filter(|_| t.computer) {
                Some(work) => {
                    command.current_dir(&work).arg("--add-dir").arg(&notes);
                    mode = "auto-edit";
                    system.push_str(&harness::rules(Access::Computer { work: &work, notes: &notes, shell: false }));
                    system.push_str(&harness::calendar_note(&format!("{}/Календарь/", notes.display())));
                }
                None => {
                    command.current_dir(vault.join(folder));
                    system.push_str(&harness::rules(Access::Notes));
                    if t.can_write {
                        mode = "auto-edit";
                        system.push_str(&harness::calendar_note(if folder == "notes" { "Календарь/" } else { "" }));
                    }
                }
            }
        }
        None => {
            command.current_dir(std::env::temp_dir());
            excluded.push_str(",read_file,list_directory,grep_search,glob,edit,write_file,zoom_image");
            system.push_str(&harness::rules(Access::Nothing));
        }
    }
    command.args(["--approval-mode", mode, "--exclude-tools", &excluded, "--append-system-prompt", &system]);
    command.stdin(Stdio::piped());
    follow(command, prompt_of(req, !resume.is_empty()), "Qwen Code", req, sink, tools).await
}
