//! Текст из приложенных файлов: PDF, DOCX и обычные текстовые форматы.
use crate::{llm::Image, vault};
use base64::Engine;
use std::{io::Read, path::Path};

const MAX_BYTES: u64 = 25_000_000;
const TEXT: [&str; 22] = ["txt", "md", "csv", "tsv", "json", "xml", "html", "toml", "yaml", "yml", "log", "ini", "rs", "py", "js", "ts", "java", "c", "cpp", "h", "sh", "ics"];

fn ext(path: &str) -> String { path.rsplit_once('.').map_or(String::new(), |e| e.1.to_ascii_lowercase()) }

pub fn is_doc(path: &str) -> bool { let e = ext(path); e == "pdf" || e == "docx" || TEXT.contains(&e.as_str()) }

fn docx(bytes: &[u8]) -> Result<String, String> {
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|_| "это не DOCX")?;
    let mut xml = String::new();
    archive.by_name("word/document.xml").map_err(|_| "в DOCX нет текста")?.take(20_000_000).read_to_string(&mut xml).map_err(|e| e.to_string())?;
    let (mut out, mut inside) = (String::new(), false);
    for c in xml.replace("</w:p>", "</w:p>\n").chars() {
        match c { '<' => inside = true, '>' => inside = false, _ if !inside => out.push(c), _ => {} }
    }
    Ok(out.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&"))
}

async fn extract(path: &str, bytes: Vec<u8>) -> Result<String, String> {
    let kind = ext(path);
    // Разбор чужого файла — в отдельном потоке: сбой в нём не роняет ноду.
    tokio::task::spawn_blocking(move || match kind.as_str() {
        "pdf" => pdf_extract::extract_text_from_mem(&bytes).map_err(|e| format!("PDF: {e}")),
        "docx" => docx(&bytes),
        _ => String::from_utf8(bytes).map_err(|_| "файл не в кодировке UTF-8".into()),
    }).await.map_err(|_| "файл не удалось разобрать".to_string())?
}

/// Читает вложение. `left` — сколько ещё знаков помещается в запрос. PDF без текста (скан) можно
/// отдать самому Claude, тогда он возвращается вторым значением.
pub async fn read(root: &Path, path: &str, left: &mut usize, claude: bool) -> Result<(String, Option<Image>), String> {
    let full = vault::resolve(root, path).map_err(|e| e.1)?;
    let name = path.rsplit('/').next().unwrap_or(path).replace(['"', '<', '>'], " ");
    let size = std::fs::metadata(&full).map_err(|_| format!("нет файла: {path}"))?.len();
    if size > MAX_BYTES { return Err(format!("файл больше {} МБ: {name}", MAX_BYTES / 1_000_000)); }
    let bytes = std::fs::read(full).map_err(|e| e.to_string())?;
    let pdf = ext(path) == "pdf";
    let text = extract(path, bytes.clone()).await;
    let text = match text {
        Ok(t) if !t.trim().is_empty() => t,
        _ if pdf && claude => {
            let data = base64::engine::general_purpose::STANDARD.encode(bytes);
            return Ok((format!("<file name=\"{name}\">приложен как PDF</file>\n"), Some(Image { mime: "application/pdf".into(), data })));
        }
        Ok(_) => return Err(format!("в «{name}» не нашлось текста (возможно, это скан) — такой файл прочитает только Claude")),
        Err(e) => return Err(format!("{name}: {e}")),
    };
    let text = text.trim();
    let total = text.chars().count();
    let part: String = text.chars().take(*left).collect();
    *left = left.saturating_sub(total);
    let cut = if total > part.chars().count() { "\n[файл обрезан: не помещается целиком]" } else { "" };
    Ok((format!("<file name=\"{name}\">\n{part}{cut}\n</file>\n"), None))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[tokio::test]
    async fn reads_text_docx_and_cuts() {
        let root = std::env::temp_dir().join(format!("mydia-docs-{}", crate::util::random_hex(6)));
        vault::init(&root).unwrap();
        std::fs::write(root.join("notes/a.csv"), "яблоки,груши").unwrap();
        let mut zip = zip::ZipWriter::new(std::fs::File::create(root.join("notes/b.docx")).unwrap());
        zip.start_file("word/document.xml", zip::write::SimpleFileOptions::default()).unwrap();
        zip.write_all("<w:p><w:t>Раз &amp; два</w:t></w:p><w:p><w:t>три</w:t></w:p>".as_bytes()).unwrap();
        zip.finish().unwrap();
        let mut left = 100;
        let whole = read(&root, "notes/a.csv", &mut left, false).await.unwrap().0;
        assert!(whole.contains("яблоки") && !whole.contains("обрезан"));
        std::fs::write(root.join("notes/d.txt"), "\n\nс пустыми строками\n\n").unwrap();
        assert!(!read(&root, "notes/d.txt", &mut left, false).await.unwrap().0.contains("обрезан"));
        assert!(read(&root, "notes/b.docx", &mut left, false).await.unwrap().0.contains("Раз & два\nтри"));
        let mut small = 3;
        assert!(read(&root, "notes/a.csv", &mut small, false).await.unwrap().0.contains("обрезан"));
        std::fs::write(root.join("notes/c.pdf"), "не pdf").unwrap();
        assert!(read(&root, "notes/c.pdf", &mut left, false).await.is_err());
        assert!(read(&root, "notes/c.pdf", &mut left, true).await.unwrap().1.is_some());
        std::fs::remove_dir_all(root).unwrap();
    }
}
