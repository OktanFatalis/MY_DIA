//! Гибридный поиск: слова (FTS5) + смысл (векторы), объединение рангов RRF.
use crate::{config, embed, index::title_of, util::{bad, ApiResult}, vault::is_scope, App};
use axum::{extract::{Query, State}, Json};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::{collections::{BTreeMap, HashMap}, sync::Arc};

#[derive(Serialize, Deserialize, Clone)]
pub struct Hit { pub path: String, pub base: String, pub title: String, pub text: String }

/// Запрос FTS: слова через OR, у длинных отрезаем окончание — простая замена морфологии.
pub fn fts_query(q: &str) -> String {
    q.split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.chars().count() > 1)
        .take(24)
        .map(|w| {
            let n = w.chars().count();
            let keep = if n >= 7 { n - 3 } else if n >= 5 { n - 1 } else { n };
            format!("\"{}\"*", w.chars().take(keep).collect::<String>())
        })
        .collect::<Vec<_>>()
        .join(" OR ")
}

fn by_words(db: &Connection, q: &str, bases: &[String], limit: usize) -> rusqlite::Result<Vec<i64>> {
    let q = fts_query(q);
    if q.is_empty() { return Ok(Vec::new()); }
    let mut st = db.prepare(
        "SELECT c.id, c.base FROM fts JOIN chunks c ON c.id = fts.rowid WHERE fts MATCH ?1 ORDER BY bm25(fts, 4.0, 1.0)",
    )?;
    let rows = st.query_map([q], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
    Ok(rows.filter_map(Result::ok).filter(|r| in_scope(bases, &r.1)).map(|r| r.0).take(limit).collect())
}

fn cosine(a: &[f32], b: &[u8]) -> f32 {
    let (mut dot, mut na, mut nb) = (0.0, 0.0, 0.0);
    for (x, y) in a.iter().zip(b.chunks_exact(4)) {
        let y = f32::from_le_bytes([y[0], y[1], y[2], y[3]]);
        dot += x * y; na += x * x; nb += y * y;
    }
    if na == 0.0 || nb == 0.0 { 0.0 } else { dot / (na.sqrt() * nb.sqrt()) }
}

/// Векторы одной модели по базам, которым назначена именно она (или по явно перечисленным в bases).
fn by_meaning(db: &Connection, query: &[f32], model: &str, bases: &[String], limit: usize) -> rusqlite::Result<Vec<i64>> {
    let mut st = db.prepare("SELECT c.id, c.base, v.vec FROM cache v JOIN chunks c ON c.hash = v.hash WHERE v.model=?1")?;
    let rows = st.query_map(params![model], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, Vec<u8>>(2)?)))?;
    let mut scored: Vec<(f32, i64)> = rows.filter_map(Result::ok)
        .filter(|r| bases.contains(&r.1) && r.2.len() == query.len() * 4)
        .map(|r| (cosine(query, &r.2), r.0))
        .collect();
    scored.sort_by(|a, b| b.0.total_cmp(&a.0));
    Ok(scored.into_iter().take(limit).map(|s| s.1).collect())
}

