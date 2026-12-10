//! Голосовая (или текстовая) команда прямо из календаря: модель меняет расписание, чат не создаётся.
use crate::{calendar_tools, config, llm, models, tools::Tools, util::{bad, ApiError, ApiResult}, App};
use axum::{extract::State, http::StatusCode, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

#[derive(Deserialize)]
pub struct Ask {
    message: String,
    provider: String,
    #[serde(default)]
    model: String,
    #[serde(default)]
    effort: String,
    /// День, который открыт в календаре, и начало выделенного на нём времени.
    date: String,
    #[serde(default)]
    time: String,
}

pub async fn ask(State(app): State<Arc<App>>, Json(a): Json<Ask>) -> ApiResult<Json<Value>> {
    let message = a.message.trim().to_string();
    if message.is_empty() || message.len() > 4000 { return Err(bad("команда пустая или слишком длинная")); }
    chrono::NaiveDate::parse_from_str(&a.date, "%Y-%m-%d").map_err(|_| bad("дата нужна в виде ГГГГ-ММ-ДД"))?;
    let cfg = config::effective(&app.data);
    let (mut provider, key) = models::resolve(&app, &cfg, &a.provider)?;
    provider.apply(&a.model, &a.effort);
    let mut tools = Tools { app: app.clone(), can_read: crate::harness::is(&provider.kind), bases: vec!["calendar".into()], actions: Vec::new(),
        can_write: true, calendar_only: true, computer: false, session: String::new(), password: String::new() };
    let selected = if a.time.is_empty() { String::new() } else {
        format!(". На нём выделено время с {0}: если в команде другое время не названо («тут», «сюда» или без времени), передай time=\"{0}\"", a.time)
    };
    let system = format!("Ты управляешь календарём пользователя по его команде (часто надиктованной — поправляй ошибки распознавания). \
        Сразу выполни просьбу инструментами и ответь одной-двумя фразами, что сделано. Если дата не названа, это открытый день.\n\
        Сейчас {}. Открыт день {}{selected}.{}", crate::util::now_human(), a.date, calendar_tools::hint());
    let upstream = |e: String| ApiError(StatusCode::BAD_GATEWAY, e);
    models::ensure(&app, &cfg, &provider, None).await.map_err(upstream)?;
    let turns = [llm::Turn::text("user", message)];
    let request = llm::Request { cfg: &cfg, provider: &provider, key: key.as_deref(), system: &system, turns: &turns, think: false };
    let reply = match llm::run(&app.http, request, Some(&mut tools), None).await {
        Ok(r) => r.lines().filter(|l| !l.starts_with("> ✓ ")).collect::<Vec<_>>().join("\n").trim().to_string(),
        // Что-то уже изменено — об этом надо сказать, а не только об ошибке.
        Err(e) if !tools.actions.is_empty() => format!("Ошибка после действий: {e}"),
        Err(e) => return Err(upstream(e)),
    };
    Ok(Json(json!({ "reply": reply, "actions": tools.actions })))
}
