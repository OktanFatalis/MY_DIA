//! Календарь для ИИ: прочитать, добавить, изменить и удалить событие — с окончанием, длительностью и повтором.
use crate::{calendar::{self, Event, Full}, tools::Spec, App};
use chrono::{Duration, NaiveDate, NaiveDateTime, NaiveTime};
use serde_json::{json, Value};

pub const WRITING: [&str; 4] = ["create_event", "update_event", "delete_event", "move_day"];

const FIELDS: [(&str, &str); 10] = [
    ("title", "Название события"), ("date", "Дата начала ГГГГ-ММ-ДД"), ("time", "Время начала ЧЧ:ММ; пусто — событие на весь день"),
    ("end", "Время окончания ЧЧ:ММ. Занятие с 10:00 на 4 часа — 14:00"), ("duration_minutes", "Или длительность в минутах: 4 часа — 240"),
    ("end_date", "Дата окончания, только если событие кончается в другой день"),
    ("repeat", "Повтор: daily, weekly, monthly, yearly, weekdays; none — убрать повтор"), ("interval", "Каждые сколько дней/недель/месяцев"),
    ("until", "Последний день повтора ГГГГ-ММ-ДД"), ("text", "Подробности"),
];

fn schema(fields: &[(&str, &str)], required: &[&str]) -> Value {
    let map: serde_json::Map<String, Value> = fields.iter().map(|(n, d)| (n.to_string(), json!({ "type": "string", "description": d }))).collect();
    json!({ "type": "object", "properties": map, "required": required })
}

pub fn writing_specs() -> Vec<Spec> {
    let path = ("path", "Путь события из list_events");
    let mut changed = vec![path];
    changed.extend(FIELDS);
    vec![
        Spec { name: "create_event", description: "Добавить новое событие в календарь. Если известны окончание или длительность — обязательно передай end или duration_minutes.",
            schema: schema(&FIELDS, &["title", "date"]) },
        Spec { name: "update_event", description: "Изменить или перенести существующее событие. Передавай только то, что меняется. У повторяющегося меняется вся серия.",
            schema: schema(&changed, &["path"]) },
        Spec { name: "delete_event", description: "Удалить событие (у повторяющегося — всю серию).", schema: schema(&[path], &["path"]) },
        Spec { name: "move_day", description: "Перенести ВСЁ с одного дня на другой: все события («заметки в календаре») и дневник этого дня. Время и длительность сохраняются.",
            schema: schema(&[("from", "С какой даты ГГГГ-ММ-ДД"), ("to", "На какую дату ГГГГ-ММ-ДД")], &["from", "to"]) },
    ]
}

pub fn list_spec() -> Spec {
    Spec { name: "list_events", description: "События календаря за период: время начала и конца, повтор и путь.",
        schema: schema(&[("from", "Начало ГГГГ-ММ-ДД"), ("to", "Конец ГГГГ-ММ-ДД")], &["from", "to"]) }
}

/// Что сказать модели, когда пользователь просит что-то записать.
pub fn hint() -> String {
    let today = chrono::Local::now().date_naive();
    let days: Vec<String> = (0..8).map(|i| (today + Duration::days(i)).format("%a %Y-%m-%d").to_string()).collect();
    format!("\nКалендарь: create_event добавляет, update_event меняет и переносит, delete_event удаляет. Путь события возьми из list_events. \
        «Заметки» на дне календаря — это события; всё с одного дня на другой переносит move_day. \
        Не создавай копию вместо изменения. Всегда указывай end или duration_minutes, если названы окончание или длительность. Ближайшие дни: {}.", days.join(", "))
}

pub fn line(e: &Event) -> String {
    let weekday = NaiveDate::parse_from_str(&e.date, "%Y-%m-%d").map(|d| d.format("%a").to_string()).unwrap_or_default();
    let when = if e.allday { "весь день".to_string() } else if e.end.is_empty() { e.time.clone() } else { format!("{}–{}", e.time, e.end) };
    let till = if e.allday && e.last != e.date { format!(" по {}", e.last) } else { String::new() };
    let repeat = if e.repeat.is_empty() { String::new() } else { format!(" (повтор: {})", e.repeat) };
    format!("{} {weekday} {when}{till} · {}{repeat} [{}]", e.date, e.title, e.path)
}

/// Значение параметра строкой; маленькие модели присылают и числа, а лишнее оставляют пустым.
fn text_of(input: &Value, key: &str) -> Option<String> {
    let s = match &input[key] { Value::String(s) => s.trim().to_string(), Value::Number(n) => n.to_string(), Value::Bool(b) => b.to_string(), _ => return None };
    (!s.is_empty()).then_some(s)
}

/// «9:00», «9.00», «14:00:00», «14» → «ЧЧ:ММ».
fn clock(s: &str) -> Result<String, String> {
    let mut parts = s.trim().split([':', '.']);
    let hour: Option<u32> = parts.next().and_then(|h| h.parse().ok());
    let minute: Option<u32> = parts.next().map_or(Some(0), |m| m.parse().ok());
    hour.zip(minute).and_then(|(h, m)| NaiveTime::from_hms_opt(h, m, 0)).map(|t| t.format("%H:%M").to_string()).ok_or_else(|| format!("время «{s}» нужно в виде ЧЧ:ММ"))
}

