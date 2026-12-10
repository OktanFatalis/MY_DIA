//! config.toml (параметры), settings.json (выбор из интерфейса) и secrets.json (токен и ключи).
use crate::util::{random_hex, write_atomic};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, path::{Path, PathBuf}};

#[derive(Clone, Deserialize)]
#[serde(default)]
pub struct Config {
    pub port: u16,
    pub bind: String,
    pub require_token_local: bool,
    pub title: String,
    pub data_dir: String,
    pub index_interval_secs: u64,
    pub chunk_chars: usize,
    pub search_results: usize,
    pub context_chunks: usize,
    pub calendar_past_days: i64, pub calendar_ahead_days: i64,
    pub default_provider: String,
    pub history_messages: usize,
    pub tool_rounds: usize,
    pub max_tokens: u32,
    pub llm_timeout_secs: u64,
    pub effort: String,
    pub system_prompt: String,
    pub summary_prompt: String,
    pub max_upload_mb: usize,
    pub backups_keep: usize,
    pub embeddings: Embeddings,
    pub transcribe: Transcribe,
    pub vault: VaultCfg,
    pub map: crate::geo::MapCfg,
    pub providers: Vec<Provider>,
    pub services: Vec<Service>,
    pub gocryptfs: String,
    pub disk_key: Vec<String>,
    pub lock_idle_mins: u64,
    pub sync_interval_mins: u64,
    pub sync_port: u16,
    /// Адреса для ссылки и QR вручную (например в Docker или за VPN). Пусто — определяются автоматически.
    pub sync_public_urls: Vec<String>,
    /// «В реальном времени»: как часто проверять изменения другой ноды, секунды.
    pub sync_realtime_secs: u64,
    /// Рой нод: поиск в сети, замеры путей, пересылка.
    pub mesh: MeshCfg,
    pub claude_bin: String,
    pub enrich_prompt: String,
    /// Сколько последних изображений диалога отправлять модели.
    pub history_images: usize,
    /// Изображения из чата уменьшаются до этой стороны в пикселях.
    pub image_max_side: u32,
    pub max_images: usize,
    /// В чате-папке: сколько вложений в одном сообщении и самый большой файл (МБ).
    pub chat_max_files: usize,
    pub chat_max_file_mb: u64,
    /// Длинное сообщение (знаков) и длинная диктовка (слов) разворачивают поле ввода на весь экран.
    pub expand_chars: usize,
    pub expand_words: usize,
    /// Сжатие видео при отправке: длинная сторона (пиксели) и битрейт (кбит/с).
    pub video_side: u32,
    pub video_kbps: u32,
    /// Сколько знаков приложенных файлов помещается в запрос.
    pub file_chars: usize,
    /// Модели на этом устройстве: распознавание речи на выбор и всё, что можно скачать или удалить.
    pub local_models: Vec<LocalModel>,
}

/// Файл модели для скачивания.
#[derive(Clone, Deserialize, Default)]
#[serde(default)]
pub struct Download { pub url: String, pub to: String, pub size: u64, pub sha256: String }

/// Модель на устройстве. Пути в files и downloads задаются только здесь, из интерфейса приходит лишь id.
#[derive(Clone, Deserialize, Default)]
#[serde(default)]
pub struct LocalModel {
    pub id: String,
    pub name: String,
    pub note: String,
    /// "speech" — распознавание речи, "llm" — остальные.
    pub kind: String,
    /// Для распознавания — то же, что в [transcribe].
    pub url: String,
    pub server: Vec<String>,
    pub command: Vec<String>,
    pub service: String,
    /// Файлы и папки модели: их показывают в размере и удаляют.
    pub files: Vec<String>,
    pub downloads: Vec<Download>,
    /// Команда после скачивания (например, установка окружения).
    pub setup: Vec<String>,
}

