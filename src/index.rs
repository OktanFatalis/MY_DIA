//! Индекс (SQLite): куски заметок, поиск по словам, векторы, ссылки. Всё можно пересоздать из .md.
//! Инкрементальность: векторы привязаны к содержимому куска, поэтому пересчитывается только новый текст.
use crate::{config, embed, enrich, transcripts, vault, App};
use rusqlite::{params, Connection};
use sha2::{Digest, Sha256};
use std::{collections::{HashMap, HashSet}, path::Path, sync::Arc, time::Duration};

pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    let db = Connection::open(path)?;
    db.execute_batch(
        "PRAGMA journal_mode=WAL;
         CREATE TABLE IF NOT EXISTS files(path TEXT PRIMARY KEY, mtime INTEGER, size INTEGER);
         CREATE TABLE IF NOT EXISTS chunks(id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT, base TEXT, text TEXT, hash TEXT);
         CREATE INDEX IF NOT EXISTS chunks_path ON chunks(path);
         CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(title, text, tokenize='unicode61');
         CREATE TABLE IF NOT EXISTS links(src TEXT, target TEXT);
         CREATE TABLE IF NOT EXISTS audio(src TEXT, path TEXT);",
    )?;
    migrate(&db)?;
    // Индекс без расшифровок записей перечитываем один раз; готовые векторы сохраняются.
    if db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? < 1 {
        db.execute_batch("UPDATE files SET mtime = -1; PRAGMA user_version = 1;")?;
    }
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS cache(hash TEXT, model TEXT, vec BLOB, PRIMARY KEY(hash, model));
         CREATE INDEX IF NOT EXISTS chunks_hash ON chunks(hash);
         CREATE TABLE IF NOT EXISTS engines(base TEXT PRIMARY KEY, model TEXT);
         UPDATE chunks SET base='calendar' WHERE base='notes' AND path LIKE 'notes/Календарь/%';",
    )?;
    Ok(db)
}

fn has_column(db: &Connection, table: &str, column: &str) -> rusqlite::Result<bool> {
    db.query_row("SELECT count(*) FROM pragma_table_info(?1) WHERE name=?2", [table, column], |r| r.get::<_, i64>(0)).map(|n| n > 0)
}

pub fn hash(text: &str) -> String { Sha256::digest(text.as_bytes()).iter().take(16).map(|b| format!("{b:02x}")).collect() }

/// Старый индекс хранил векторы по номеру куска: переносим их без пересчёта.
fn migrate(db: &Connection) -> rusqlite::Result<()> {
    if !has_column(db, "chunks", "hash")? { db.execute_batch("ALTER TABLE chunks ADD COLUMN hash TEXT;")?; }
    if !has_column(db, "vectors", "chunk_id")? { return Ok(()); }
    let rows: Vec<(i64, String)> = db.prepare("SELECT id, text FROM chunks")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?;
    for (id, text) in rows { db.execute("UPDATE chunks SET hash=?1 WHERE id=?2", params![hash(&text), id])?; }
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS cache(hash TEXT, model TEXT, vec BLOB, PRIMARY KEY(hash, model));
         INSERT OR IGNORE INTO cache SELECT c.hash, v.model, v.vec FROM vectors v JOIN chunks c ON c.id=v.chunk_id;
         DROP TABLE vectors;",
    )
}

pub fn title_of(path: &str) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    [".md", ".txt", ".canvas"].iter().find_map(|e| name.strip_suffix(e)).unwrap_or(name)
}

fn indexable(path: &str) -> bool { [".md", ".txt", ".canvas"].iter().any(|e| path.ends_with(e)) }

/// Из холста (JSON Canvas) берём только надписи и ссылки на файлы.
pub fn canvas_text(json: &str) -> String {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(json) else { return String::new() };
    v["nodes"].as_array().into_iter().flatten().filter_map(|n| match n["type"].as_str()? {
        "file" => n["file"].as_str().map(|f| format!("[[{}]]", f.trim_end_matches(".md"))),
        "link" => n["url"].as_str().map(String::from),
        "group" => n["label"].as_str().map(String::from),
        _ => n["text"].as_str().map(String::from),
    }).filter(|t| !t.is_empty()).collect::<Vec<_>>().join("\n\n")
}

