//! Календарь: каждое событие — обычная заметка notes/Календарь/ГГГГ-ММ/ГГГГ-ММ-ДД Название.md.
use crate::{util::{bad, conflict, not_found, write_atomic, ApiResult}, vault, App};
use axum::{extract::{Query, State}, routing::{get, post}, Json};
use chrono::{Datelike, Duration, Months, NaiveDate, NaiveTime};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{path::PathBuf, sync::Arc};

pub const FOLDER: &str = "notes/Календарь";
// KEYS — поля frontmatter календаря; прочие строки сохраняются как есть.
const KEYS: [&str; 9] = ["date", "time", "end", "allday", "color", "repeat", "interval", "until", "title"];
const REPEATS: [&str; 5] = ["daily", "weekly", "monthly", "yearly", "weekdays"];
const MAX_REPEATS: u32 = 800;

/// Показываемое событие (у серии — каждый повтор). date/last — первый и последний день повтора, start — начало всей серии.
#[derive(Serialize, Debug, Clone)]
pub struct Event {
    pub path: String, pub date: String, pub time: String, pub title: String, pub end: String, pub last: String,
    pub allday: bool, pub color: String, pub repeat: String, pub interval: u32, pub until: String, pub start: String,
}

#[derive(Deserialize)] pub struct New { pub date: String, #[serde(default)] pub time: String, pub title: String, #[serde(default)] pub text: String }

/// Все поля события. end: «ЧЧ:ММ», «ГГГГ-ММ-ДД» (весь день) или «ГГГГ-ММ-ДД ЧЧ:ММ».
#[derive(Deserialize, Serialize, Default, Clone, Debug)] #[serde(default)]
pub struct Full {
    pub date: String, pub time: String, pub title: String, pub end: String, pub allday: bool,
    pub color: String, pub repeat: String, pub interval: u32, pub until: String, pub text: Option<String>,
}

fn date_of(s: &str) -> Option<NaiveDate> { NaiveDate::parse_from_str(s, "%Y-%m-%d").ok().filter(|_| s.len() == 10) }
fn time_of(s: &str) -> Option<NaiveTime> { NaiveTime::parse_from_str(s, "%H:%M").ok().filter(|_| s.len() == 5) }

/// Делит файл на строки frontmatter и текст.
fn split(text: &str) -> (&str, &str) {
    let found = text.strip_prefix("---\n").and_then(|b| b.find("\n---").map(|i| (&b[..i], b[i + 4..].trim_start_matches('-'))));
    found.unwrap_or(("", text))
}

fn field<'a>(text: &'a str, name: &str) -> Option<&'a str> {
    split(text).0.lines().find_map(|l| l.strip_prefix(name)?.strip_prefix(':')).map(str::trim)
}

fn unquote(s: &str) -> String {
    match s.strip_prefix('"').and_then(|s| s.strip_suffix('"')) {
        Some(inner) => inner.replace("\\\"", "\"").replace("\\\\", "\\"),
        None => s.to_string(),
    }
}

/// Последний день события по полю end; None — поле не годится.
fn last_day(e: &Full) -> Option<NaiveDate> {
    let start = date_of(&e.date)?;
    if e.end.is_empty() { return Some(start); }
    let (day, time) = match (e.end.split_once(' '), date_of(&e.end)) {
        (Some((d, t)), _) => (date_of(d)?, Some(time_of(t)?)),
        (None, Some(d)) => (d, None),
        (None, None) => (start, Some(time_of(&e.end)?)),
    };
    if e.allday { return (day >= start).then_some(day); }
    ((day, time?) > (start, time_of(&e.time)?)).then_some(day)
}

/// Читает событие из заметки. Испорченные вручную поля не прячут событие, а отбрасываются.
fn parse(path: &str, text: &str) -> Option<Full> {
    let (name, get) = (crate::index::title_of(path), |k: &str| unquote(field(text, k).unwrap_or("")));
    let date = Some(get("date")).filter(|d| !d.is_empty()).or_else(|| name.get(..10).map(String::from))?;
    date_of(&date)?;
    let rest = name.strip_prefix(&date).unwrap_or(name).trim();
    let mut title = if rest.is_empty() { name.to_string() } else { rest.to_string() };
    // Полное название из frontmatter годится, пока файл не переименовали вручную.
    let long = get("title");
    if !long.is_empty() && title.starts_with(&vault::safe_name(&long)) { title = long; }
    let time = Some(get("time")).filter(|t| time_of(t).is_some()).unwrap_or_default();
    let mut e = Full { allday: time.is_empty() || get("allday") == "true", date, time, title,
        end: get("end"), color: get("color"), repeat: get("repeat"), interval: get("interval").parse().unwrap_or(1).max(1),
        until: get("until"), text: Some(split(text).1.trim().to_string()) };
    if e.allday { e.time.clear(); }
    if last_day(&e).is_none() { e.end.clear(); }
    if !REPEATS.contains(&e.repeat.as_str()) { e.repeat.clear(); }
    Some(e)
}