/// Локальный сервер модели, который нода умеет запускать. Команды задаются только в config.toml.
#[derive(Clone, Deserialize)]
pub struct Service {
    pub id: String,
    pub name: String,
    pub health: String,
    pub start: Vec<String>,
    pub stop: Vec<String>,
    /// Серверы одной группы не работают одновременно (например, делят видеокарту).
    #[serde(default)]
    pub group: String,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            port: 8090, bind: "127.0.0.1".into(), require_token_local: false, title: "MY_DIA".into(),
            data_dir: "data".into(), index_interval_secs: 10, chunk_chars: 1200, search_results: 20,
            context_chunks: 6, calendar_past_days: 30, calendar_ahead_days: 90, default_provider: "laptop".into(), history_messages: 20, tool_rounds: 6,
            max_tokens: 16000, llm_timeout_secs: 600, effort: "medium".into(), system_prompt: String::new(),
            summary_prompt: "Сделай конспект диалога в Markdown.".into(), max_upload_mb: 512, backups_keep: 5,
            embeddings: Default::default(), transcribe: Default::default(), vault: Default::default(), map: Default::default(),
            providers: Vec::new(), services: Vec::new(), gocryptfs: "gocryptfs".into(), disk_key: Vec::new(), lock_idle_mins: 60,
            sync_interval_mins: 0, sync_port: 8095, sync_public_urls: Vec::new(), sync_realtime_secs: 60, mesh: Default::default(), claude_bin: "claude".into(), enrich_prompt: String::new(), history_images: 4, image_max_side: 1600, max_images: 4, chat_max_files: 10, chat_max_file_mb: 200, expand_chars: 280, expand_words: 40, video_side: 720, video_kbps: 1200, file_chars: 40_000, local_models: Vec::new(),
        }
    }
}

#[derive(Clone, Deserialize)]
#[serde(default)]
pub struct Embeddings {
    pub url: String,
    pub model: String,
    pub batch: usize,
    pub query_prefix: String,
    /// Сервер из [[services]], который запускается, когда векторы просит другая нода.
    pub service: String,
}
impl Default for Embeddings {
    fn default() -> Self { Embeddings { url: String::new(), model: String::new(), batch: 16, query_prefix: String::new(), service: "embeddings".into() } }
}

#[derive(Clone, Deserialize)]
#[serde(default)]
pub struct Transcribe {
    pub url: String,
    pub command: Vec<String>,
    pub server: Vec<String>,
    /// Сервер из [[services]], который держит модель распознавания.
    pub service: String,
    /// Ожидаемое время загрузки модели, пока оно не измерено.
    pub load_estimate_secs: f32,
}
impl Default for Transcribe {
    fn default() -> Self { Transcribe { url: String::new(), command: Vec::new(), server: Vec::new(), service: "speech".into(), load_estimate_secs: 20.0 } }
}

