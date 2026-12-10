//! Пространства: у каждого своя папка данных (заметки, чаты, файлы, рой) и, при желании, свои логин и пароль.
//! Нода работает с одним пространством; при смене она перезапускает себя на другой папке.
//! Список лежит рядом с основной папкой данных (data.spaces/), поэтому читается и пока та заперта.
use crate::{config::{self, Secrets}, crypt, gate, util::{bad, random_hex, write_atomic, ApiResult}, App};
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{path::{Path, PathBuf}, sync::{atomic::Ordering, Arc, OnceLock}, time::Duration};

/// Основное пространство (прежняя папка данных) имеет пустой идентификатор.
const MAIN: &str = "";

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Space { pub id: String, pub name: String, pub login: String, pub hash: String,
    /// Когда задали логин и пароль: более новые перенимаются остальными устройствами роя.
    pub changed: i64,
    /// Это устройство открыли по QR: пароль на нём не спрашивается (у остальных своё).
    pub trusted: bool }

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Registry { active: String, spaces: Vec<Space> }

static ROOT: OnceLock<PathBuf> = OnceLock::new();

fn root() -> &'static Path { ROOT.get().map_or(Path::new("data"), PathBuf::as_path) }

fn folder() -> PathBuf { folder_for(root()) }

/// Папка списка и дополнительных пространств рядом с основной папкой данных.
pub fn folder_for(main_data: &Path) -> PathBuf {
    if let Some(dir) = std::env::var_os("MYDIA_SPACES") { return PathBuf::from(dir); }
    let mut s = main_data.components().collect::<PathBuf>().into_os_string();
    s.push(".spaces");
    PathBuf::from(s)
}

fn registry() -> Registry {
    let mut r: Registry = config::read_json(&folder().join("spaces.json"));
    if !r.spaces.iter().any(|s| s.id == MAIN) { r.spaces.insert(0, Space { name: "Основное".into(), ..Default::default() }); }
    r
}

fn save(r: &Registry) -> ApiResult<()> {
    std::fs::create_dir_all(folder())?;
    let file = folder().join("spaces.json");
    write_atomic(&file, serde_json::to_string_pretty(r)?.as_bytes())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

fn data_of(id: &str) -> PathBuf { if id == MAIN { root().to_path_buf() } else { folder().join(id) } }

/// Папка данных выбранного пространства. Вызывается один раз при запуске.
pub fn start(main_data: PathBuf) -> PathBuf {
    let _ = ROOT.set(main_data);
    let r = registry();
    if r.spaces.iter().any(|s| s.id == r.active) { data_of(&r.active) } else { root().to_path_buf() }
}

pub fn in_main() -> bool { let r = registry(); r.active == MAIN || !r.spaces.iter().any(|s| s.id == r.active) }

fn current() -> Space {
    let r = registry();
    r.spaces.iter().find(|s| s.id == r.active).unwrap_or(&r.spaces[0]).clone()
}

pub fn current_name() -> String { current().name }

/// Только что вошли в это пространство перед перезапуском: второй раз пароль не спрашиваем.
pub fn resume(app: &App) {
    let Ok(id) = std::env::var("MYDIA_UNLOCKED") else { return };
    std::env::remove_var("MYDIA_UNLOCKED");
    if id == current().id { app.gate.store(false, Ordering::Relaxed); }
}

/// Хеш пароля пространства: из списка или (пароль задан в «Режиме хранения») из его настроек.
fn hash_of(s: &Space) -> String {
    if !s.hash.is_empty() { return s.hash.clone(); }
    config::read_json::<Secrets>(&data_of(&s.id).join("secrets.json")).lock_hash
}

/// Пароль текущего пространства — например, чтобы открыть терминал этого компьютера с телефона.
pub async fn password_ok(password: &str) -> ApiResult<()> {
    let hash = hash_of(&current());
    if hash.is_empty() { return Err(bad("на том устройстве не задан пароль пространства")); }
    gate::check(hash, password).await
}

fn restart(app: Arc<App>, id: String) {
    tokio::spawn(async move {
        // Сначала уходит ответ на запрос.
        tokio::time::sleep(Duration::from_millis(400)).await;
        app.asr.lock().await.take();
        if let Err(e) = crypt::lock(&app).await { crate::log!("spaces", "не удалось запереть прежнее пространство: {}", e.1); }
        app.close_db();
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            let exe = std::env::current_exe().ok().filter(|p| p.exists()).unwrap_or_else(|| "/proc/self/exe".into());
            let error = std::process::Command::new(exe).args(std::env::args_os().skip(1)).env("MYDIA_UNLOCKED", id).exec();
            eprintln!("перезапуск не удался: {error}");
        }
        std::process::exit(1);
    });
}

