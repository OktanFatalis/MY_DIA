//! Harness — агентная оболочка вокруг модели: Claude Code и Qwen Code. Здесь настройки, пути и запуск Qwen Code.
use crate::config::{Config, Provider};
use serde::Deserialize;

#[path = "terminal.rs"]
mod terminal;
pub use terminal::routes;
#[path = "terminal_remote.rs"]
pub mod remote;
#[path = "harness_share.rs"]
pub mod share;

/// Раздел [harness] в config.toml.
#[derive(Deserialize, Clone)]
#[serde(default)]
pub struct HarnessCfg {
    pub qwen_bin: String,
    /// Терминальный вид: только с этого компьютера.
    pub terminal: bool,
    /// Рабочая папка программ: терминал и «Доступ: Компьютер»; пусто — заметки пространства.
    pub work_dir: String,
    /// Можно ли открыть терминал этого компьютера с другого своего устройства (по паролю пространства).
    pub remote_terminal: bool,
    /// Что harness должен знать о программах этого компьютера.
    pub about: String,
}
impl Default for HarnessCfg {
    fn default() -> Self { HarnessCfg { qwen_bin: "qwen".into(), terminal: true, work_dir: String::new(), remote_terminal: false, about: String::new() } }
}

/// Рабочая папка, если она задана и есть на этом устройстве.
pub fn work_dir() -> Option<std::path::PathBuf> {
    let dir = load().work_dir;
    (!dir.is_empty()).then(|| std::path::PathBuf::from(crate::asr::expand(&dir))).filter(|d| d.is_dir())
}

/// Что в обычном чате доступно harness.
pub enum Access<'a> {
    Nothing,
    Notes,
    /// Файлы рабочей папки; команды — только если их исполнение кто-то проверяет (shell).
    Computer { work: &'a std::path::Path, notes: &'a std::path::Path, shell: bool },
}

/// Честная инструкция: без неё модель «вызывает» несуществующие инструменты текстом и выдумывает их ответы.
pub fn rules(access: Access) -> String {
    let mut out = "\nИнструменты у тебя только те, что действительно выданы. Никогда не пиши вызовы инструментов или их вывод обычным текстом \
        и ничего не выдумывай: не видел файл или не запускал команду — так и скажи. Если команда не удалась, покажи настоящую ошибку.".to_string();
    match access {
        Access::Nothing => out.push_str(" Сейчас инструментов нет совсем: ни файлов, ни команд, ни интернета. \
            Если они нужны, скажи пользователю выбрать под моделью «Доступ: Компьютер» (настройки чата → языковая модель)."),
        Access::Notes => out.push_str(" Сейчас доступны только файлы заметок: запускать программы и ходить в интернет нельзя. \
            Если это нужно, скажи пользователю переключить под моделью «Доступ: Компьютер» или открыть «Терминал»."),
        Access::Computer { work, notes, shell } => {
            out.push_str(&format!(" Рабочая папка: {}. Заметки пользователя: {}.", work.display(), notes.display()));
            if !shell { out.push_str(" Файлы читать и менять можно, а запускать программы в этом чате нельзя: для запуска предложи открыть «Терминал»."); }
            out.push_str(&format!("\n{}", load().about.trim()));
        }
    }
    out
}

pub fn load() -> HarnessCfg {
    #[derive(Default, Deserialize)]
    struct Root { #[serde(default)] harness: HarnessCfg }
    std::fs::read_to_string("config.toml").ok().and_then(|t| toml::from_str::<Root>(&t).ok()).unwrap_or_default().harness
}

/// Сеансы harness по чатам (data/harness-sessions.json): чтобы продолжать разговор, а не пересказывать его.
fn sessions(data: &std::path::Path) -> std::collections::BTreeMap<String, String> { crate::config::read_json(&data.join("harness-sessions.json")) }

pub fn session_of(data: &std::path::Path, chat: Option<&str>, model: &str) -> String {
    chat.and_then(|c| sessions(data).remove(&format!("{model} {c}"))).unwrap_or_default()
}

pub fn remember_session(data: &std::path::Path, chat: &str, model: &str, id: &str) {
    let mut all = sessions(data);
    all.insert(format!("{model} {chat}"), id.to_string());
    let _ = crate::util::write_atomic(&data.join("harness-sessions.json"), serde_json::to_string(&all).unwrap_or_default().as_bytes());
}

pub fn is(kind: &str) -> bool { matches!(kind, "claude-code" | "qwen-code") }

/// Программа этой оболочки.
pub fn bin(cfg: &Config, kind: &str) -> String { if kind == "qwen-code" { load().qwen_bin } else { cfg.claude_bin.clone() } }

/// Qwen Code работает поверх одной из локальных моделей: её id записан в поле model.
pub fn backend<'a>(cfg: &'a Config, provider: &'a Provider) -> &'a Provider {
    if provider.kind != "qwen-code" { return provider; }
    cfg.providers.iter().find(|p| p.id == provider.model && p.kind == "openai").unwrap_or(provider)
}

/// Аргументы, направляющие Qwen Code в локальную модель.
pub fn qwen_model_args(cfg: &Config, provider: &Provider) -> Result<Vec<String>, String> {
    let model = backend(cfg, provider);
    if model.kind != "openai" { return Err("для Qwen Code в config.toml не найдена локальная модель".into()); }
    Ok(["--auth-type", "openai", "--openai-base-url", &model.url, "--openai-api-key", "local", "-m", &model.model].iter().map(|s| s.to_string()).collect())
}

/// Чем меняются события календаря, когда у оболочки нет своих инструментов календаря.
pub fn calendar_note(at: &str) -> String {
    format!("\nУ тебя нет инструментов календаря — меняй файлы событий: {at}ГГГГ-ММ/ГГГГ-ММ-ДД Название.md с заголовком \
        ---\\ndate: ГГГГ-ММ-ДД\\ntime: ЧЧ:ММ\\nend: ЧЧ:ММ\\n--- (end обязателен, если известна длительность; repeat: weekly и until — для повторов). \
        Перенести на другой день — поменяй date в заголовке, файл не копируй.")
}
