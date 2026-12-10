//! Голос: распознавание WAV (16 кГц, моно), сохранение записи в выбранном формате и расшифровки.
use crate::{asr::{self, Word}, flac, transcripts, webm, util::{bad, now_human, stamp, write_atomic, ApiError, ApiResult}, vault, App};
use axum::{body::Bytes, extract::{Query, State}, http::StatusCode, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

const RATE: usize = 16000;
/// Модели распознавания плохо переваривают длинные куски.
const MAX_PART: usize = 24 * RATE;

pub struct Wav { pub rate: u32, pub channels: u16, pub pcm: Vec<i16> }

/// WAV PCM 16 бит.
pub fn parse(wav: &[u8]) -> Option<Wav> {
    if wav.len() < 44 || &wav[0..4] != b"RIFF" || &wav[8..12] != b"WAVE" { return None; }
    let mut at = 12;
    let mut format = None;
    while at + 8 <= wav.len() {
        let size = u32::from_le_bytes(wav[at + 4..at + 8].try_into().ok()?) as usize;
        let body = &wav[at + 8..(at + 8).saturating_add(size).min(wav.len())];
        match &wav[at..at + 4] {
            b"fmt " if body.len() >= 16 && body[0..2] == [1, 0] && body[14..16] == [16, 0] => {
                format = Some((u32::from_le_bytes(body[4..8].try_into().ok()?), u16::from_le_bytes(body[2..4].try_into().ok()?)));
            }
            b"data" => {
                let (rate, channels) = format?;
                let pcm = body.chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]])).collect();
                return ((8000..=96000).contains(&rate) && (1..=2).contains(&channels)).then_some(Wav { rate, channels, pcm });
            }
            _ => {}
        }
        at = at.saturating_add(8 + size + size % 2);
    }
    None
}

/// Отсчёты записи в формате распознавания.
pub fn samples(wav: &[u8]) -> Option<Vec<i16>> { parse(wav).filter(|w| w.rate as usize == RATE && w.channels == 1).map(|w| w.pcm) }

pub fn wav(pcm: &[i16]) -> Vec<u8> {
    let data = (pcm.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + data as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    for v in [16u32, 0x0001_0001, RATE as u32, RATE as u32 * 2, 0x0010_0002] { out.extend_from_slice(&v.to_le_bytes()); }
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data.to_le_bytes());
    for s in pcm { out.extend_from_slice(&s.to_le_bytes()); }
    out
}

/// Режет длинную запись в самом тихом месте последней четверти каждого куска.
pub fn split(pcm: &[i16]) -> Vec<&[i16]> {
    let mut parts = Vec::new();
    let mut rest = pcm;
    while rest.len() > MAX_PART {
        let window = RATE / 5;
        let cut = (MAX_PART * 3 / 4..MAX_PART - window).step_by(window / 2)
            .min_by_key(|&i| rest[i..i + window].iter().map(|s| s.unsigned_abs() as u64).sum::<u64>())
            .unwrap_or(MAX_PART) + window / 2;
        parts.push(&rest[..cut]);
        rest = &rest[cut..];
    }
    if rest.len() > RATE / 10 { parts.push(rest); }
    parts
}