#[derive(Clone, Deserialize)]
#[serde(default)]
pub struct MeshCfg {
    /// UDP-порт, на котором ноды роя находят друг друга в локальной сети.
    pub beacon_port: u16,
    pub beacon_secs: u64,
    /// Как часто перемерять пути до нод и обмениваться списками, секунды.
    pub probe_secs: u64,
    /// Сколько пересылок через другие ноды допускается.
    pub max_hops: u32,
    /// Сколько ждёт обратный канал от ноды за NAT, секунды.
    pub tunnel_wait_secs: u64,
    pub min_password: usize,
    /// По мобильной сети файлы крупнее стольких МБ не передаются: ждут Wi-Fi.
    pub mobile_max_mb: u64,
    /// Добавлять ли к адресам роя найденные на своих сетевых картах (в Docker они бесполезны).
    pub auto_addrs: bool,
    /// Сколько последних строк журнала держать в памяти.
    pub log_lines: usize,
}
impl Default for MeshCfg {
    fn default() -> Self {
        MeshCfg { beacon_port: 8096, beacon_secs: 5, probe_secs: 30, max_hops: 6, tunnel_wait_secs: 25, min_password: 10,
            mobile_max_mb: 50, auto_addrs: true, log_lines: 3000 }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct VaultCfg { pub autolock_secs: u64, pub reveal_secs: u64 }
impl Default for VaultCfg {
    fn default() -> Self { VaultCfg { autolock_secs: 120, reveal_secs: 15 } }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Provider {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub url: String,
    pub model: String,
    #[serde(default)]
    pub cloud: bool,
    /// Локальный сервер из [[services]], который запускается сам при обращении к модели.
    #[serde(default)]
    pub service: String,
    /// Модели и уровни рассуждений на выбор (Claude Code).
    #[serde(default)]
    pub models: Vec<String>,
    #[serde(default)]
    pub efforts: Vec<String>,
    /// Выбранная глубина рассуждений и, для модели другой ноды, выбранная там модель.
    #[serde(default)]
    pub effort: String,
    #[serde(default)]
    pub choice: String,
}

impl Provider {
    /// Применяет выбор из интерфейса. Свои модели — только из списков config.toml,
    /// выбор для другой ноды проверяет она сама.
    pub fn apply(&mut self, model: &str, effort: &str) {
        if self.kind == "peer" {
            (self.choice, self.effort) = (model.into(), effort.into());
            return;
        }
        if self.models.iter().any(|m| m == model) { self.model = model.into(); }
        if self.efforts.iter().any(|e| e == effort) { self.effort = effort.into(); }
    }
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub default_provider: Option<String>,
    pub providers: BTreeMap<String, Override>,
    /// Распознавание речи выключено пользователем.
    pub speech_off: bool,
    /// Выбранная модель распознавания из [[local_models]]; нет — как в [transcribe].
    pub speech_model: Option<String>,
    pub speech_remote: String, // «нода/модель» другого устройства; пусто — распознаём здесь
    /// База → модель эмбеддингов другой ноды ("peer:имя"). Нет записи — своя.
    pub base_engines: BTreeMap<String, String>,
    /// Режим синхронизации, выбранный в интерфейсе.
    pub sync: Option<crate::auto_sync::Plan>,
    /// Нода роя, чьи модели и базы предлагаются первыми. Нет — ближайшая.
    pub mesh_primary: Option<String>,
}

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Override { pub url: Option<String>, pub model: Option<String> }

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Secrets { pub token: String, pub keys: BTreeMap<String, String>,
    /// Хеш Argon2id пароля входа (когда диск шифровать нечем).
    pub lock_hash: String }

pub fn load() -> Config {
    let text = std::fs::read_to_string("config.toml").unwrap_or_default();
    toml::from_str(&text).unwrap_or_else(|e| {
        eprintln!("config.toml: {e} — использую значения по умолчанию");
        Config::default()
    })
}

/// Конфиг с учётом настроек из интерфейса.
pub fn effective(data: &Path) -> Config {
    let mut c = load();
    let s: Settings = read_json(&data.join("settings.json"));
    for p in &mut c.providers {
        if let Some(o) = s.providers.get(&p.id) {
            if let Some(u) = &o.url { p.url = u.clone(); }
            if let Some(m) = &o.model { p.model = m.clone(); }
        }
    }
    if let Some(d) = s.default_provider { c.default_provider = d; }
    c
}

pub fn read_json<T: Default + serde::de::DeserializeOwned>(path: &PathBuf) -> T {
    std::fs::read_to_string(path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

pub fn save_secrets(data: &Path, s: &Secrets) -> std::io::Result<()> {
    let path = data.join("secrets.json");
    write_atomic(&path, serde_json::to_string_pretty(s).unwrap_or_default().as_bytes())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

/// Токен доступа создаётся при первом запуске.
pub fn ensure_token(data: &Path) -> std::io::Result<String> {
    let path = data.join("secrets.json");
    if path.exists() {
        // Повреждённый файл не перезаписываем молча: в нём ключи API.
        let text = std::fs::read_to_string(&path)?;
        let mut s: Secrets = serde_json::from_str(&text).map_err(std::io::Error::other)?;
        if s.token.is_empty() { s.token = random_hex(24); save_secrets(data, &s)?; }
        return Ok(s.token);
    }
    let s = Secrets { token: random_hex(24), ..Default::default() };
    save_secrets(data, &s)?;
    Ok(s.token)
}
