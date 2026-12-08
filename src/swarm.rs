//! Рой нод: общий ключ из пароля хранилища, имя и номер этой ноды, знакомство «свой — чужой».
//! Пароль не хранится и не передаётся: из него Argon2id выводит ключ роя, а из ключа — токен запросов и подписи.
use crate::{config, tls, util::{bad, random_hex, write_atomic, ApiResult}, App};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{path::{Path, PathBuf}, sync::OnceLock, time::Duration};

/// Цена вывода ключа одинакова на всех нодах, иначе один пароль дал бы разные ключи. Поэтому не в config.toml.
const KDF_MEMORY_KIB: u32 = 65536;
const KDF_PASSES: u32 = 3;
const SALT: &[u8] = b"mydia-swarm-v1";

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Swarm {
    /// Ключ роя (32 байта, hex). Равнозначен паролю: файл лежит в данных и закрывается вместе с ними.
    pub key: String,
    /// Номер этой ноды в рое.
    pub node: String,
    pub name: String,
}

fn path(data: &Path) -> PathBuf { data.join("swarm.json") }

pub fn load(app: &App) -> Option<Swarm> {
    let s: Swarm = config::read_json(&path(&app.data));
    (s.key.len() == 64 && !s.node.is_empty()).then_some(s)
}

pub fn save(data: &Path, s: &Swarm) -> std::io::Result<()> {
    let file = path(data);
    write_atomic(&file, serde_json::to_string_pretty(s).unwrap_or_default().as_bytes())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

pub fn forget(data: &Path) { let _ = std::fs::remove_file(path(data)); }

pub fn hex(bytes: &[u8]) -> String { bytes.iter().map(|b| format!("{b:02x}")).collect() }

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len() / 2).filter_map(|i| u8::from_str_radix(s.get(i * 2..i * 2 + 2)?, 16).ok()).collect()
}

/// HMAC-SHA256 (RFC 2104).
pub fn hmac(key: &[u8], msg: &[u8]) -> [u8; 32] {
    let mut k = [0u8; 64];
    if key.len() > 64 { k[..32].copy_from_slice(&Sha256::digest(key)); } else { k[..key.len()].copy_from_slice(key); }
    let mut inner = Sha256::new();
    inner.update(k.map(|b| b ^ 0x36));
    inner.update(msg);
    let mut outer = Sha256::new();
    outer.update(k.map(|b| b ^ 0x5c));
    outer.update(inner.finalize());
    outer.finalize().into()
}

impl Swarm {
    pub fn sign(&self, parts: &[&str]) -> String { hex(&hmac(&unhex(&self.key), parts.join("\n").as_bytes())) }
    /// Токен запросов между нодами роя.
    pub fn token(&self) -> String { self.sign(&["token"]) }
}

/// Ключ роя из пароля. Долго (около секунды) — нарочно: перебор паролей так же дорог.
pub async fn derive(password: &str) -> ApiResult<String> {
    let min = config::load().mesh.min_password;
    if password.chars().count() < min { return Err(bad(format!("пароль хранилища — не короче {min} символов"))); }
    let given = password.to_string();
    tokio::task::spawn_blocking(move || {
        use argon2::{Algorithm, Argon2, Params, Version};
        let params = Params::new(KDF_MEMORY_KIB, KDF_PASSES, 1, Some(32)).map_err(|e| bad(e.to_string()))?;
        let mut out = [0u8; 32];
        Argon2::new(Algorithm::Argon2id, Version::V0x13, params).hash_password_into(given.as_bytes(), SALT, &mut out).map_err(|e| bad(e.to_string()))?;
        Ok(hex(&out))
    }).await?
}

/// Название устройства по умолчанию.
pub fn default_name() -> String {
    if let Ok(n) = std::env::var("MYDIA_NAME") { if !n.trim().is_empty() { return n.trim().to_string(); } }
    let host = std::fs::read_to_string("/proc/sys/kernel/hostname").unwrap_or_default().trim().to_string();
    if host.is_empty() || host == "localhost" { "Телефон".into() } else { host }
}

pub fn new_swarm(key: String, name: &str) -> Swarm {
    let name = if name.trim().is_empty() { default_name() } else { name.trim().chars().take(40).collect() };
    Swarm { key, node: random_hex(8), name }
}

/// Предлагаемый пароль: 20 знаков без похожих букв, примерно 100 бит.
pub fn suggest() -> String {
    const ABC: &[u8] = b"abcdefghjkmnpqrstuvwxyz23456789";
    let raw = random_hex(20);
    let chars: Vec<char> = unhex(&raw).iter().map(|b| ABC[*b as usize % ABC.len()] as char).collect();
    chars.chunks(5).map(|c| c.iter().collect::<String>()).collect::<Vec<_>>().join("-")
}

// --- знакомство ---

/// Клиент для первого знакомства: принимает любой сертификат и сообщает его отпечаток.
fn probe() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| reqwest::Client::builder().use_preconfigured_tls(tls::probe_config()).tls_info(true)
        .redirect(reqwest::redirect::Policy::none()).build().expect("клиент знакомства"))
}

#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
pub struct Hello { pub node: String, pub name: String, pub proof: String }

/// Ответ на знакомство: доказательство знания ключа, привязанное к нашему сертификату и к случайному числу спросившего.
pub fn answer(app: &App, nonce: &str) -> ApiResult<Hello> {
    let s = load(app).ok_or_else(|| bad("нода не в рое"))?;
    if nonce.len() < 16 || nonce.len() > 128 { return Err(bad("неверный запрос")); }
    let fp = tls::own_fingerprint(&app.data)?;
    Ok(Hello { proof: s.sign(&["hello", nonce, &fp]), node: s.node, name: s.name })
}

/// Знакомится с нодой по адресу: возвращает её ответ и отпечаток сертификата, если она знает тот же ключ.
pub async fn hello(s: &Swarm, url: &str) -> Result<(Hello, String), String> {
    let nonce = random_hex(16);
    let res = probe().get(format!("{url}/api/mesh/hello")).query(&[("nonce", &nonce)]).timeout(Duration::from_secs(4)).send().await
        .map_err(|e| format!("{url}: {}", crate::mesh_net::why(&e)))?;
    let fp = res.extensions().get::<reqwest::tls::TlsInfo>().and_then(|t| t.peer_certificate()).map(tls::fingerprint)
        .ok_or_else(|| format!("{url}: нет сертификата"))?;
    if !res.status().is_success() { return Err(format!("{url}: ответ {}", res.status())); }
    let h: Hello = res.json().await.map_err(|e| format!("{url}: {}", crate::mesh_net::why(&e)))?;
    if h.node == s.node { return Err(format!("{url}: это эта же нода")); }
    if !crate::auth::same(&h.proof, &s.sign(&["hello", &nonce, &fp])) { return Err(format!("{url}: у ноды другой пароль хранилища")); }
    Ok((h, fp))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hmac_matches_rfc4231() {
        assert_eq!(hex(&hmac(b"Jefe", b"what do ya want for nothing?")), "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
    }

    #[tokio::test]
    async fn same_password_same_key() {
        let a = derive("correct horse battery").await.unwrap();
        assert_eq!(a, derive("correct horse battery").await.unwrap());
        assert_ne!(a, derive("correct horse batterz").await.unwrap());
        assert!(derive("short").await.is_err());
        let s = new_swarm(a, "x");
        assert_eq!(s.token().len(), 64);
        assert_eq!(suggest().len(), 23);
    }
}
