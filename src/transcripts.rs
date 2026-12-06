//! Расшифровки записей. Рядом с аудио лежат <запись>.words.json (слова со временем, как распознано)
//! и <запись>.transcript.json (оригинал и исправленный текст). Оригинал при правке не меняется.
use crate::{asr::Word, util::{bad, write_atomic, ApiResult}, vault, App};
use axum::{extract::{Query, State}, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashMap, path::{Path, PathBuf}, sync::Arc};

const AUDIO: [&str; 7] = [".webm", ".ogg", ".mp3", ".m4a", ".mp4", ".wav", ".flac"];
pub const SIDECARS: [&str; 2] = [".words.json", ".transcript.json"];

#[derive(Serialize, Deserialize, Default)]
pub struct Doc { pub original: String, pub text: String }

pub fn beside(audio: &Path, suffix: &str) -> PathBuf {
    let mut p = audio.as_os_str().to_os_string();
    p.push(suffix);
    PathBuf::from(p)
}

pub fn words(audio: &Path) -> Vec<Word> {
    std::fs::read(beside(audio, SIDECARS[0])).ok().and_then(|d| serde_json::from_slice(&d).ok()).unwrap_or_default()
}

/// Расшифровка записи; у старых записей есть только слова.
pub fn read(audio: &Path) -> Option<Doc> {
    if let Some(doc) = std::fs::read(beside(audio, SIDECARS[1])).ok().and_then(|d| serde_json::from_slice(&d).ok()) { return Some(doc); }
    let text = words(audio).iter().map(|w| w.w.trim()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    (!text.is_empty()).then(|| Doc { original: text.clone(), text })
}

pub fn store(audio: &Path, doc: &Doc) -> ApiResult<()> {
    write_atomic(&beside(audio, SIDECARS[1]), serde_json::to_string_pretty(doc)?.as_bytes())?;
    Ok(())
}

fn is_audio(name: &str) -> bool { let n = name.to_lowercase(); AUDIO.iter().any(|e| n.ends_with(e)) }

/// Записи, на которые ссылается заметка или холст. `files` — все файлы хранилища.
pub fn refs(links: &[String], note: &str, files: &HashMap<String, (i64, u64)>) -> Vec<String> {
    let dir = note.rsplit_once('/').map_or("", |d| d.0);
    let mut out: Vec<String> = links.iter().filter(|l| is_audio(l)).map(|link| {
        let near = format!("{dir}/{link}");
        if files.contains_key(link) { return link.clone(); }
        if files.contains_key(&near) { return near; }
        let tail = format!("/{link}");
        // Ещё не пришедший с синхронизацией файл ждём рядом с заметкой.
        files.keys().filter(|p| p.ends_with(&tail)).min().cloned().unwrap_or(near)
    }).collect();
    out.sort();
    out.dedup();
    out
}

/// Добавка к отпечатку файла: меняется, когда появляется или правится расшифровка его записей.
pub fn stamp(refs: &[String], files: &HashMap<String, (i64, u64)>) -> (i64, i64) {
    refs.iter().flat_map(|r| SIDECARS.map(|s| files.get(&format!("{r}{s}"))))
        .flatten().fold((0, 0), |a, f| (a.0.max(f.0), a.1 + f.1 as i64 + 1))
}

/// Тексты записей, которых нет в самой заметке: без них голос не найти поиском.
pub fn missing(root: &Path, refs: &[String], note_text: &str) -> Vec<String> {
    let flat = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
    let note = flat(note_text);
    refs.iter().filter_map(|r| {
        let doc = read(&vault::resolve(root, r).ok()?)?;
        let text = doc.text.trim();
        let name = r.rsplit('/').next().unwrap_or(r);
        (!text.is_empty() && !note.contains(&flat(text))).then(|| format!("Расшифровка записи «{name}»:\n\n{text}"))
    }).collect()
}

#[derive(Deserialize)]
pub struct Which { audio: String }

pub async fn get(State(app): State<Arc<App>>, Query(q): Query<Which>) -> ApiResult<Json<Value>> {
    let audio = vault::resolve(&app.vault(), &q.audio)?;
    if !audio.is_file() { return Err(bad("записи нет")); }
    let doc = read(&audio).unwrap_or_default();
    Ok(Json(json!({ "original": doc.original, "text": doc.text, "edited": doc.original != doc.text,
        "words": words(&audio), "readonly": vault::base_of(&q.audio) == "archive" })))
}

#[derive(Deserialize)]
pub struct Edit { audio: String, text: String }

/// Заменяет в заметке прежний текст записи на новый — только если заметка ссылается на неё.
fn rewrite(note: &str, file: &str, old: &str, new: &str) -> Option<String> {
    (!old.is_empty() && !new.is_empty() && note.contains(file) && note.contains(old)).then(|| note.replacen(old, new, 1))
}

pub async fn edit(State(app): State<Arc<App>>, Json(e): Json<Edit>) -> ApiResult<Json<Value>> {
    let root = app.vault();
    let audio = vault::resolve_writable(&root, &e.audio)?;
    if !audio.is_file() { return Err(bad("записи нет")); }
    let text = e.text.trim().to_string();
    if text.chars().count() > 200_000 { return Err(bad("слишком длинный текст")); }
    let _lock = app.write_lock.lock().await;
    let mut doc = read(&audio).unwrap_or_default();
    let old = std::mem::replace(&mut doc.text, text);
    store(&audio, &doc)?;
    let file = e.audio.rsplit('/').next().unwrap_or_default();
    let mut updated = Vec::new();
    for entry in vault::list(&root).into_iter().filter(|x| !x.dir && x.path.ends_with(".md") && vault::base_of(&x.path) != "archive") {
        let full = root.join(&entry.path);
        let Ok(note) = std::fs::read_to_string(&full) else { continue };
        if let Some(next) = rewrite(&note, file, old.trim(), &doc.text) {
            write_atomic(&full, next.as_bytes())?;
            updated.push(entry.path);
        }
    }
    app.reindex.notify_one();
    Ok(Json(json!({ "edited": doc.original != doc.text, "updated": updated })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canvas_recordings_are_searchable_and_follow_edits() {
        let data = std::env::temp_dir().join(format!("mydia-voice-{}", crate::util::random_hex(6)));
        let root = data.join("vault");
        vault::init(&root).unwrap();
        std::fs::create_dir_all(root.join("notes/Аудио")).unwrap();
        let audio = root.join("notes/Аудио/Запись 1.ogg");
        std::fs::write(&audio, "x").unwrap();
        std::fs::write(root.join("notes/Доска.canvas"), r#"{"nodes":[{"type":"file","file":"notes/Аудио/Запись 1.ogg"}]}"#).unwrap();
        let mut db = crate::index::open(Path::new(":memory:")).unwrap();
        crate::index::scan(&mut db, &data, 600).unwrap();
        let found = |db: &rusqlite::Connection, word: &str| db.query_row(
            "SELECT count(*) FROM fts JOIN chunks c ON c.id = fts.rowid WHERE fts MATCH ?1 AND c.path LIKE '%.canvas'", [word], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(found(&db, "крыжовник"), 0);
        // Расшифровка появилась позже самого холста.
        std::fs::write(beside(&audio, SIDECARS[0]), r#"[{"w":"купить","s":0,"e":1},{"w":"крыжовник","s":1,"e":2}]"#).unwrap();
        crate::index::scan(&mut db, &data, 600).unwrap();
        assert_eq!(found(&db, "крыжовник"), 1);
        let mut doc = read(&audio).unwrap();
        doc.text = "купить смородину".into();
        store(&audio, &doc).unwrap();
        crate::index::scan(&mut db, &data, 600).unwrap();
        assert_eq!((found(&db, "крыжовник"), found(&db, "смородину")), (0, 1));
        assert_eq!(read(&audio).unwrap().original, "купить крыжовник");
        assert_eq!(rewrite("![[a.ogg]]\n\nстарый", "a.ogg", "старый", "новый").unwrap(), "![[a.ogg]]\n\nновый");
        assert!(rewrite("старый", "a.ogg", "старый", "новый").is_none());
        std::fs::remove_dir_all(data).unwrap();
    }
}