/// «240», 240 или «4 часа» → минуты.
fn minutes_of(s: &str) -> Result<i64, String> {
    let number: String = s.chars().take_while(|c| c.is_ascii_digit() || *c == '.' || *c == ',').collect();
    let value: f64 = number.replace(',', ".").parse().map_err(|_| format!("длительность «{s}» нужна числом минут"))?;
    let rest = s[number.len()..].trim().to_lowercase();
    let minutes = if rest.starts_with('ч') || rest.starts_with('h') { value * 60.0 } else { value };
    if (1.0..=525_600.0).contains(&minutes) { Ok(minutes.round() as i64) } else { Err("длительность вне разумных пределов".into()) }
}

fn moment(date: &str, time: &str) -> Option<NaiveDateTime> {
    NaiveDateTime::parse_from_str(&format!("{date} {time}"), "%Y-%m-%d %H:%M").ok()
}

/// Длина события в минутах (для всего дня — между датами), чтобы перенос её сохранял.
fn length(e: &Full) -> Option<i64> {
    if e.end.is_empty() { return None; }
    let time = if e.allday { "00:00" } else { &e.time };
    let finish = match (e.end.split_once(' '), NaiveDate::parse_from_str(&e.end, "%Y-%m-%d")) {
        (Some((d, t)), _) => moment(d, t),
        (None, Ok(_)) => moment(&e.end, "00:00"),
        (None, Err(_)) => moment(&e.date, &e.end),
    }?;
    Some((finish - moment(&e.date, time)?).num_minutes())
}

/// Накладывает присланное на событие; не присланное остаётся как было.
fn apply(mut e: Full, input: &Value) -> Result<Full, String> {
    let old = length(&e);
    let was_allday = e.allday;
    if let Some(v) = text_of(input, "title") { e.title = v; }
    if let Some(v) = text_of(input, "date") { e.date = v; }
    if let Some(v) = text_of(input, "time") { e.time = clock(&v)?; e.allday = false; }
    if text_of(input, "allday").is_some_and(|v| v == "true") { e.allday = true; e.time.clear(); }
    if e.time.is_empty() { e.allday = true; }
    if let Some(v) = text_of(input, "text") { e.text = Some(v); }
    if let Some(v) = text_of(input, "repeat") { e.repeat = if ["none", "нет"].contains(&v.as_str()) { String::new() } else { v }; }
    if let Some(v) = text_of(input, "interval").and_then(|v| v.parse().ok()) { e.interval = v; }
    if let Some(v) = text_of(input, "until") { e.until = v; }
    let day = |d: &str| NaiveDate::parse_from_str(d, "%Y-%m-%d").map_err(|_| format!("дата «{d}» нужна в виде ГГГГ-ММ-ДД"));
    let start_day = day(&e.date)?;
    let end_date = text_of(input, "end_date").map(|d| day(&d)).transpose()?;
    let (minutes, end) = (text_of(input, "duration_minutes"), text_of(input, "end"));
    if e.allday {
        let keep = old.filter(|_| was_allday).map(|m| start_day + Duration::minutes(m));
        e.end = end_date.or(keep).filter(|d| *d > start_day).map(|d| d.to_string()).unwrap_or_default();
        return Ok(e);
    }
    let start = moment(&e.date, &e.time).ok_or("не понятно, когда начало")?;
    let finish = if let Some(end) = end {
        // Модель может прислать и «ГГГГ-ММ-ДД ЧЧ:ММ».
        let (d, t) = match end.split_once([' ', 'T']) { Some((d, t)) => (Some(day(d)?), clock(t)?), None => (end_date, clock(&end)?) };
        let mut finish = d.unwrap_or(start_day).and_time(NaiveTime::parse_from_str(&t, "%H:%M").map_err(|x| x.to_string())?);
        if finish <= start && d.is_none() { finish += Duration::days(1); }
        Some(finish)
    } else if let Some(m) = minutes {
        Some(start + Duration::minutes(minutes_of(&m)?))
    } else if let Some(d) = end_date {
        Some(d.and_time(start.time()))
    } else {
        old.filter(|_| !was_allday).map(|m| start + Duration::minutes(m))
    };
    e.end = match finish {
        None => String::new(),
        Some(f) if f <= start => return Err("конец события должен быть позже начала".into()),
        Some(f) if f.date() == start_day => f.format("%H:%M").to_string(),
        Some(f) => f.format("%Y-%m-%d %H:%M").to_string(),
    };
    Ok(e)
}

fn said(e: &Full, path: &str) -> String {
    let when = if e.allday { "весь день".to_string() } else if e.end.is_empty() { e.time.clone() } else { format!("{}–{}", e.time, e.end) };
    format!("{} · {} {when} [{path}]", e.title, e.date)
}