/// Приводит присланное из интерфейса к допустимому виду.
fn check(e: &mut Full) -> ApiResult<()> {
    e.title = e.title.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(200).collect();
    if e.title.is_empty() { e.title = "без названия".into(); }
    date_of(&e.date).ok_or_else(|| bad("дата нужна в виде ГГГГ-ММ-ДД"))?;
    if !e.time.is_empty() && time_of(&e.time).is_none() { return Err(bad("время нужно в виде ЧЧ:ММ")); }
    e.allday |= e.time.is_empty();
    if e.allday { e.time.clear(); }
    if last_day(e).is_none() { return Err(bad("конец события должен быть позже начала")); }
    let hex = e.color.strip_prefix('#').is_some_and(|c| c.len() == 6 && c.chars().all(|c| c.is_ascii_hexdigit()));
    if !e.color.is_empty() && !hex { return Err(bad("цвет нужен в виде #rrggbb")); }
    if !e.repeat.is_empty() && !REPEATS.contains(&e.repeat.as_str()) { return Err(bad("неизвестный повтор")); }
    if !e.until.is_empty() && date_of(&e.until).is_none() { return Err(bad("конец повтора нужен в виде ГГГГ-ММ-ДД")); }
    if e.repeat.is_empty() { e.until.clear(); e.interval = 1; }
    e.interval = e.interval.clamp(1, 1000);
    Ok(())
}

fn render(e: &Full, extra: &str, body: &str) -> String {
    let mut out = format!("---\ndate: {}\ntime: {}\n", e.date, e.time);
    let mut put = |k: &str, v: &str| if !v.is_empty() { out.push_str(&format!("{k}: {v}\n")) };
    put("end", &e.end);
    if e.allday && !e.time.is_empty() || e.allday && !e.end.is_empty() { put("allday", "true"); }
    if !e.color.is_empty() { put("color", &format!("\"{}\"", e.color)); }
    put("repeat", &e.repeat);
    if e.interval > 1 { put("interval", &e.interval.to_string()); }
    put("until", &e.until);
    if vault::safe_name(&e.title) != e.title { put("title", &format!("\"{}\"", e.title.replace('\\', "\\\\").replace('"', "\\\""))); }
    let ours = |l: &str| KEYS.iter().any(|k| l.strip_prefix(k).is_some_and(|r| r.starts_with(':')));
    for line in extra.lines().filter(|l| !l.is_empty() && !ours(l)) { out = out + line + "\n"; }
    format!("{out}---\n\n{}\n", body.trim())
}

/// Начала повторов серии, пересекающих период from..=to (span — длина события в днях).
fn repeats(e: &Full, from: NaiveDate, to: NaiveDate, span: i64) -> Vec<NaiveDate> {
    let Some(base) = date_of(&e.date) else { return Vec::new() };
    let low = from.checked_sub_signed(Duration::days(span)).unwrap_or(from);
    let high = date_of(&e.until).map_or(to, |u| u.min(to));
    let n = e.interval.max(1);
    let (days, months) = match e.repeat.as_str() {
        "daily" => (n as i64, 0), "weekly" => (7 * n as i64, 0), "weekdays" => (1, 0), "monthly" => (0, n), "yearly" => (0, 12 * n),
        _ => return if base >= low && base <= to { vec![base] } else { Vec::new() },
    };
    let gap = (low.year() - base.year()) * 12 + low.month() as i32 - base.month() as i32;
    let first = if days > 0 { ((low - base).num_days().max(0) / days) as u32 } else { (gap.max(0) as u32 / months).saturating_sub(1) };
    let mut out = Vec::new();
    for k in first..first.saturating_add(MAX_REPEATS) {
        let day = if days > 0 { base.checked_add_signed(Duration::days(days * k as i64)) }
            else { months.checked_mul(k).and_then(|m| base.checked_add_months(Months::new(m))) };
        let Some(day) = day.filter(|d| *d <= high) else { break };
        // 31-е число и 29 февраля есть не в каждом месяце — такие повторы пропускаются.
        let skip = (months > 0 && day.day() != base.day()) || (e.repeat == "weekdays" && day.weekday().number_from_monday() > 5);
        if !skip && day >= low { out.push(day); }
    }
    out
}

