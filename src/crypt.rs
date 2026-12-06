//! Шифрование данных на диске через gocryptfs: data.enc/ хранит шифротекст (и имена файлов),
//! а data/ — это окно в расшифрованном виде, которое есть только пока данные открыты.
use crate::{config, gate, util::{bad, conflict, stamp, write_atomic, ApiError, ApiResult}, App};
use axum::{extract::State, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{path::{Path, PathBuf}, process::Stdio, sync::Arc, time::Duration};
use tokio::{io::AsyncWriteExt, process::Command};

fn sibling(data: &Path, suffix: &str) -> PathBuf {
    let mut s = data.components().collect::<PathBuf>().into_os_string();
    s.push(suffix);
    PathBuf::from(s)
}

pub fn cipher_dir(data: &Path) -> PathBuf { sibling(data, ".enc") }
/// Токен входа лежит снаружи: иначе запертую ноду нельзя открыть с другого устройства.
pub fn token_file(data: &Path) -> PathBuf { sibling(data, ".token") }
pub fn encrypted(data: &Path) -> bool { cipher_dir(data).join("gocryptfs.conf").exists() }
pub fn locked(data: &Path) -> bool { encrypted(data) && !mounted(data) }

fn unescape(s: &str) -> String { s.replace("\\040", " ").replace("\\011", "\t").replace("\\012", "\n").replace("\\134", "\\") }

pub fn mounted(data: &Path) -> bool {
    let Ok(abs) = std::path::absolute(data) else { return false };
    let abs = match (abs.parent().and_then(|p| p.canonicalize().ok()), abs.file_name()) {
        (Some(p), Some(n)) => p.join(n),
        _ => abs,
    };
    let table = std::fs::read_to_string("/proc/self/mounts").unwrap_or_default();
    table.lines().any(|l| {
        let f: Vec<&str> = l.split(' ').collect();
        f.len() > 2 && f[2] == "fuse.gocryptfs" && Path::new(&unescape(f[1])) == abs
    })
}

fn program(name: &str) -> PathBuf {
    let local = std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/bin").join(name));
    let in_path = std::env::var_os("PATH").is_some_and(|p| std::env::split_paths(&p).any(|d| d.join(name).is_file()));
    match local { Some(l) if !in_path && !name.contains('/') && l.is_file() => l, _ => PathBuf::from(name) }
}

fn gocryptfs() -> PathBuf { program(&config::load().gocryptfs) }
fn xray() -> PathBuf {
    let g = gocryptfs();
    let side = g.with_file_name("gocryptfs-xray");
    if side.is_file() { side } else { program("gocryptfs-xray") }
}

pub fn available() -> bool {
    std::process::Command::new(gocryptfs()).arg("-version").stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s| s.success())
}

/// Пароль передаётся только через stdin — в списке процессов его не видно.
async fn run(bin: PathBuf, args: &[&std::ffi::OsStr], password: &str) -> ApiResult<String> {
    let mut child = Command::new(&bin).args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped())
        .kill_on_drop(true).spawn().map_err(|e| bad(format!("не запускается {}: {e}. Установите: sudo apt install gocryptfs", bin.display())))?;
    if let Some(mut input) = child.stdin.take() { input.write_all(format!("{password}\n").as_bytes()).await?; }
    let out = tokio::time::timeout(Duration::from_secs(90), child.wait_with_output()).await.map_err(|_| bad("gocryptfs не отвечает"))??;
    if out.status.code() == Some(12) { return Err(bad("неверный пароль")); }
    if !out.status.success() { return Err(bad(format!("gocryptfs: {}", String::from_utf8_lossy(&out.stderr).trim()))); }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

async fn mount(data: &Path, password: &str) -> ApiResult<()> {
    std::fs::create_dir_all(data)?;
    if std::fs::read_dir(data)?.next().is_some() {
        return Err(conflict(format!("папка {} не пуста — перенесите из неё файлы и повторите", data.display())));
    }
    run(gocryptfs(), &["-q".as_ref(), cipher_dir(data).as_os_str(), data.as_os_str()], password).await?;
    if !mounted(data) { return Err(bad("папка не смонтировалась")); }
    Ok(())
}

