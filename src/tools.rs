//! Инструменты ИИ. Писать можно только в notes/; заметки не перезаписываются, события календаря можно менять и удалять (в корзину).
use crate::{calendar_tools, index, search, util::{stamp, write_atomic, ApiError}, vault, App};
use serde_json::{json, Value};
use std::sync::Arc;

pub struct Spec { pub name: &'static str, pub description: &'static str, pub schema: Value }

pub struct Tools {
    pub app: Arc<App>,
    /// Разрешено ли читать базу (выключатель «искать в базе»).
    pub can_read: bool,
    pub bases: Vec<String>,
    /// Разрешено ли менять заметки и календарь: только когда пользователь об этом просит.
    pub can_write: bool,
    /// Команда из календаря: только его инструменты.
    pub calendar_only: bool,
    /// Harness с доступом «Компьютер» и номер его сеанса (чтобы продолжать, а не пересказывать).
    pub computer: bool,
    pub session: String,
    /// Пароль пространства другого устройства, когда доступ нужен там.
    pub password: String,
    /// Что ИИ изменил — показывается пользователю.
    pub actions: Vec<String>,
}

fn object(props: &[(&str, &str)]) -> Value {
    let map: serde_json::Map<String, Value> = props.iter()
        .map(|(n, d)| (n.to_string(), json!({ "type": "string", "description": d }))).collect();
    json!({ "type": "object", "properties": map, "required": props.iter().map(|p| p.0).collect::<Vec<_>>() })
}

fn err(e: ApiError) -> String { e.1 }

/// Папку от модели приводим к виду notes/...
pub fn asks_to_write(message: &str) -> bool {
    const WORDS: [&str; 34] = ["сохран", "запиш", "запис", "добав", "созда", "заметк", "допиш", "внеси", "занеси", "календар", "заплан", "напомн", "событи", "save", "note", "remind", "event",
        "перенес", "перемест", "перенос", "измени", "поменя", "сдвин", "продли", "удали", "убери", "отмени", "постав", "занят", "урок", "встреч", "move", "delete", "schedul"];
    let lower = message.to_lowercase();
    WORDS.iter().any(|w| lower.contains(w))
}

pub fn notes_dir(folder: &str) -> String {
    let f = folder.trim().trim_matches('/');
    let f = f.strip_prefix("notes/").unwrap_or(if f == "notes" { "" } else { f });
    if f.is_empty() { "notes".into() } else { format!("notes/{f}") }
}

impl Tools {
    pub fn specs(&self) -> Vec<Spec> {
        let mut v = vec![Spec { name: "list_folders", description: "Список папок в личных заметках.", schema: object(&[]) }];
        let writing = [
            Spec { name: "create_note", description: "Создать новую заметку. Существующие файлы не перезаписываются.",
                schema: object(&[("folder", "Папка внутри notes, например «Идеи». Пустая строка — корень."),
                    ("title", "Название заметки"), ("content", "Текст в Markdown")]) },
            Spec { name: "move_note", description: "Переместить или переименовать заметку внутри notes/. Для событий календаря не годится — у них update_event и move_day.",
                schema: object(&[("path", "Путь заметки из поиска или read_note"), ("folder", "Новая папка внутри notes"), ("title", "Новое название; то же, если не меняется")]) },
            Spec { name: "append_note", description: "Дописать текст в конец существующей заметки из notes/.",
                schema: object(&[("path", "Путь вида notes/Папка/Название.md"), ("content", "Что дописать")]) },
        ];
        v.extend(writing);
        v.extend(calendar_tools::writing_specs());
        if self.calendar_only { v.retain(|s| s.name == "list_events" || calendar_tools::WRITING.contains(&s.name)); }
        // Маленькие модели охотно «сохраняют» всё подряд, поэтому без просьбы запись не предлагаем.
        if !self.can_write { v.retain(|s| s.name == "list_folders"); }
        // Чтобы изменить событие, его надо сначала увидеть — даже с выключенным поиском.
        if self.can_read || self.can_write { v.push(calendar_tools::list_spec()); }
        if self.can_read {
            v.push(Spec { name: "search_notes", description: "Поиск по базе знаний пользователя.", schema: object(&[("query", "Что искать")]) });
            v.push(Spec { name: "read_note", description: "Прочитать заметку целиком.", schema: object(&[("path", "Путь из результатов поиска")]) });
        }
        v
    }