fn expand(path: &str, e: &Full, from: NaiveDate, to: NaiveDate) -> Vec<Event> {
    let (Some(base), Some(last)) = (date_of(&e.date), last_day(e)) else { return Vec::new() };
    let span = (last - base).num_days().clamp(0, 3660);
    repeats(e, from, to, span).into_iter().map(|day| {
        let last = (day + Duration::days(span)).to_string();
        let end = match e.end.split_once(' ') {
            Some((_, t)) => format!("{last} {t}"),
            None if date_of(&e.end).is_some() => last.clone(),
            None => e.end.clone(),
        };
        Event { path: path.into(), date: day.to_string(), time: e.time.clone(), title: e.title.clone(), end, last, allday: e.allday,
            color: e.color.clone(), repeat: e.repeat.clone(), interval: e.interval, until: e.until.clone(), start: e.date.clone() }
    }).collect()
}

fn all(app: &App) -> Vec<(String, Full)> {
    let root = app.vault();
    let prefix = format!("{FOLDER}/");
    vault::list(&root).into_iter().filter(|e| !e.dir && e.path.starts_with(&prefix) && e.path.ends_with(".md"))
        .filter_map(|e| { let full = parse(&e.path, &std::fs::read_to_string(root.join(&e.path)).ok()?)?; Some((e.path, full)) })
        .collect()
}

/// События с from по to включительно (ГГГГ-ММ-ДД).
pub fn list(app: &App, from: &str, to: &str) -> Vec<Event> {
    let (Some(from), Some(to)) = (date_of(from), date_of(to)) else { return Vec::new() };
    let mut out: Vec<Event> = all(app).iter().flat_map(|(path, e)| expand(path, e, from, to)).collect();
    out.sort_by(|a, b| (&a.date, &a.time, &a.title).cmp(&(&b.date, &b.time, &b.title)));
    out
}

fn place(app: &App, e: &Full) -> ApiResult<(String, PathBuf)> {
    let month = date_of(&e.date).ok_or_else(|| bad("неверная дата"))?.format("%Y-%m");
    vault::free_path(&app.vault(), &format!("{FOLDER}/{month}"), &format!("{} {}", e.date, vault::safe_name(&e.title)), ".md")
}

/// Новая заметка события; вызывающий держит write_lock.
fn add(app: &App, mut e: Full) -> ApiResult<String> {
    check(&mut e)?;
    let (rel, full) = place(app, &e)?;
    write_atomic(&full, render(&e, "", e.text.as_deref().unwrap_or("")).as_bytes())?;
    app.reindex.notify_one();
    Ok(rel)
}
pub async fn create(app: &App, n: New) -> ApiResult<String> {
    let _lock = app.write_lock.lock().await;
    add(app, Full { date: n.date, time: n.time, title: n.title, text: Some(n.text), ..Default::default() })
}

/// Файл события: только .md внутри папки календаря.
fn existing(app: &App, path: &str) -> ApiResult<(PathBuf, String)> {
    if !path.starts_with(&format!("{FOLDER}/")) || !path.ends_with(".md") { return Err(bad("это не событие календаря")); }
    let full = vault::resolve_writable(&app.vault(), path)?;
    let text = std::fs::read_to_string(&full).map_err(|_| not_found("событие не найдено"))?;
    Ok((full, text.replace("\r\n", "\n")))
}

#[derive(Deserialize)] struct One { path: String }

async fn read(State(app): State<Arc<App>>, Query(q): Query<One>) -> ApiResult<Json<Value>> {
    let (full, text) = existing(&app, &q.path)?;
    let e = parse(&q.path, &text).ok_or_else(|| bad("в заметке нет даты"))?;
    let mut out = serde_json::to_value(e)?;
    out["mtime"] = json!(vault::mtime_ms(&std::fs::metadata(full)?));
    Ok(Json(out))
}

#[derive(Deserialize)] struct Change { path: String, mtime: Option<i64>, #[serde(flatten)] event: Full }

/// Правка события; text не прислан — описание не меняется. При смене даты или названия файл переезжает.
async fn update(State(app): State<Arc<App>>, Json(c): Json<Change>) -> ApiResult<Json<Value>> {
    let _lock = app.write_lock.lock().await;
    let (full, text) = existing(&app, &c.path)?;
    if c.mtime.is_some() && c.mtime != Some(vault::mtime_ms(&std::fs::metadata(&full)?)) {
        return Err(conflict("заметка изменилась на диске — откройте событие заново"));
    }
    let old = parse(&c.path, &text).ok_or_else(|| bad("в заметке нет даты"))?;
    let mut e = c.event;
    check(&mut e)?;
    let body = e.text.clone().unwrap_or_else(|| split(&text).1.trim().to_string());
    let (rel, target) = if old.date == e.date && old.title == e.title { (c.path, full.clone()) } else { place(&app, &e)? };
    if target != full { std::fs::create_dir_all(target.parent().unwrap_or(&target))?; std::fs::rename(&full, &target)?; }
    write_atomic(&target, render(&e, split(&text).0, &body).as_bytes())?;
    app.reindex.notify_one();
    Ok(Json(json!({ "path": rel })))
}