/// Режет текст по абзацам. Границы зависят от самих абзацев (заголовки и их хеш), а не только от длины:
/// вставка в начале файла не сдвигает все куски, и их векторы не пересчитываются.
pub fn chunk(text: &str, max: usize) -> Vec<String> {
    let max = max.max(100);
    let (mut out, mut cur, mut len) = (Vec::new(), String::new(), 0usize);
    for para in text.split("\n\n").map(str::trim).filter(|p| !p.is_empty() && !p.starts_with("<!--")) {
        let chars: Vec<char> = para.chars().collect();
        for piece in chars.chunks(max) {
            if len > 0 && (len + piece.len() > max || para.starts_with('#')) { out.push(std::mem::take(&mut cur)); len = 0; }
            if len > 0 { cur.push_str("\n\n"); }
            cur.extend(piece);
            len += piece.len() + 2;
        }
        let boundary = Sha256::digest(para.as_bytes())[0] % 3 == 0;
        if len > max / 2 && boundary { out.push(std::mem::take(&mut cur)); len = 0; }
    }
    if !cur.is_empty() { out.push(cur); }
    out
}

/// Цели ссылок [[Заметка]], [[Заметка|текст]], [[Заметка#раздел]].
pub fn wikilinks(text: &str) -> Vec<String> {
    text.split("[[").skip(1).filter_map(|s| {
        let inner = &s[..s.find("]]")?];
        let t = inner.split(['|', '#']).next()?.trim();
        (!t.is_empty() && !t.contains('\n') && t.len() < 300).then(|| t.to_string())
    }).collect()
}

fn forget(db: &Connection, path: &str) -> rusqlite::Result<()> {
    db.execute("DELETE FROM fts WHERE rowid IN (SELECT id FROM chunks WHERE path=?1)", [path])?;
    db.execute("DELETE FROM chunks WHERE path=?1", [path])?;
    db.execute("DELETE FROM links WHERE src=?1", [path])?;
    db.execute("DELETE FROM audio WHERE src=?1", [path])?;
    db.execute("DELETE FROM files WHERE path=?1", [path])?;
    Ok(())
}