async fn unmount(data: &Path) -> ApiResult<()> {
    for attempt in 0..5 {
        // Последняя попытка «ленивая»: отключит папку, когда программы закроют файлы.
        let flag = if attempt < 4 { "-u" } else { "-uz" };
        let ok = Command::new("fusermount3").arg(flag).arg(data).status().await.is_ok_and(|s| s.success())
            || Command::new("fusermount").arg(flag).arg(data).status().await.is_ok_and(|s| s.success());
        if ok && !mounted(data) { return Ok(()); }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    Err(bad("не удалось запереть: закройте программы, открывшие файлы из папки данных"))
}

/// Копирует дерево и сверяет каждый файл побайтно — только после этого можно удалять оригинал.
fn copy_verified(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for item in std::fs::read_dir(from)? {
        let item = item?;
        let (src, dst, kind) = (item.path(), to.join(item.file_name()), item.file_type()?);
        if kind.is_dir() { copy_verified(&src, &dst)?; }
        #[cfg(unix)]
        if kind.is_symlink() { std::os::unix::fs::symlink(std::fs::read_link(&src)?, &dst)?; }
        if kind.is_file() {
            std::fs::copy(&src, &dst)?;
            if !same_content(&src, &dst)? { return Err(std::io::Error::other(format!("копия не совпала: {}", src.display()))); }
        }
    }
    Ok(())
}

fn same_content(a: &Path, b: &Path) -> std::io::Result<bool> {
    use std::io::Read;
    if std::fs::metadata(a)?.len() != std::fs::metadata(b)?.len() { return Ok(false); }
    let (mut a, mut b) = (std::fs::File::open(a)?, std::fs::File::open(b)?);
    let (mut x, mut y) = (vec![0u8; 65536], vec![0u8; 65536]);
    loop {
        let n = a.read(&mut x)?;
        if n == 0 { return Ok(true); }
        b.read_exact(&mut y[..n])?;
        if x[..n] != y[..n] { return Ok(false); }
    }
}

/// Ждёт, пока закончатся все запросы, и не пускает новые.
async fn exclusive(app: &App) -> ApiResult<tokio::sync::RwLockWriteGuard<'_, ()>> {
    tokio::time::timeout(Duration::from_secs(30), app.session.write()).await
        .map_err(|_| conflict("идут другие запросы (например, отвечает модель) — повторите позже"))
}

pub async fn lock(app: &App) -> ApiResult<()> {
    let _all = exclusive(app).await?;
    if !encrypted(&app.data) || !mounted(&app.data) { return Ok(()); }
    app.close_db();
    let result = unmount(&app.data).await;
    if result.is_err() { app.open_data()?; }
    result
}

pub async fn status(State(app): State<Arc<App>>) -> Json<Value> {
    let full = std::path::absolute(&app.data).unwrap_or_else(|_| app.data.clone());
    let password = gate::enabled(&app);
    Json(json!({ "available": available(), "encrypted": encrypted(&app.data), "password": password,
        "locked": locked(&app.data) || gate::closed(&app), "folder": full, "cipher": cipher_dir(&full),
        "cipher_name": "AES-256-GCM (содержимое), AES-256-EME (имена), ключ из пароля через scrypt; гибридный постквантовый TLS между нодами" }))
}

