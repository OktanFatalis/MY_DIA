//! Хранилище: обычные файлы в vault/{notes,archive,chats}. Все пути проверяются здесь.
use crate::util::{bad, forbidden, ApiResult};
use std::path::{Path, PathBuf};

/// bases/<имя>/ — пользовательские тематические базы.
pub const BASES: [&str; 4] = ["notes", "archive", "chats", "bases"];

#[derive(serde::Serialize)]
pub struct Entry { pub path: String, pub dir: bool, pub size: u64, pub mtime: i64 }

pub fn init(root: &Path) -> std::io::Result<()> {
    for b in BASES { std::fs::create_dir_all(root.join(b))?; }
    Ok(())
}

pub fn base_of(rel: &str) -> &str { rel.split('/').next().unwrap_or("") }

/// База, к которой относится файл при поиске: notes, calendar (события), archive, chats или bases/<имя>.
pub fn scope_of(rel: &str) -> &str {
    if rel.strip_prefix(crate::calendar::FOLDER).is_some_and(|rest| rest.starts_with('/')) { return "calendar"; }
    match rel.strip_prefix("bases/").and_then(|rest| rest.find('/')) {
        Some(end) => &rel[..6 + end],
        None => base_of(rel),
    }
}

pub fn is_scope(s: &str) -> bool {
    match s.strip_prefix("bases/") {
        Some(name) => !name.is_empty() && !name.contains('/'),
        None => ["notes", "calendar", "archive", "chats"].contains(&s),
    }
}

/// Превращает "notes/a/b.md" в путь на диске. Запрещает выход за пределы, скрытые файлы и ссылки.
pub fn resolve(root: &Path, rel: &str) -> ApiResult<PathBuf> {
    let parts: Vec<&str> = rel.split('/').collect();
    if !BASES.contains(&parts[0]) { return Err(bad("путь должен начинаться с notes/, archive/, chats/ или bases/")); }
    let mut out = root.to_path_buf();
    for p in &parts {
        if p.is_empty() || p.starts_with('.') || p.contains(['\\', ':', '\0']) || p.len() > 240 {
            return Err(bad(format!("недопустимое имя: «{p}»")));
        }
        out.push(p);
        if std::fs::symlink_metadata(&out).is_ok_and(|m| m.file_type().is_symlink()) {
            return Err(forbidden("символические ссылки не поддерживаются"));
        }
    }
    Ok(out)
}

/// Путь, в который можно писать: архив только для чтения, корни баз не трогаем.
pub fn resolve_writable(root: &Path, rel: &str) -> ApiResult<PathBuf> {
    if base_of(rel) == "archive" { return Err(forbidden("архив доступен только для чтения")); }
    if !rel.contains('/') { return Err(forbidden("корневые папки баз менять нельзя")); }
    resolve(root, rel)
}

pub fn list(root: &Path) -> Vec<Entry> {
    let mut out = Vec::new();
    for b in BASES { walk(&root.join(b), b, &mut out, 0); }
    out
}

fn walk(dir: &Path, rel: &str, out: &mut Vec<Entry>, depth: usize) {
    let Ok(items) = std::fs::read_dir(dir) else { return };
    for item in items.flatten() {
        let name = item.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') { continue; }
        let Ok(kind) = item.file_type() else { continue };
        if kind.is_symlink() { continue; }
        let Ok(meta) = item.metadata() else { continue };
        let path = format!("{rel}/{name}");
        let mtime = mtime_ms(&meta);
        out.push(Entry { path: path.clone(), dir: kind.is_dir(), size: meta.len(), mtime });
        if kind.is_dir() && depth < 32 { walk(&item.path(), &path, out, depth + 1); }
    }
}

pub fn mtime_ms(meta: &std::fs::Metadata) -> i64 {
    meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as i64)
}

/// Имя файла из произвольного заголовка.
pub fn safe_name(title: &str) -> String {
    let s: String = title.chars()
        .map(|c| if c.is_control() || "/\\:*?\"<>|#[]".contains(c) { ' ' } else { c })
        .collect();
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let s: String = s.trim_start_matches('.').chars().take(60).collect();
    let s = s.trim().to_string();
    if s.is_empty() { "без названия".into() } else { s }
}

/// Свободный путь "dir/name.ext": существующее не перезаписываем.
pub fn free_path(root: &Path, dir: &str, name: &str, ext: &str) -> ApiResult<(String, PathBuf)> {
    for n in 1..1000 {
        let suffix = if n == 1 { String::new() } else { format!(" {n}") };
        let rel = format!("{dir}/{name}{suffix}{ext}");
        let full = resolve(root, &rel)?;
        if !full.exists() { return Ok((rel, full)); }
    }
    Err(bad("слишком много файлов с таким именем"))
}

/// Удаление — это перенос в корзину data/trash.
pub fn to_trash(data: &Path, full: &Path) -> std::io::Result<()> {
    let dir = data.join("trash").join(format!("{}-{}", crate::util::stamp(), crate::util::random_hex(3)));
    std::fs::create_dir_all(&dir)?;
    std::fs::rename(full, dir.join(full.file_name().unwrap_or_default()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_are_confined() {
        let root = Path::new("/nonexistent");
        for p in ["../x", "notes/../x", "notes//x", "/etc/passwd", "secure/x", "notes/.hidden", "notes/a\\b", "notes/c:d", ""] {
            assert!(resolve(root, p).is_err(), "{p}");
        }
        assert!(resolve(root, "notes/папка/файл.md").is_ok());
        assert!(resolve_writable(root, "archive/a.md").is_err());
        assert!(resolve_writable(root, "notes").is_err());
        assert_eq!(scope_of("bases/Корея/a/b.md"), "bases/Корея");
        assert_eq!(scope_of("notes/a.md"), "notes");
        assert_eq!(scope_of("notes/Календарь/2026-12/2026-12-10 Урок.md"), "calendar");
        assert!(is_scope("calendar"));
        assert!(is_scope("bases/x") && !is_scope("bases") && !is_scope("bases/x/y") && !is_scope("secure"));
    }

    #[test]
    fn names_are_sanitized() {
        assert_eq!(safe_name("../a/b: [c]?"), "a b c");
        assert_eq!(safe_name("  "), "без названия");
    }
}