    pub async fn call(&mut self, name: &str, input: &Value) -> Result<String, String> {
        if !self.can_write && (["create_note", "append_note", "move_note"].contains(&name) || calendar_tools::WRITING.contains(&name)) {
            return Err("пользователь не просил ничего сохранять".into());
        }
        let arg = |k: &str| input[k].as_str().ok_or_else(|| format!("нет параметра {k}"));
        let root = self.app.vault();
        match name {
            "list_folders" => {
                let dirs: Vec<String> = vault::list(&root).into_iter()
                    .filter(|e| e.dir && vault::base_of(&e.path) == "notes").map(|e| e.path).collect();
                Ok(if dirs.is_empty() { "Папок пока нет, есть только notes/".into() } else { dirs.join("\n") })
            }
            "create_note" => {
                let (title, content) = (arg("title")?, arg("content")?);
                let dir = notes_dir(input["folder"].as_str().unwrap_or(""));
                let _lock = self.app.write_lock.lock().await;
                let (rel, full) = vault::free_path(&root, &dir, &vault::safe_name(title), ".md").map_err(err)?;
                let body = format!("---\ncreated: {}\nsource: ai\n---\n\n{}\n", stamp(), content.trim());
                write_atomic(&full, body.as_bytes()).map_err(|e| e.to_string())?;
                self.app.reindex.notify_one();
                self.actions.push(format!("Создана заметка {rel}"));
                Ok(format!("Сохранено: {rel}"))
            }
            "append_note" => {
                let (path, content) = (arg("path")?, arg("content")?);
                if vault::base_of(path) != "notes" || !path.ends_with(".md") {
                    return Err("дописывать можно только в .md внутри notes/".into());
                }
                let full = vault::resolve_writable(&root, path).map_err(err)?;
                let _lock = self.app.write_lock.lock().await;
                let mut text = std::fs::read_to_string(&full).map_err(|_| "заметка не найдена".to_string())?;
                text = format!("{}\n\n{}\n", text.trim_end(), content.trim());
                write_atomic(&full, text.as_bytes()).map_err(|e| e.to_string())?;
                self.app.reindex.notify_one();
                self.actions.push(format!("Дополнена заметка {path}"));
                Ok(format!("Дописано в {path}"))
            }
            "move_note" => {
                let path = arg("path")?;
                if vault::base_of(path) != "notes" || !path.ends_with(".md") { return Err("перемещать можно только .md внутри notes/".into()); }
                if vault::scope_of(path) == "calendar" { return Err("это событие календаря: используй update_event или move_day".into()); }
                let title = input["title"].as_str().filter(|t| !t.trim().is_empty()).unwrap_or_else(|| index::title_of(path));
                let dir = notes_dir(input["folder"].as_str().unwrap_or(""));
                let _lock = self.app.write_lock.lock().await;
                let from = vault::resolve_writable(&root, path).map_err(err)?;
                if !from.is_file() { return Err("заметка не найдена".into()); }
                let (rel, to) = vault::free_path(&root, &dir, &vault::safe_name(title.trim_end_matches(".md")), ".md").map_err(err)?;
                if let Some(parent) = to.parent() { std::fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
                std::fs::rename(from, to).map_err(|e| e.to_string())?;
                self.app.reindex.notify_one();
                self.actions.push(format!("Заметка перемещена: {path} → {rel}"));
                Ok(format!("Перемещено в {rel}"))
            }
            "list_events" | "create_event" | "update_event" | "delete_event" | "move_day" if self.can_read || self.can_write => {
                let (reply, action) = calendar_tools::call(&self.app, name, input).await?;
                self.actions.extend(action);
                Ok(reply)
            }
            "search_notes" if self.can_read => {
                index::rescan(&self.app).await.map_err(err)?;
                let hits = search::search(&self.app, arg("query")?, &self.bases, 8).await.map_err(err)?;
                if hits.is_empty() { return Ok("Ничего не найдено".into()); }
                Ok(hits.iter().map(|h| format!("[{}]\n{}", h.path, h.text)).collect::<Vec<_>>().join("\n\n---\n\n"))
            }
            "read_note" if self.can_read => {
                let path = arg("path")?;
                if !self.bases.is_empty() && !self.bases.iter().any(|b| b == vault::scope_of(path)) { return Err("эта база сейчас не выбрана".into()); }
                let full = vault::resolve(&root, path).map_err(err)?;
                let text = std::fs::read_to_string(full).map_err(|_| "заметка не найдена".to_string())?;
                Ok(text.chars().take(20_000).collect())
            }
            _ => Err(format!("нет инструмента {name}")),
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn folders_stay_in_notes() {
        assert!(super::asks_to_write("Сохрани это") && super::asks_to_write("добавь в календарь"));
        assert!(!super::asks_to_write("Напиши рассказ про море"));
        assert_eq!(super::notes_dir(""), "notes");
        assert_eq!(super::notes_dir("/notes/"), "notes");
        assert_eq!(super::notes_dir("notes/Идеи"), "notes/Идеи");
        assert_eq!(super::notes_dir("archive/x"), "notes/archive/x");
    }
}