#[derive(Deserialize)]
pub struct Request { action: String, #[serde(default)] password: String }

pub async fn action(State(app): State<Arc<App>>, Json(r): Json<Request>) -> ApiResult<Json<Value>> {
    if r.password.contains(['\n', '\r']) { return Err(bad("пароль не должен содержать переносов строки")); }
    match r.action.as_str() {
        "lock" if gate::enabled(&app) => gate::lock(&app),
        "lock" => lock(&app).await?,
        "unlock" if gate::closed(&app) => gate::unlock(&app, &r.password).await?,
        "gate_enable" => gate::enable(&app, &r.password).await?,
        "gate_disable" => gate::disable(&app, &r.password).await?,
        "unlock" => {
            let _all = exclusive(&app).await?;
            if locked(&app.data) {
                mount(&app.data, &r.password).await?;
                app.open_data()?;
                app.touch();
                if crate::config::read_json::<config::Secrets>(&app.data.join("secrets.json")).sharing {
                    if let Err(e) = crate::pair::listen(&app).await { eprintln!("{}", e.1); }
                }
            }
        }
        "enable" => return Ok(Json(json!({ "recovery": enable(&app, &r.password).await? }))),
        "disable" => disable(&app, &r.password).await?,
        _ => return Err(bad("неизвестное действие")),
    }
    app.reindex.notify_one();
    Ok(Json(json!({ "ok": true })))
}

async fn enable(app: &App, password: &str) -> ApiResult<String> {
    if password.chars().count() < 10 { return Err(bad("пароль — не короче 10 символов")); }
    let _all = exclusive(app).await?;
    let (data, cipher) = (app.data.clone(), cipher_dir(&app.data));
    if cipher.exists() { return Err(conflict(format!("папка {} уже существует", cipher.display()))); }
    if !available() { return Err(bad("gocryptfs не установлен: sudo apt install gocryptfs")); }
    let secrets: config::Secrets = config::read_json(&data.join("secrets.json"));
    std::fs::create_dir(&cipher)?;
    let prepared: ApiResult<String> = async {
        run(gocryptfs(), &["-init".as_ref(), "-q".as_ref(), cipher.as_os_str()], password).await?;
        let key = run(xray(), &["-dumpmasterkey".as_ref(), cipher.join("gocryptfs.conf").as_os_str()], password).await?;
        write_private(&token_file(&data), &secrets.token)?;
        Ok(key.trim().to_string())
    }.await;
    let key = match prepared { Ok(k) => k, Err(e) => { let _ = std::fs::remove_dir_all(&cipher); return Err(e); } };

    app.close_db();
    let plain = sibling(&data, &format!(".plain-{}", stamp()));
    let moved: ApiResult<()> = async {
        std::fs::rename(&data, &plain)?;
        mount(&data, password).await?;
        let (from, to) = (plain.clone(), data.clone());
        tokio::task::spawn_blocking(move || copy_verified(&from, &to)).await??;
        Ok(())
    }.await;
    if let Err(ApiError(code, e)) = moved {
        // Откат: исходные файлы не тронуты.
        if mounted(&data) { unmount(&data).await?; }
        if plain.exists() { let _ = std::fs::remove_dir(&data); std::fs::rename(&plain, &data)?; }
        let _ = std::fs::remove_dir_all(&cipher);
        let _ = std::fs::remove_file(token_file(&data));
        app.open_data()?;
        return Err(ApiError(code, e));
    }
    app.open_data()?;
    app.touch();
    std::fs::remove_dir_all(&plain)?;
    Ok(key)
}

/// Обратно в открытые файлы. Зашифрованная копия не удаляется, а переименовывается.
async fn disable(app: &App, password: &str) -> ApiResult<()> {
    let _all = exclusive(app).await?;
    let data = app.data.clone();
    if !encrypted(&data) { return Err(bad("шифрование не включено")); }
    run(xray(), &["-dumpmasterkey".as_ref(), cipher_dir(&data).join("gocryptfs.conf").as_os_str()], password).await?;
    if !mounted(&data) { mount(&data, password).await?; app.open_data()?; }
    app.close_db();
    let plain = sibling(&data, &format!(".plain-{}", stamp()));
    let (from, to) = (data.clone(), plain.clone());
    let copied = tokio::task::spawn_blocking(move || copy_verified(&from, &to)).await?;
    if let Err(e) = copied { app.open_data()?; return Err(e.into()); }
    if let Err(e) = unmount(&data).await { app.open_data()?; return Err(e); }
    std::fs::remove_dir(&data)?;
    std::fs::rename(&plain, &data)?;
    std::fs::rename(cipher_dir(&data), sibling(&data, &format!(".enc.old-{}", stamp())))?;
    let _ = std::fs::remove_file(token_file(&data));
    app.open_data()?;
    Ok(())
}

fn write_private(path: &Path, text: &str) -> std::io::Result<()> {
    write_atomic(path, text.as_bytes())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

/// Запирает данные после долгого простоя.
pub async fn auto_lock(app: Arc<App>) {
    loop {
        tokio::time::sleep(Duration::from_secs(30)).await;
        let minutes = config::load().lock_idle_mins;
        if minutes > 0 && app.idle() > Duration::from_secs(minutes * 60) {
            if encrypted(&app.data) && mounted(&app.data) {
                if let Err(e) = lock(&app).await { eprintln!("автозапирание: {}", e.1); }
            } else { gate::lock(&app); }
        }
    }
}
