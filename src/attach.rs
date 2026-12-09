//! Вложения сообщений чата: строка ![[notes/…/фото.jpg]] уходит модели картинкой, документ — текстом.
use crate::{docs, llm::Image, vault};
use base64::Engine;
use std::path::Path;

const MAX_BYTES: u64 = 8_000_000;

pub fn mime(path: &str) -> Option<&'static str> {
    match path.rsplit('.').next()?.to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => Some("image/jpeg"),
        "png" => Some("image/png"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "avif" => Some("image/avif"),
        _ => None,
    }
}

/// Вложения сообщения: картинки и файлы строками ![[путь]]; остальное — текст.
#[derive(Default)]
pub struct Parts { pub text: String, pub images: Vec<String>, pub docs: Vec<String> }

pub fn split(message: &str) -> Parts {
    let mut out = Parts::default();
    let text: Vec<&str> = message.lines().filter(|line| {
        let Some(path) = line.trim().strip_prefix("![[").and_then(|s| s.strip_suffix("]]")) else { return true };
        let path = path.split('|').next().unwrap_or(path);
        if mime(path).is_some() { out.images.push(path.to_string()); } else if docs::is_doc(path) { out.docs.push(path.to_string()); } else { return true; }
        false
    }).collect();
    out.text = text.join("\n").trim().to_string();
    out
}

pub fn load(root: &Path, path: &str) -> Result<Image, String> {
    // AVIF модели не читают — им уходит JPEG-копия, которую нода кладёт рядом.
    if path.ends_with(".avif") { return load(root, &format!("{path}{}", crate::images::PREVIEW)); }
    let kind = mime(path).ok_or("это не изображение")?;
    let full = vault::resolve(root, path).map_err(|e| e.1)?;
    let size = std::fs::metadata(&full).map_err(|_| format!("нет файла: {path}"))?.len();
    if size > MAX_BYTES { return Err(format!("изображение больше {} МБ: {path}", MAX_BYTES / 1_000_000)); }
    let bytes = std::fs::read(full).map_err(|e| e.to_string())?;
    Ok(Image { mime: kind.into(), data: base64::engine::general_purpose::STANDARD.encode(bytes) })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embeds_are_separated_from_text() {
        let p = split("Что тут?\n\n![[notes/Изображения/a.jpg]]\n![[notes/b.pdf]]\n![[notes/c.webm]]");
        assert_eq!(p.images, ["notes/Изображения/a.jpg"]);
        assert_eq!(p.docs, ["notes/b.pdf"]);
        assert_eq!(p.text, "Что тут?\n\n![[notes/c.webm]]");
        assert!(load(Path::new("/nonexistent"), "../x.png").is_err());
    }
}