/// Сверяет индекс с диском: правки, сделанные руками в папке, тоже подхватываются.
pub fn scan(db: &mut Connection, data: &Path, chunk_chars: usize) -> rusqlite::Result<usize> {
    let root = data.join("vault");
    let known: HashMap<String, (i64, i64)> = db.prepare("SELECT path, mtime, size FROM files")?
        .query_map([], |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?))))?
        .collect::<Result<_, _>>()?;
    // JPEG-копии фото в AV1 — служебные (для ИИ), в поиск не идут.
    let all: Vec<_> = vault::list(&root).into_iter().filter(|e| !e.path.ends_with(crate::images::PREVIEW)).collect();
    let on_disk: HashMap<String, (i64, u64)> = all.iter().filter(|e| !e.dir).map(|e| (e.path.clone(), (e.mtime, e.size))).collect();
    let mut recorded: HashMap<String, Vec<String>> = HashMap::new();
    for row in db.prepare("SELECT src, path FROM audio")?.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
        let (src, audio) = row?;
        recorded.entry(src).or_default().push(audio);
    }
    let entries: Vec<_> = all.into_iter().filter(|e| !e.dir && indexable(&e.path)).collect();
    let present: HashSet<&str> = entries.iter().map(|e| e.path.as_str()).collect();
    let tx = db.transaction()?;
    let mut changed = 0;
    for path in known.keys().filter(|p| !present.contains(p.as_str())) {
        forget(&tx, path)?;
        changed += 1;
    }
    for e in &entries {
        // Обогащение хранится отдельно, но меняет отпечаток файла.
        let extra = enrich::stamp(data, &e.path);
        let base = (e.mtime.max(extra.0), e.size as i64 + extra.1);
        let sign = |refs: &[String]| { let heard = transcripts::stamp(refs, &on_disk); (base.0.max(heard.0), base.1 + heard.1) };
        let signature = sign(recorded.get(&e.path).map_or(&[][..], Vec::as_slice));
        if known.get(&e.path) == Some(&signature) || e.size > 5_000_000 { continue; }
        let Ok(mut text) = std::fs::read_to_string(root.join(&e.path)) else { continue };
        if e.path.ends_with(".canvas") { text = canvas_text(&text); }
        forget(&tx, &e.path)?;
        let title = title_of(&e.path);
        let mut parts = chunk(&text, chunk_chars);
        if parts.is_empty() { parts.push(title.to_string()); }
        let links = wikilinks(&text);
        let refs = transcripts::refs(&links, &e.path, &on_disk);
        for heard in transcripts::missing(&root, &refs, &text) { parts.extend(chunk(&heard, chunk_chars)); }
        if let Some(added) = enrich::read(data, &e.path) { parts.extend(chunk(&added, chunk_chars)); }
        for part in parts {
            tx.execute("INSERT INTO chunks(path, base, text, hash) VALUES(?1,?2,?3,?4)", params![e.path, vault::scope_of(&e.path), part, hash(&part)])?;
            tx.execute("INSERT INTO fts(rowid, title, text) VALUES(?1,?2,?3)", params![tx.last_insert_rowid(), title, part])?;
        }
        for target in links {
            tx.execute("INSERT INTO links(src, target) VALUES(?1,?2)", params![e.path, target])?;
        }
        for audio in &refs {
            tx.execute("INSERT INTO audio(src, path) VALUES(?1,?2)", params![e.path, audio])?;
        }
        let signature = sign(&refs);
        tx.execute("INSERT INTO files(path, mtime, size) VALUES(?1,?2,?3)", params![e.path, signature.0, signature.1])?;
        changed += 1;
    }
    // Только теперь убираем векторы кусков, которых нигде не осталось (переименование их сохраняет).
    if changed > 0 { tx.execute("DELETE FROM cache WHERE hash NOT IN (SELECT hash FROM chunks)", [])?; }
    tx.commit()?;
    Ok(changed)
}

pub async fn rescan(app: &Arc<App>) -> crate::util::ApiResult<usize> {
    let app = app.clone();
    let chars = config::load().chunk_chars;
    Ok(tokio::task::spawn_blocking(move || scan(&mut app.db(), &app.data, chars)).await??)
}