#[derive(Deserialize)] struct Import { events: Vec<Full> }

/// Импорт разобранного .ics: уже существующие (дата, время, название, повтор) пропускаются.
async fn import(State(app): State<Arc<App>>, Json(i): Json<Import>) -> ApiResult<Json<Value>> {
    let _lock = app.write_lock.lock().await;
    let key = |e: &Full| format!("{}|{}|{}|{}", e.date, e.time, e.title, e.repeat);
    let mut seen: std::collections::HashSet<String> = all(&app).iter().map(|(_, e)| key(e)).collect();
    let (mut created, mut skipped) = (0, 0);
    for mut e in i.events {
        if check(&mut e).is_err() { skipped += 1; continue; }
        if !seen.insert(key(&e)) { skipped += 1; continue; }
        add(&app, e)?;
        created += 1;
    }
    Ok(Json(json!({ "created": created, "skipped": skipped })))
}

#[derive(Deserialize)] struct Range { from: String, to: String }

async fn range(State(app): State<Arc<App>>, Query(r): Query<Range>) -> ApiResult<Json<Vec<Event>>> {
    Ok(Json(tokio::task::spawn_blocking(move || list(&app, &r.from, &r.to)).await?))
}

async fn new(State(app): State<Arc<App>>, Json(e): Json<Full>) -> ApiResult<Json<Value>> {
    let _lock = app.write_lock.lock().await;
    Ok(Json(json!({ "path": add(&app, e)? })))
}

pub fn routes() -> axum::Router<Arc<App>> {
    axum::Router::new().route("/api/events", get(range).post(new)).route("/api/events/one", get(read).put(update))
        .route("/api/events/import", post(import))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn days(e: &Full, from: &str, to: &str) -> Vec<String> { // даты повторов в периоде
        expand("p", e, date_of(from).unwrap(), date_of(to).unwrap()).into_iter().map(|e| e.date).collect()
    }

    #[test]
    fn frontmatter_fields() {
        let t = "---\ndate: 2026-12-05\ntime: 10:30\n---\n\ndate: не отсюда";
        assert_eq!((field(t, "date"), field(t, "time"), field("date: 1", "date")), (Some("2026-12-05"), Some("10:30"), None));
    }

    #[test]
    fn round_trip_keeps_foreign_fields() {
        let mut e = Full { date: "2026-12-05".into(), time: "10:00".into(), end: "11:30".into(), title: "Врач: \"ЛОР\"".into(),
            color: "#039be5".into(), repeat: "weekly".into(), ..Default::default() };
        check(&mut e).unwrap();
        let text = render(&e, "tags: [a]\ndate: старое", "описание");
        assert!(text.contains("tags: [a]\n") && !text.contains("старое"));
        let back = parse("notes/Календарь/2026-12/2026-12-05 Врач ЛОР.md", &text).unwrap();
        assert_eq!((back.title, back.end, back.color, back.text.unwrap()), (e.title.clone(), e.end.clone(), e.color.clone(), "описание".into()));
        e.end = "09:00".into();
        assert!(check(&mut e).is_err());
    }

    #[test]
    fn series_expand() {
        let mut e = Full { date: "2026-01-31".into(), repeat: "monthly".into(), allday: true, ..Default::default() };
        assert_eq!(days(&e, "2026-01-01", "2026-05-31"), ["2026-01-31", "2026-03-31", "2026-05-31"]);
        e.repeat = "weekdays".into();
        assert_eq!(days(&e, "2026-02-01", "2026-02-03"), ["2026-02-02", "2026-02-03"]);
        e.repeat = "weekly".into(); e.interval = 2; e.until = "2026-03-01".into();
        assert_eq!(days(&e, "2026-02-01", "2026-12-31"), ["2026-02-14", "2026-02-28"]);
        e.repeat = "yearly".into(); e.date = "2024-02-29".into(); e.interval = 1; e.until.clear();
        assert_eq!(days(&e, "2025-01-01", "2028-12-31"), ["2028-02-29"]);
        e.repeat.clear(); e.end = "2024-03-02".into();
        assert_eq!(days(&e, "2024-03-01", "2024-03-05"), ["2024-02-29"]);
    }
}