#[derive(Deserialize)]
pub struct Lang { #[serde(default)] lang: String }

/// Тело — WAV. Ответ: текст и слова с временем от начала записи. lang — подсказка языка («» — сам).
pub async fn transcribe(State(app): State<Arc<App>>, Query(q): Query<Lang>, body: Bytes) -> ApiResult<Json<Value>> {
    if q.lang.len() > 3 || !q.lang.bytes().all(|b| b.is_ascii_lowercase()) { return Err(bad("неизвестный язык")); }
    let pcm = samples(&body).ok_or_else(|| bad("нужен WAV: 16 кГц, моно, 16 бит"))?;
    let (mut texts, mut words, mut offset) = (Vec::new(), Vec::new(), 0usize);
    for part in split(&pcm) {
        let heard = asr::recognize(&app, wav(part), &q.lang).await.map_err(|e| ApiError(StatusCode::BAD_GATEWAY, e))?;
        let shift = offset as f32 / RATE as f32;
        words.extend(heard.words.into_iter().map(|w| Word { s: w.s + shift, e: w.e + shift, w: w.w }));
        offset += part.len();
        if !heard.text.is_empty() { texts.push(heard.text); }
    }
    Ok(Json(json!({ "text": texts.join(" "), "words": words })))
}

#[derive(Deserialize)]
pub struct Ext { ext: String, #[serde(default)] flac: bool, /// Только файл записи, без своей заметки: его вставят в открытую.
    #[serde(default)] bare: bool,
    /// Папка для записи внутри чата (chats/<чат>/files): тогда сохраняется только файл записи.
    #[serde(default)] dir: String }

/// Сохраняет запись (при flac=true WAV сжимается без потерь) и заметку со ссылкой на неё.
pub async fn upload(State(app): State<Arc<App>>, Query(q): Query<Ext>, body: Bytes) -> ApiResult<Json<Value>> {
    if !["webm", "ogg", "mp3", "m4a", "wav", "mp4", "flac"].contains(&q.ext.as_str()) { return Err(bad("неизвестный формат аудио")); }
    if body.is_empty() { return Err(bad("пустая запись")); }
    let (data, ext) = if q.flac {
        let source = parse(&body).ok_or_else(|| bad("для FLAC нужен WAV 16 бит"))?;
        let packed = tokio::task::spawn_blocking(move || flac::encode(&source)).await?.map_err(bad)?;
        (packed, "flac".to_string())
    } else {
        // Opus из браузера приходит в WebM — сохраняем те же пакеты в Ogg.
        match (q.ext == "webm").then(|| webm::to_ogg(&body)).flatten() {
            Some(ogg) => (ogg, "ogg".to_string()),
            None => (body.to_vec(), q.ext.clone()),
        }
    };
    let in_chat = !q.dir.is_empty();
    if in_chat { vault::resolve_writable(&app.vault(), &q.dir)?; if vault::base_of(&q.dir) != "chats" { return Err(bad("запись можно положить только в папку чата")); } }
    let dir = if in_chat { q.dir.trim_end_matches('/').to_string() } else { format!("notes/Аудио/{}", chrono::Local::now().format("%Y-%m")) };
    let name = format!("Запись {}", stamp());
    let _lock = app.write_lock.lock().await;
    let (audio_rel, audio) = vault::free_path(&app.vault(), &dir, &name, &format!(".{ext}"))?;
    write_atomic(&audio, &data)?;
    if q.bare || in_chat { return Ok(Json(json!({ "path": "", "audio": audio_rel, "size": data.len() }))); }
    let (note_rel, note) = vault::free_path(&app.vault(), &dir, &name, ".md")?;
    let file = audio_rel.rsplit('/').next().unwrap_or_default();
    write_atomic(&note, format!("# {name}\n\nЗаписано: {}\n\n![[{file}]]\n", now_human()).as_bytes())?;
    app.reindex.notify_one();
    Ok(Json(json!({ "path": note_rel, "audio": audio_rel, "size": data.len() })))
}

#[derive(Deserialize)]
pub struct Transcript { #[serde(default)] note: String, audio: String, text: String, words: Vec<Word> }

/// Дописывает расшифровку в заметку и сохраняет время слов рядом с записью.
pub async fn transcript(State(app): State<Arc<App>>, Json(t): Json<Transcript>) -> ApiResult<Json<Value>> {
    let note = if t.note.is_empty() { None } else { Some(vault::resolve_writable(&app.vault(), &t.note)?) };
    let audio = vault::resolve_writable(&app.vault(), &t.audio)?;
    if !audio.is_file() { return Err(bad("записи нет")); }
    let _lock = app.write_lock.lock().await;
    let side = transcripts::beside(&audio, transcripts::SIDECARS[0]);
    if !t.words.is_empty() {
        write_atomic(&side, &serde_json::to_vec(&t.words)?)?;
    } else if side.exists() && !t.text.trim().is_empty() {
        // Новое распознавание без меток времени: старые метки к нему не подходят.
        std::fs::remove_file(&side)?;
    }
    if !t.text.trim().is_empty() {
        let text = t.text.trim().to_string();
        transcripts::store(&audio, &transcripts::Doc { original: text.clone(), text })?;
    }
    if let Some(note) = note.filter(|_| !t.text.trim().is_empty()) {
        let current = std::fs::read_to_string(&note)?;
        write_atomic(&note, format!("{}\n\n{}\n", current.trim_end(), t.text.trim()).as_bytes())?;
    }
    app.reindex.notify_one();
    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wav_roundtrip_split_and_flac() {
        let pcm: Vec<i16> = (0..RATE * 60).map(|i| if (RATE * 20..RATE * 21).contains(&i) { 0 } else { 1000 }).collect();
        assert_eq!(samples(&wav(&pcm)).unwrap(), pcm);
        let parts = split(&pcm);
        assert!(parts.iter().all(|p| p.len() <= MAX_PART));
        assert_eq!(parts.iter().map(|p| p.len()).sum::<usize>(), pcm.len());
        // Первый разрез попадает в тишину.
        assert!((RATE * 20..RATE * 21).contains(&parts[0].len()));
        assert!(samples(b"RIFF....WAVEjunk").is_none() && samples(&[0u8; 100]).is_none());
        let packed = crate::flac::encode(&parse(&wav(&pcm[..RATE])).unwrap()).unwrap();
        assert!(packed.len() < RATE, "FLAC заметно меньше WAV: {}", packed.len());
    }
}