/// Модели, векторы которых ещё нужны: своя — первой.
fn wanted(app: &App, own: &str) -> rusqlite::Result<Vec<String>> {
    let db = app.db();
    let mut st = db.prepare(
        "SELECT DISTINCT COALESCE(e.model, ?1) AS m FROM chunks c LEFT JOIN engines e ON e.base = c.base
         WHERE NOT EXISTS (SELECT 1 FROM cache v WHERE v.hash = c.hash AND v.model = COALESCE(e.model, ?1)) ORDER BY m LIKE 'peer:%'")?;
    let rows: Vec<String> = st.query_map([own], |r| r.get(0))?.collect::<Result<_, _>>()?;
    Ok(rows.into_iter().filter(|m| !m.is_empty()).collect())
}

/// Считает векторы для одной пачки новых кусков одной модели.
async fn embed_model(app: &Arc<App>, own: &str, model: &str, batch: usize) -> Result<usize, String> {
    let pending: Vec<(String, String)> = {
        let db = app.db();
        let mut st = db.prepare(
            "SELECT c.hash, c.text FROM chunks c LEFT JOIN engines e ON e.base = c.base
             WHERE COALESCE(e.model, ?1) = ?2 AND NOT EXISTS (SELECT 1 FROM cache v WHERE v.hash = c.hash AND v.model = ?2)
             GROUP BY c.hash LIMIT ?3",
        ).map_err(|e| e.to_string())?;
        let rows = st.query_map(params![own, model, batch as i64], |r| Ok((r.get(0)?, r.get(1)?)))
            .and_then(Iterator::collect).map_err(|e| e.to_string())?;
        rows
    };
    if pending.is_empty() { return Ok(0); }
    let texts: Vec<&str> = pending.iter().map(|p| p.1.as_str()).collect();
    let vectors = embed::vectors(app, model, &texts, false).await?;
    let db = app.db();
    for ((hash, _), v) in pending.iter().zip(vectors) {
        let blob: Vec<u8> = v.iter().flat_map(|f| f.to_le_bytes()).collect();
        db.execute("INSERT OR REPLACE INTO cache(hash, model, vec) VALUES(?1,?2,?3)", params![hash, model, blob])
            .map_err(|e| e.to_string())?;
    }
    Ok(pending.len())
}

/// Один шаг индексации. Недоступность одного сервера не останавливает остальные.
async fn embed_batch(app: &Arc<App>) -> usize {
    let cfg = config::load().embeddings;
    let mut failed = false;
    for model in wanted(app, &cfg.model).unwrap_or_default() {
        let remote = model.starts_with(embed::PEER);
        match embed_model(app, &cfg.model, &model, cfg.batch.max(1)).await {
            Ok(n) => {
                if remote { app.set_peer_error(None) } else { app.set_embed_error(None) }
                if n > 0 { return n; }
            }
            Err(e) => { failed = true; if remote { app.set_peer_error(Some(e)) } else { app.set_embed_error(Some(e)) } }
        }
    }
    if !failed { app.set_embed_error(None); app.set_peer_error(None); }
    0
}

pub async fn background(app: Arc<App>) {
    loop {
        // Запертые данные не трогаем. Блокировку берём на каждый шаг, чтобы не мешать запиранию.
        if let Some(_open) = app.data_session().await {
            if let Err(e) = embed::sync_table(&app) { eprintln!("индекс: {e}"); }
            if let Err(e) = rescan(&app).await { eprintln!("индекс: {}", e.1); }
        }
        while !app.paused.load(std::sync::atomic::Ordering::Relaxed) {
            let Some(_open) = app.data_session().await else { break };
            if embed_batch(&app).await == 0 { break; }
        }
        let pause = Duration::from_secs(config::load().index_interval_secs.max(1));
        let _ = tokio::time::timeout(pause, app.reindex.notified()).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunks_and_links() {
        let parts = chunk(&format!("{}\n\n{}", "а".repeat(150), "б".repeat(60)), 100);
        assert!(parts.iter().all(|p| p.chars().count() <= 100));
        assert_eq!(parts.concat().chars().filter(|c| *c == 'а').count(), 150);
        assert_eq!(wikilinks("см. [[Идея|тут]] и [[План#2]] [["), vec!["Идея", "План"]);
    }

    #[test]
    fn insertion_keeps_most_chunks() {
        let body: Vec<String> = (0..120).map(|i| format!("Абзац номер {i}: {}", "слово ".repeat(12))).collect();
        let before: HashSet<String> = chunk(&body.join("\n\n"), 600).into_iter().collect();
        let after = chunk(&format!("Новый абзац в начале\n\n{}", body.join("\n\n")), 600);
        let kept = after.iter().filter(|c| before.contains(*c)).count();
        assert!(kept * 10 >= after.len() * 8, "{kept} из {}", after.len());
    }

    #[test]
    fn rename_and_edit_reuse_vectors() {
        let data = std::env::temp_dir().join(format!("mydia-inc-{}", crate::util::random_hex(6)));
        vault::init(&data.join("vault")).unwrap();
        let mut db = open(Path::new(":memory:")).unwrap();
        std::fs::write(data.join("vault/notes/a.md"), "первый кусок текста").unwrap();
        scan(&mut db, &data, 600).unwrap();
        db.execute("INSERT INTO cache SELECT hash, 'm', x'00' FROM chunks", []).unwrap();
        std::fs::rename(data.join("vault/notes/a.md"), data.join("vault/notes/b.md")).unwrap();
        scan(&mut db, &data, 600).unwrap();
        let cached = |db: &Connection| db.query_row("SELECT count(*) FROM cache", [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(cached(&db), 1, "переименование не теряет вектор");
        std::fs::write(data.join("vault/notes/b.md"), "совсем другой текст подлиннее").unwrap();
        scan(&mut db, &data, 600).unwrap();
        assert_eq!(cached(&db), 0, "ненужный вектор убран");
        std::fs::remove_dir_all(data).unwrap();
    }
}