/// Выполняет инструмент календаря; возвращает (ответ модели, строка о сделанном для пользователя).
pub async fn call(app: &App, name: &str, input: &Value) -> Result<(String, Option<String>), String> {
    let err = |e: crate::util::ApiError| e.1;
    let need = |k: &str| text_of(input, k).ok_or_else(|| format!("нет параметра {k}"));
    let done = |what: &str, e: &Full, path: &str| { let s = format!("{what}: {}", said(e, path)); Ok((s.clone(), Some(s))) };
    match name {
        "list_events" => {
            let events = calendar::list(app, &need("from")?, &need("to")?);
            let out = if events.is_empty() { "Событий нет".into() } else { events.iter().map(line).collect::<Vec<_>>().join("\n") };
            Ok((out, None))
        }
        "create_event" => {
            need("title")?;
            need("date")?;
            let e = apply(Full::default(), input)?;
            let path = calendar::create(app, e.clone()).await.map_err(err)?;
            done("Событие добавлено", &e, &path)
        }
        "update_event" => {
            let path = need("path")?;
            let e = apply(calendar::load(app, &path).map_err(err)?, input)?;
            let path = calendar::change(app, path, None, e.clone()).await.map_err(err)?;
            done("Событие изменено", &e, &path)
        }
        "move_day" => move_day(app, &need("from")?, &need("to")?).await,
        "delete_event" => {
            let path = need("path")?;
            let e = calendar::load(app, &path).map_err(err)?;
            calendar::remove(app, &path).await.map_err(err)?;
            done("Событие удалено (в корзину)", &e, &path)
        }
        _ => Err(format!("нет инструмента {name}")),
    }
}

/// Переносит события, начинающиеся в этот день, и дневник дня. Повторяющиеся серии не трогает: их один день не отделить.
async fn move_day(app: &App, from: &str, to: &str) -> Result<(String, Option<String>), String> {
    for d in [from, to] { NaiveDate::parse_from_str(d, "%Y-%m-%d").map_err(|_| format!("дата «{d}» нужна в виде ГГГГ-ММ-ДД"))?; }
    if from == to { return Err("даты совпадают".into()); }
    let (mut moved, mut kept) = (Vec::new(), Vec::new());
    for event in calendar::list(app, from, from).into_iter().filter(|e| e.date == from) {
        if !event.repeat.is_empty() { kept.push(event.title); continue; }
        let e = apply(calendar::load(app, &event.path).map_err(|e| e.1)?, &json!({ "date": to }))?;
        calendar::change(app, event.path, None, e).await.map_err(|e| e.1)?;
        moved.push(event.title);
    }
    if move_journal(app, from, to).await.map_err(|e| e.to_string())? { moved.push("дневник дня".into()); }
    let skipped = if kept.is_empty() { String::new() } else { format!(". Повторяющиеся не тронуты (меняется только вся серия через update_event): {}", kept.join(", ")) };
    if moved.is_empty() { return Ok((format!("На {from} нечего переносить{skipped}"), None)); }
    let done = format!("Перенесено с {from} на {to} ({}): {}{skipped}", moved.len(), moved.join(", "));
    Ok((done.clone(), Some(done)))
}

/// Дневник дня переезжает вместе с событиями; если в новом дне он уже есть, текст дописывается к нему.
async fn move_journal(app: &App, from: &str, to: &str) -> std::io::Result<bool> {
    let _lock = app.write_lock.lock().await;
    let path = |day: &str| app.vault().join(format!("notes/Дневник/{day}.md"));
    let (old, new) = (path(from), path(to));
    if !old.is_file() { return Ok(false); }
    if new.exists() {
        let text = format!("{}\n\n{}", std::fs::read_to_string(&new)?.trim_end(), std::fs::read_to_string(&old)?);
        crate::util::write_atomic(&new, text.as_bytes())?;
        crate::vault::to_trash(&app.data, &old)?;
    } else {
        std::fs::rename(&old, &new)?;
    }
    app.reindex.notify_one();
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_events_and_moves() {
        let e = apply(Full::default(), &json!({ "title": "Корейский", "date": "2026-12-11", "time": "10:00", "duration_minutes": "240" })).unwrap();
        assert_eq!((e.time.as_str(), e.end.as_str()), ("10:00", "14:00"));
        // Перенос без указания конца сохраняет длительность.
        let moved = apply(e.clone(), &json!({ "time": "15", "date": "2026-12-12", "title": "" })).unwrap();
        assert_eq!((moved.date.as_str(), moved.time.as_str(), moved.end.as_str(), moved.title.as_str()), ("2026-12-12", "15:00", "19:00", "Корейский"));
        assert_eq!(apply(e.clone(), &json!({ "end": "12.30" })).unwrap().end, "12:30");
        assert_eq!(apply(e.clone(), &json!({ "duration_minutes": "4 часа", "time": "22:00" })).unwrap().end, "2026-12-12 02:00");
        assert_eq!(apply(e, &json!({ "end": "01:00" })).unwrap().end, "2026-12-12 01:00");
        let days = apply(Full::default(), &json!({ "title": "Отпуск", "date": "2026-12-20", "end_date": "2026-12-25" })).unwrap();
        assert!(days.allday && days.end == "2026-12-25");
        assert_eq!(apply(days, &json!({ "date": "2026-12-21" })).unwrap().end, "2026-12-26");
    }
}
