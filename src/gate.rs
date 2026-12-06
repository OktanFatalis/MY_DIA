//! Вход по паролю там, где диск шифровать нечем (телефон: нет gocryptfs). Пароль хранится только как хеш Argon2id.
//! Пока вход закрыт, все запросы к данным получают «заперто», а фоновая работа (индекс, синхронизация) стоит.
use crate::{config::{self, Secrets}, util::{bad, ApiResult}, App};
use argon2::{password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString}, Argon2};
use std::{sync::atomic::Ordering, time::Duration};

const MIN: usize = 6;
/// Попытки идут по одной: перебор быстрее раза в секунду невозможен.
static ATTEMPTS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn secrets(app: &App) -> Secrets { config::read_json(&app.data.join("secrets.json")) }

pub fn enabled(app: &App) -> bool { !secrets(app).lock_hash.is_empty() }
pub fn closed(app: &App) -> bool { app.gate.load(Ordering::Relaxed) }

/// После запуска вход закрыт, если пароль задан.
pub fn reset(app: &App) { app.gate.store(enabled(app), Ordering::Relaxed); }

fn salt() -> ApiResult<SaltString> {
    let mut bytes = [0u8; 16];
    getrandom::getrandom(&mut bytes).map_err(|e| bad(e.to_string()))?;
    SaltString::encode_b64(&bytes).map_err(|e| bad(e.to_string()))
}

async fn verify(app: &App, password: &str) -> ApiResult<()> {
    let _one = ATTEMPTS.lock().await;
    let hash = secrets(app).lock_hash;
    let given = password.to_string();
    let ok = tokio::task::spawn_blocking(move || PasswordHash::new(&hash).is_ok_and(|h| Argon2::default().verify_password(given.as_bytes(), &h).is_ok())).await?;
    if !ok {
        tokio::time::sleep(Duration::from_millis(1000)).await;
        return Err(bad("неверный пароль"));
    }
    Ok(())
}

pub async fn unlock(app: &App, password: &str) -> ApiResult<()> {
    verify(app, password).await?;
    app.gate.store(false, Ordering::Relaxed);
    app.touch();
    Ok(())
}

pub fn lock(app: &App) { if enabled(app) { app.gate.store(true, Ordering::Relaxed); } }

pub async fn enable(app: &App, password: &str) -> ApiResult<()> {
    if password.chars().count() < MIN { return Err(bad(format!("пароль — не короче {MIN} символов"))); }
    if enabled(app) { return Err(bad("пароль уже задан")); }
    let given = password.to_string();
    let hash = tokio::task::spawn_blocking(move || -> ApiResult<String> {
        Argon2::default().hash_password(given.as_bytes(), &salt()?).map(|h| h.to_string()).map_err(|e| bad(e.to_string()))
    }).await??;
    let _lock = app.write_lock.lock().await;
    let mut s = secrets(app);
    s.lock_hash = hash;
    config::save_secrets(&app.data, &s)?;
    Ok(())
}

pub async fn disable(app: &App, password: &str) -> ApiResult<()> {
    verify(app, password).await?;
    let _lock = app.write_lock.lock().await;
    let mut s = secrets(app);
    s.lock_hash.clear();
    config::save_secrets(&app.data, &s)?;
    app.gate.store(false, Ordering::Relaxed);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hash_checks_the_password() {
        let hash = Argon2::default().hash_password(b"correct horse", &salt().unwrap()).unwrap().to_string();
        let parsed = PasswordHash::new(&hash).unwrap();
        assert!(Argon2::default().verify_password(b"correct horse", &parsed).is_ok());
        assert!(Argon2::default().verify_password(b"wrong", &parsed).is_err());
    }
}
