//! Что добавить к вопросу: фрагменты своих баз и баз другой ноды.
use crate::{calendar, config::Config, index, llm, peer, search::{self, Hit}, util::ApiResult, App};
use std::sync::Arc;

pub struct Scope<'a> {
    /// Свои базы; пустой список — все. `local = false` — свои не трогаем вовсе.
    pub local: bool,
    pub bases: &'a [String],
    pub peer: &'a [String],
}

pub struct Found { pub text: String, pub sources: Vec<String>, pub problem: Option<String> }

/// Результаты двух нод перемежаются, чтобы в запрос попали обе.
fn interleave(a: Vec<Hit>, b: Vec<Hit>, limit: usize) -> Vec<Hit> {
    let (mut a, mut b) = (a.into_iter(), b.into_iter());
    let mut out = Vec::new();
    while out.len() < limit {
        let pair = [a.next(), b.next()];
        if pair.iter().all(Option::is_none) { break; }
        out.extend(pair.into_iter().flatten());
    }
    out.truncate(limit);
    out
}

/// События по датам: сначала сегодня и дальше, потом прошедшие (свежие раньше), сколько поместится.
fn agenda(app: &App, cfg: &Config, limit: usize) -> String {
    let today = chrono::Local::now().date_naive();
    let day = |shift: i64| (today + chrono::Duration::days(shift)).format("%Y-%m-%d").to_string();
    let now = day(0);
    let mut events = calendar::list(app, &day(-cfg.calendar_past_days), &day(cfg.calendar_ahead_days));
    events.sort_by(|a, b| (&a.date, &a.time).cmp(&(&b.date, &b.time)));
    let (past, ahead): (Vec<_>, Vec<_>) = events.into_iter().partition(|e| e.last < now);
    let mut lines = String::new();
    for e in ahead.iter().chain(past.iter().rev()) {
        let line = crate::calendar_tools::line(e) + "\n";
        if lines.len() + line.len() > limit { break; }
        lines.push_str(&line);
    }
    if lines.is_empty() { lines = "событий нет\n".into(); }
    format!("<calendar today=\"{now}\" from=\"{}\" to=\"{}\">\n{lines}</calendar>\n", day(-cfg.calendar_past_days), day(cfg.calendar_ahead_days))
}

fn about_calendar(q: &str) -> bool {
    const WORDS: [&str; 17] = ["календар", "расписан", "событи", "сегодня", "завтра", "недел", "планы", "заплан", "занят", "урок", "встреч", "перенес", "отмени", "понедельник", "пятниц", "выходн", "schedule"];
    let lower = q.to_lowercase();
    WORDS.iter().any(|w| lower.contains(w))
}

pub async fn find(app: &Arc<App>, cfg: &Config, q: &str, scope: Scope<'_>, chat: Option<&str>, sink: &llm::Sink) -> ApiResult<Found> {
    let mut own = Vec::new();
    if scope.local {
        sink.status("Ищу в базе…");
        index::rescan(app).await?;
        own = search::search(app, q, scope.bases, cfg.context_chunks * 2).await?;
        own.retain(|h| Some(h.path.as_str()) != chat);
    }
    let (mut theirs, mut problem) = (Vec::new(), None);
    if !scope.peer.is_empty() {
        sink.status("Ищу на другой ноде…");
        match peer::search(app, q, scope.peer, cfg.context_chunks * 2).await {
            Ok(hits) => theirs = hits.into_iter().map(|h| Hit { path: format!("peer:{}", h.path), ..h }).collect(),
            Err(e) => { sink.status(&e); problem = Some(e); }
        }
    }
    let mut sources = Vec::new();
    // Поиск по словам не ответит на «что у меня завтра», поэтому на вопросы о календаре даём и сами события.
    let only = scope.bases == ["calendar"];
    let included = scope.bases.is_empty() || scope.bases.iter().any(|b| b == "calendar");
    let mut text = if scope.local && (only || included && about_calendar(q)) { agenda(app, cfg, if only { cfg.file_chars } else { cfg.file_chars / 8 }) } else { String::new() };
    for h in interleave(own, theirs, cfg.context_chunks) {
        text.push_str(&format!("<note path=\"{}\">\n{}\n</note>\n", h.path, h.text));
        if !sources.contains(&h.path) { sources.push(h.path); }
    }
    Ok(Found { text, sources, problem })
}