/// Базы, в которых ищем, сгруппированные по модели, считающей их векторы.
fn groups(db: &Connection, own: &str, bases: &[String]) -> rusqlite::Result<BTreeMap<String, Vec<String>>> {
    let mut st = db.prepare("SELECT DISTINCT c.base, COALESCE(e.model, ?1) FROM chunks c LEFT JOIN engines e ON e.base = c.base")?;
    let rows = st.query_map([own], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    let mut out: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (base, model) in rows.filter_map(Result::ok) {
        if in_scope(bases, &base) && !model.is_empty() { out.entry(model).or_default().push(base); }
    }
    Ok(out)
}

/// Вектор запроса для каждой нужной модели. Если другая нода недоступна, берём прежние свои векторы.
async fn queries(app: &Arc<App>, q: &str, bases: &[String]) -> ApiResult<Vec<(String, Vec<f32>, Vec<String>)>> {
    let own = config::load().embeddings.model;
    if q.trim().is_empty() { return Ok(Vec::new()); }
    let mut todo = groups(&app.db(), &own, bases)?;
    let mut out = Vec::new();
    let remote: Vec<String> = todo.keys().filter(|m| m.starts_with(embed::PEER)).cloned().collect();
    for model in remote {
        let list = todo.remove(&model).unwrap_or_default();
        match embed::vectors(app, &model, &[q], true).await {
            Ok(mut v) => if let Some(v) = v.pop() { out.push((model, v, list)); },
            Err(e) => { app.set_peer_error(Some(e)); if !own.is_empty() { todo.entry(own.clone()).or_default().extend(list); } }
        }
    }
    // Если свой сервер векторов недоступен, остаётся поиск по словам.
    if app.embed_error().is_none() {
        for (model, list) in todo {
            if let Some(v) = embed::vectors(app, &model, &[q], true).await.ok().and_then(|mut v| v.pop()) { out.push((model, v, list)); }
        }
    }
    Ok(out)
}

/// Reciprocal Rank Fusion: складываются места в списках, а не несравнимые оценки.
pub fn fuse(lists: &[Vec<i64>]) -> Vec<i64> {
    let mut score: HashMap<i64, f64> = HashMap::new();
    for list in lists {
        for (rank, id) in list.iter().enumerate() { *score.entry(*id).or_default() += 1.0 / (60.0 + rank as f64); }
    }
    let mut all: Vec<_> = score.into_iter().collect();
    all.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
    all.into_iter().map(|s| s.0).collect()
}

/// Как искать: по словам, по смыслу (векторы) или и так и так.
#[derive(Clone, Copy, PartialEq, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Mode { Words, Meaning, #[default] Hybrid }

pub async fn search(app: &Arc<App>, q: &str, bases: &[String], limit: usize) -> ApiResult<Vec<Hit>> {
    search_by(app, q, bases, limit, Mode::Hybrid).await
}

pub async fn search_by(app: &Arc<App>, q: &str, bases: &[String], limit: usize, mode: Mode) -> ApiResult<Vec<Hit>> {
    let vectors = if mode == Mode::Words { Vec::new() } else { queries(app, q, bases).await? };
    if mode == Mode::Meaning && vectors.is_empty() && !q.trim().is_empty() {
        return Err(bad("поиск по смыслу сейчас недоступен — проверьте, что сервер эмбеддингов запущен"));
    }
    let (app, q, bases) = (app.clone(), q.to_string(), bases.to_vec());
    Ok(tokio::task::spawn_blocking(move || -> rusqlite::Result<Vec<Hit>> {
        let db = app.db();
        let mut lists = if mode == Mode::Meaning { Vec::new() } else { vec![by_words(&db, &q, &bases, 50)?] };
        for (model, vector, covered) in vectors { lists.push(by_meaning(&db, &vector, &model, &covered, 50)?); }
        let mut st = db.prepare("SELECT path, base, text FROM chunks WHERE id=?1")?;
        Ok(fuse(&lists).into_iter().take(limit).filter_map(|id| {
            st.query_row([id], |r| {
                let path: String = r.get(0)?;
                Ok(Hit { title: title_of(&path).to_string(), path, base: r.get(1)?, text: r.get(2)? })
            }).ok()
        }).collect())
    }).await??)
}

/// Пустой список — искать везде.
fn in_scope(bases: &[String], scope: &str) -> bool { bases.is_empty() || bases.iter().any(|b| b == scope) }

pub fn parse_bases(s: Option<&str>) -> Vec<String> {
    s.unwrap_or("").split(',').filter(|b| is_scope(b)).map(String::from).collect()
}

#[derive(Deserialize)]
pub struct SearchQ { q: String, bases: Option<String>, #[serde(default)] mode: Mode }

pub async fn handler(State(app): State<Arc<App>>, Query(q): Query<SearchQ>) -> ApiResult<Json<Vec<Hit>>> {
    let limit = config::load().search_results;
    let mut seen = std::collections::HashSet::new();
    let hits = search_by(&app, &q.q, &parse_bases(q.bases.as_deref()), limit * 3, q.mode).await?;
    Ok(Json(hits.into_iter().filter(|h| seen.insert(h.path.clone())).take(limit).collect()))
}

#[derive(Serialize)]
pub struct Graph { nodes: Vec<Node>, edges: Vec<(usize, usize)> }
#[derive(Serialize)]
struct Node { path: String, title: String, base: String }

pub async fn graph(State(app): State<Arc<App>>) -> ApiResult<Json<Graph>> {
    crate::index::rescan(&app).await?;
    let db = app.db();
    let nodes: Vec<Node> = db.prepare("SELECT path FROM files ORDER BY path")?
        .query_map([], |r| r.get::<_, String>(0))?
        .filter_map(Result::ok)
        .map(|p| Node { title: title_of(&p).to_string(), base: crate::vault::base_of(&p).to_string(), path: p })
        .collect();
    let mut by_name: HashMap<String, usize> = HashMap::new();
    for (i, n) in nodes.iter().enumerate() {
        by_name.entry(n.title.to_lowercase()).or_insert(i);
        by_name.insert(n.path.to_lowercase(), i);
        by_name.insert(n.path.to_lowercase().trim_end_matches(".md").to_string(), i);
    }
    let index: HashMap<&str, usize> = nodes.iter().enumerate().map(|(i, n)| (n.path.as_str(), i)).collect();
    let mut edges: Vec<(usize, usize)> = db.prepare("SELECT src, target FROM links")?
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .filter_map(Result::ok)
        .filter_map(|(s, t)| Some((*index.get(s.as_str())?, *by_name.get(&t.to_lowercase())?)))
        .filter(|(a, b)| a != b)
        .collect();
    edges.sort_unstable();
    edges.dedup();
    Ok(Json(Graph { nodes, edges }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_russian_word_forms() {
        let mut db = crate::index::open(std::path::Path::new(":memory:")).unwrap();
        let data = std::env::temp_dir().join(format!("mydia-test-{}", crate::util::random_hex(6)));
        let root = data.join("vault");
        crate::vault::init(&root).unwrap();
        std::fs::write(root.join("notes/Сад.md"), "Посадил новые яблони у забора").unwrap();
        crate::index::scan(&mut db, &data, 1000).unwrap();
        let all = parse_bases(None);
        assert_eq!(by_words(&db, "яблонями", &all, 5).unwrap().len(), 1);
        assert!(by_words(&db, "яблони", &["chats".into()], 5).unwrap().is_empty());
        assert!(by_words(&db, "\" OR ( *", &all, 5).is_ok());
        std::fs::remove_file(root.join("notes/Сад.md")).unwrap();
        crate::index::scan(&mut db, &data, 1000).unwrap();
        assert!(by_words(&db, "яблони", &all, 5).unwrap().is_empty());
        std::fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn rrf_prefers_items_in_both_lists() {
        assert_eq!(fuse(&[vec![1, 2], vec![3, 2]])[0], 2);
    }
}