fn switch(app: &Arc<App>, id: &str) -> ApiResult<()> {
    let mut r = registry();
    r.active = id.to_string();
    save(&r)?;
    restart(app.clone(), id.to_string());
    Ok(())
}

/// Вход в пространство по логину и паролю. id = None — ищем пространство по логину.
pub async fn enter(app: &Arc<App>, id: Option<&str>, login: &str, password: &str) -> ApiResult<()> {
    let r = registry();
    let login = login.trim();
    let target = match id {
        Some(id) => r.spaces.iter().find(|s| s.id == id),
        None => r.spaces.iter().filter(|s| !s.login.is_empty() && s.login == login).max_by_key(|s| s.id == r.active),
    };
    let Some(target) = target.cloned() else {
        tokio::time::sleep(Duration::from_millis(1000)).await;
        return Err(bad("неверный логин или пароль"));
    };
    let hash = hash_of(&target);
    if !hash.is_empty() {
        let wrong = !target.login.is_empty() && target.login != login;
        // Пароль проверяется и при неверном логине: по времени ответа их не различить.
        if gate::check(hash, password).await.is_err() || wrong { return Err(bad("неверный логин или пароль")); }
    }
    if target.id == current().id {
        app.gate.store(false, Ordering::Relaxed);
        app.touch();
        return Ok(());
    }
    switch(app, &target.id)
}

fn checked(login: &str, password: &str) -> ApiResult<String> {
    let login = login.trim();
    if login.is_empty() || login.chars().count() > 40 { return Err(bad("логин — от 1 до 40 знаков")); }
    if password.chars().count() < 6 { return Err(bad("пароль — не короче 6 символов")); }
    Ok(login.to_string())
}

async fn create(app: &Arc<App>, name: &str, login: &str, password: &str) -> ApiResult<String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 40 { return Err(bad("название — от 1 до 40 знаков")); }
    let login = checked(login, password)?;
    let mut r = registry();
    if r.spaces.iter().any(|s| s.name == name) { return Err(bad("пространство с таким названием уже есть")); }
    let id = random_hex(8);
    let hash = gate::make_hash(password).await?;
    let dir = data_of(&id);
    std::fs::create_dir_all(&dir)?;
    // Токен ноды и ключи локальных серверов моделей общие для устройства: приложение на телефоне знает только их.
    let mine: Secrets = config::read_json(&app.data.join("secrets.json"));
    let token = if mine.token.is_empty() { std::fs::read_to_string(crypt::token_file(&app.data)).unwrap_or_default().trim().to_string() } else { mine.token };
    let keys = mine.keys.into_iter().filter(|(k, _)| k == "phone" || k == "embeddings").collect();
    config::save_secrets(&dir, &Secrets { token, keys, lock_hash: hash.clone() })?;
    r.spaces.push(Space { id: id.clone(), name: name.into(), login, hash, changed: crate::mesh::now(), trusted: false });
    save(&r)?;
    switch(app, &id)?;
    Ok(id)
}

