//! Журнал ноды: строки с временем и разделом идут в stderr (ноутбук — терминал, Docker — docker logs,
//! телефон — файл, который видно по USB) и в память. Последние строки можно прочесть с любой ноды роя.
use axum::{extract::{Query, State}, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::{HashMap, VecDeque}, sync::{Arc, Mutex}};

struct Journal { lines: VecDeque<String>, last: HashMap<String, String> }

static JOURNAL: Mutex<Option<Journal>> = Mutex::new(None);

fn keep() -> usize { crate::config::load().mesh.log_lines.clamp(100, 20_000) }

/// Записывает строку в журнал.
pub fn write(area: &str, msg: &str) {
    let line = format!("{} [{area}] {msg}", chrono::Local::now().format("%Y-%m-%d %H:%M:%S"));
    eprintln!("{line}");
    let mut j = JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
    let j = j.get_or_insert_with(|| Journal { lines: VecDeque::new(), last: HashMap::new() });
    j.lines.push_back(line);
    let max = keep();
    while j.lines.len() > max { j.lines.pop_front(); }
}

/// Пишет, только если по этому ключу сообщение изменилось: повторяющиеся замеры не засоряют журнал.
pub fn changed(area: &str, key: &str, msg: &str) {
    {
        let mut j = JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
        let j = j.get_or_insert_with(|| Journal { lines: VecDeque::new(), last: HashMap::new() });
        let k = format!("{area}/{key}");
        if j.last.get(&k).is_some_and(|m| m == msg) { return; }
        j.last.insert(k, msg.to_string());
    }
    write(area, msg);
}

#[macro_export]
macro_rules! log {
    ($area:expr, $($arg:tt)*) => { $crate::log::write($area, &format!($($arg)*)) };
}

#[derive(Deserialize)]
pub struct Tail { #[serde(default)] lines: usize, #[serde(default)] grep: String }

pub fn last(lines: usize) -> Vec<String> { tail(&Tail { lines, grep: String::new() }) }

/// Последние строки журнала (lines — сколько, grep — только содержащие текст).
pub fn tail(t: &Tail) -> Vec<String> {
    let j = JOURNAL.lock().unwrap_or_else(|e| e.into_inner());
    let Some(j) = j.as_ref() else { return Vec::new() };
    let n = if t.lines == 0 { 300 } else { t.lines.min(20_000) };
    let found: Vec<&String> = j.lines.iter().filter(|l| t.grep.is_empty() || l.contains(&t.grep)).collect();
    found[found.len().saturating_sub(n)..].iter().map(|s| s.to_string()).collect()
}

/// /api/logs на этой ноде и /api/mesh/log на порту роя (с ключом роя): журнал для разбора ошибок.
pub async fn get(State(app): State<Arc<crate::App>>, Query(t): Query<Tail>) -> Json<Value> {
    let name = crate::swarm::load(&app).map(|s| format!("{} ({})", s.name, s.node)).unwrap_or_default();
    Json(json!({ "node": name, "network": crate::auto_sync::network(&app), "lines": tail(&t) }))
}

#[cfg(test)]
mod tests {
    #[test]
    fn changed_logs_once() {
        super::changed("t", "k", "a");
        super::changed("t", "k", "a");
        super::changed("t", "k", "b");
        let got = super::tail(&super::Tail { lines: 100, grep: "[t]".into() });
        assert_eq!(got.len(), 2);
    }
}