/// Логин и пароль нынешнего пространства (или их смена).
async fn credentials(app: &App, login: &str, password: &str, old: &str) -> ApiResult<()> {
    if app.open_session().await.is_none() { return Err(bad("сначала войдите в пространство")); }
    if crypt::password_locked(&app.data) { return Err(bad("это пространство зашифровано на диске и открывается паролем шифрования")); }
    let login = checked(login, password)?;
    let mut r = registry();
    let id = current().id;
    let space = r.spaces.iter_mut().find(|s| s.id == id).ok_or_else(|| bad("нет такого пространства"))?;
    let before = hash_of(space);
    if !before.is_empty() { gate::check(before, old).await?; }
    space.login = login;
    space.hash = gate::make_hash(password).await?;
    space.changed = crate::mesh::now();
    let hash = space.hash.clone();
    save(&r)?;
    let _lock = app.write_lock.lock().await;
    let mut s: Secrets = config::read_json(&app.data.join("secrets.json"));
    s.lock_hash = hash;
    config::save_secrets(&app.data, &s)?;
    Ok(())
}

pub fn trusted() -> bool { current().trusted }

/// Открывать это устройство без пароля (или снова спрашивать).
pub fn trust(app: &App, on: bool) -> ApiResult<()> {
    let mut r = registry();
    let id = current().id;
    for s in r.spaces.iter_mut().filter(|s| s.id == id) { s.trusted = on; }
    save(&r)?;
    if on { app.gate.store(false, Ordering::Relaxed); }
    Ok(())
}

/// Порт роя: логин и хеш пароля открытого пространства — только своим (по ключу роя).
pub async fn shared() -> Json<Space> { Json(current()) }

/// Перенимает у ноды роя более свежие логин и пароль этого пространства.
pub async fn pull(app: &App, url: &str, token: &str) {
    let Ok(res) = app.http.get(format!("{url}/api/sync/space")).bearer_auth(token).timeout(Duration::from_secs(4)).send().await else { return };
    let Ok(theirs) = res.json::<Space>().await else { return };
    if let Err(e) = adopt(app, theirs).await { crate::log!("spaces", "не удалось перенять пароль: {}", e.1); }
}

async fn adopt(app: &App, theirs: Space) -> ApiResult<()> {
    let _lock = app.write_lock.lock().await;
    let mut r = registry();
    let id = current().id;
    let Some(mine) = r.spaces.iter_mut().find(|s| s.id == id) else { return Ok(()) };
    if theirs.changed <= mine.changed || crypt::password_locked(&app.data) { return Ok(()); }
    (mine.login, mine.hash, mine.changed) = (theirs.login, theirs.hash.clone(), theirs.changed);
    save(&r)?;
    let mut s: Secrets = config::read_json(&app.data.join("secrets.json"));
    s.lock_hash = theirs.hash;
    config::save_secrets(&app.data, &s)?;
    crate::log!("spaces", "логин и пароль пространства получены от другой ноды");
    Ok(())
}

pub fn any_login() -> bool { registry().spaces.iter().any(|s| !s.login.is_empty()) }

pub async fn list(State(app): State<Arc<App>>) -> Json<Value> {
    let active = current();
    let spaces: Vec<Value> = registry().spaces.iter().map(|s| json!({ "id": s.id, "name": s.name,
        "login": !s.login.is_empty(), "password": !hash_of(s).is_empty() || crypt::password_locked(&data_of(&s.id)), "encrypted": crypt::password_locked(&data_of(&s.id)) })).collect();
    Json(json!({ "active": active.id, "spaces": spaces, "login": !active.login.is_empty(), "trusted": active.trusted, "locked": crypt::locked(&app.data) || gate::closed(&app) }))
}

#[derive(Deserialize)]
pub struct Action { action: String, #[serde(default)] id: String, #[serde(default)] name: String, #[serde(default)] login: String,
    #[serde(default)] password: String, #[serde(default)] old: String }

pub async fn action(State(app): State<Arc<App>>, Json(a): Json<Action>) -> ApiResult<Json<Value>> {
    let id = match a.action.as_str() {
        "create" => create(&app, &a.name, &a.login, &a.password).await?,
        "open" => { enter(&app, Some(&a.id), &a.login, &a.password).await?; a.id }
        "credentials" => { credentials(&app, &a.login, &a.password, &a.old).await?; current().id }
        "ask-password" => {
            if app.open_session().await.is_none() { return Err(bad("сначала войдите в пространство")); }
            trust(&app, false)?;
            current().id
        }
        _ => return Err(bad("неизвестное действие")),
    };
    Ok(Json(json!({ "id": id })))
}
