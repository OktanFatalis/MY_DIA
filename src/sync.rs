//! Синхронизация файлов двух нод (трёхстороннее сравнение с прошлым состоянием).
//! Правки с обеих сторон не теряются: чужая версия сохраняется рядом как «конфликт».
//! Сейф не синхронизируется. Канал — обычный http: используйте внутри WireGuard или домашней сети.
use crate::{auto_sync, config::{self, Secrets}, sync_state::{self, progress, Last, Progress}, util::{bad, conflict, stamp, write_atomic, ApiError, ApiResult}, vault, App};
use axum::{body::Bytes, extract::{Query, State}, http::StatusCode, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::{BTreeMap, BTreeSet}, path::Path, sync::Arc, time::Duration};

/// путь -> sha256
pub type Manifest = BTreeMap<String, String>;

fn hash(data: &[u8]) -> String { Sha256::digest(data).iter().map(|b| format!("{b:02x}")).collect() }
fn file_hash(path: &Path) -> Option<String> { std::fs::read(path).ok().map(|d| hash(&d)) }

type Seen = std::collections::HashMap<std::path::PathBuf, (i64, u64, String)>;
/// Хеши неизменившихся файлов (то же время и размер) не пересчитываются: частая синхронизация не греет устройство.
static SEEN: std::sync::LazyLock<std::sync::Mutex<Seen>> = std::sync::LazyLock::new(Default::default);

pub fn manifest(root: &Path) -> std::io::Result<Manifest> {
    let mut out = Manifest::new();
    // Если файл не читается, лучше прервать синхронизацию, чем принять его за удалённый.
    for e in vault::list(root).into_iter().filter(|e| !e.dir) {
        let full = root.join(&e.path);
        let known = SEEN.lock().unwrap_or_else(|x| x.into_inner()).get(&full).filter(|k| (k.0, k.1) == (e.mtime, e.size)).map(|k| k.2.clone());
        let sum = match known {
            Some(s) => s,
            None => {
                let s = hash(&std::fs::read(&full)?);
                SEEN.lock().unwrap_or_else(|x| x.into_inner()).insert(full, (e.mtime, e.size, s.clone()));
                s
            }
        };
        out.insert(e.path.clone(), sum);
    }
    Ok(out)
}

#[derive(Debug, PartialEq)]
pub enum Step { Push, Pull, DeleteRemote, DeleteLocal, Conflict, Agree }

pub fn plan(local: &Manifest, remote: &Manifest, base: &Manifest) -> Vec<(String, Step)> {
    let all: BTreeSet<&String> = local.keys().chain(remote.keys()).chain(base.keys()).collect();
    all.into_iter().map(|path| {
        let (l, r, b) = (local.get(path), remote.get(path), base.get(path));
        let step = if l == r { Step::Agree }
            else if r == b { if l.is_some() { Step::Push } else { Step::DeleteRemote } }
            else if l == b { if r.is_some() { Step::Pull } else { Step::DeleteLocal } }
            // Изменено с обеих сторон: правка важнее удаления.
            else if r.is_none() { Step::Push }
            else if l.is_none() { Step::Pull }
            else { Step::Conflict };
        (path.clone(), step)
    }).collect()
}

fn conflict_path(path: &str) -> String {
    let (dir, name) = path.rsplit_once('/').unwrap_or(("notes", path));
    let (stem, ext) = name.rsplit_once('.').map_or((name, String::new()), |(s, e)| (s, format!(".{e}")));
    let stem: String = stem.chars().take(60).collect();
    format!("{dir}/{stem} (конфликт {}){ext}", stamp())
}

// --- сторона, к которой подключаются ---

pub async fn get_manifest(State(app): State<Arc<App>>) -> ApiResult<Json<Manifest>> {
    let root = app.vault();
    Ok(Json(tokio::task::spawn_blocking(move || manifest(&root)).await??))
}

#[derive(Deserialize)]
pub struct Target { path: String, #[serde(default)] expect: String }

/// Меняем файл, только если он всё ещё такой, каким его видела другая сторона ("" — файла нет).
fn check(full: &Path, expect: &str) -> ApiResult<()> {
    if file_hash(full).unwrap_or_default() != expect { return Err(conflict("файл изменился во время синхронизации")); }
    Ok(())
}

pub async fn put_file(State(app): State<Arc<App>>, Query(t): Query<Target>, body: Bytes) -> ApiResult<Json<Value>> {
    let full = vault::resolve(&app.vault(), &t.path)?;
    if !t.path.contains('/') { return Err(bad("нужен файл")); }
    let _lock = app.write_lock.lock().await;
    check(&full, &t.expect)?;
    write_atomic(&full, &body)?;
    app.reindex.notify_one();
    Ok(Json(json!({ "ok": true })))
}

pub async fn delete_file(State(app): State<Arc<App>>, Query(t): Query<Target>) -> ApiResult<Json<Value>> {
    let full = vault::resolve(&app.vault(), &t.path)?;
    if !t.path.contains('/') { return Err(bad("нужен файл")); }
    let _lock = app.write_lock.lock().await;
    check(&full, &t.expect)?;
    vault::to_trash(&app.data, &full)?;
    app.reindex.notify_one();
    Ok(Json(json!({ "ok": true })))
}

// --- сторона, которая начинает ---

pub(crate) struct Peer<'a> { pub(crate) app: &'a App, pub(crate) url: String, pub(crate) token: String }

impl Peer<'_> {
    pub(crate) fn request(&self, method: reqwest::Method, route: &str, query: &[(&str, &str)]) -> reqwest::RequestBuilder {
        self.app.http.request(method, format!("{}{route}", self.url)).query(query)
            .bearer_auth(&self.token).header("x-mydia", "1").timeout(Duration::from_secs(600))
    }
    pub(crate) async fn send(&self, builder: reqwest::RequestBuilder) -> ApiResult<reqwest::Response> {
        let res = builder.send().await.map_err(|e| ApiError(StatusCode::BAD_GATEWAY, format!("другая нода недоступна: {}", e.without_url())))?;
        if !res.status().is_success() {
            return Err(ApiError(StatusCode::BAD_GATEWAY, format!("другая нода ответила {}", res.status())));
        }
        Ok(res)
    }
    async fn download(&self, path: &str) -> ApiResult<Vec<u8>> {
        let res = self.send(self.request(reqwest::Method::GET, "/api/raw", &[("path", path)])).await?;
        Ok(res.bytes().await.map_err(|e| bad(e.without_url().to_string()))?.to_vec())
    }
}

#[derive(Default, serde::Serialize)]
pub struct Report { pushed: usize, pulled: usize, deleted: usize, conflicts: Vec<String>, errors: Vec<String> }

async fn apply(peer: &Peer<'_>, path: &str, step: &Step, local: &Manifest, remote: &Manifest, report: &mut Report) -> ApiResult<()> {
    let app = peer.app;
    let full = vault::resolve(&app.vault(), path)?;
    let mine = local.get(path).map(String::as_str).unwrap_or("");
    let theirs = remote.get(path).map(String::as_str).unwrap_or("");
    match step {
        Step::Agree => {}
        Step::Push => {
            let body = std::fs::read(&full)?;
            peer.send(peer.request(reqwest::Method::PUT, "/api/sync/file", &[("path", path), ("expect", theirs)]).body(body)).await?;
            report.pushed += 1;
        }
        Step::DeleteRemote => {
            peer.send(peer.request(reqwest::Method::DELETE, "/api/sync/file", &[("path", path), ("expect", theirs)])).await?;
            report.deleted += 1;
        }
        Step::Pull | Step::Conflict => {
            let body = peer.download(path).await?;
            if hash(&body) != theirs { return Err(conflict("файл на другой ноде изменился — повторите")); }
            let _lock = app.write_lock.lock().await;
            if *step == Step::Pull {
                check(&full, mine)?;
                write_atomic(&full, &body)?;
                report.pulled += 1;
            } else {
                // Чужую версию кладём рядом, свою на следующем шаге отправляем.
                let copy = conflict_path(path);
                write_atomic(&vault::resolve(&app.vault(), &copy)?, &body)?;
                drop(_lock);
                let body = std::fs::read(&full)?;
                peer.send(peer.request(reqwest::Method::PUT, "/api/sync/file", &[("path", path), ("expect", theirs)]).body(body)).await?;
                report.conflicts.push(copy);
            }
        }
        Step::DeleteLocal => {
            let _lock = app.write_lock.lock().await;
            check(&full, mine)?;
            vault::to_trash(&app.data, &full)?;
            report.deleted += 1;
        }
    }
    Ok(())
}

pub(crate) fn state_file(app: &App, url: &str) -> std::path::PathBuf { app.data.join(format!("sync-{}.json", &hash(url.as_bytes())[..16])) }

pub(crate) async fn remote_manifest(peer: &Peer<'_>, wait: u64) -> ApiResult<Manifest> {
    let request = peer.request(reqwest::Method::GET, "/api/sync/manifest", &[]).timeout(Duration::from_secs(wait));
    peer.send(request).await?.json().await.map_err(|e| bad(e.without_url().to_string()))
}

pub async fn run(app: &App, force: bool) -> ApiResult<Report> {
    let _one = app.sync_lock.try_lock().map_err(|_| conflict("синхронизация уже идёт"))?;
    { let mut p = progress(app); *p = Progress { running: true, incoming: p.incoming, ..Default::default() }; }
    // Флаг «идёт» снимается, даже если запрос оборвали на полпути.
    struct Stop<'a>(&'a App);
    impl Drop for Stop<'_> { fn drop(&mut self) { progress(self.0).running = false; } }
    let _stop = Stop(app);
    let result = exchange(app, force).await;
    let ok = result.as_ref().is_ok_and(|r| r.errors.is_empty());
    progress(app).error = match &result {
        Ok(r) => r.errors.first().cloned().unwrap_or_default(),
        Err(e) => e.1.clone(),
    };
    if result.is_ok() { write_atomic(&app.data.join("sync-last.json"), &serde_json::to_vec(&Last { at: sync_state::now(), ok })?)?; }
    result
}

async fn exchange(app: &App, force: bool) -> ApiResult<Report> {
    let secrets: Secrets = config::read_json(&app.data.join("secrets.json"));
    if secrets.peer_url.is_empty() { return Err(bad("не задан адрес другой ноды")); }
    let peer = Peer { app, url: secrets.peer_url.trim_end_matches('/').to_string(), token: secrets.peer_token };
    let remote = remote_manifest(&peer, 600).await?;
    let local = manifest(&app.vault())?;
    let state = state_file(app, &peer.url);
    let mut base: Manifest = config::read_json(&state);
    let steps = plan(&local, &remote, &base);
    let deletions = steps.iter().filter(|s| matches!(s.1, Step::DeleteLocal | Step::DeleteRemote)).count();
    if !force && deletions > 20.max(base.len() / 2) {
        return Err(conflict(format!("синхронизация хочет удалить {deletions} файлов — проверьте другую ноду и подтвердите")));
    }
    let mut report = Report::default();
    progress(app).total = steps.iter().filter(|s| s.1 != Step::Agree).count();
    for (path, step) in steps {
        let moving = step != Step::Agree;
        if moving { progress(app).current = path.clone(); }
        let applied = apply(&peer, &path, &step, &local, &remote, &mut report).await;
        if moving { progress(app).done += 1; }
        match applied {
            Ok(()) => {
                let result = match step { Step::Pull => remote.get(&path), Step::DeleteLocal | Step::DeleteRemote => None, _ => local.get(&path) };
                match result { Some(h) => base.insert(path, h.clone()), None => base.remove(&path) };
            }
            Err(e) => report.errors.push(format!("{path}: {}", e.1)),
        }
    }
    write_atomic(&state, &serde_json::to_vec(&base)?)?;
    app.reindex.notify_one();
    Ok(report)
}

#[derive(Deserialize)]
pub struct Start { url: Option<String>, token: Option<String>, #[serde(default)] force: bool,
    /// Разовое разрешение синхронизироваться по мобильной сети.
    #[serde(default)] mobile: bool }

pub async fn start(State(app): State<Arc<App>>, Json(s): Json<Start>) -> ApiResult<Json<Report>> {
    if let Some(url) = s.url.map(|u| u.trim().trim_end_matches('/').to_string()) {
        if !url.is_empty() && !url.starts_with("https://") { return Err(bad("адрес должен начинаться с https://: синхронизация идёт только по защищённому каналу")); }
        let _lock = app.write_lock.lock().await;
        let mut secrets: Secrets = config::read_json(&app.data.join("secrets.json"));
        // Старый токен не должен уехать на новый адрес.
        if url != secrets.peer_url { secrets.peer_token.clear(); secrets.peer_fp.clear(); app.pin.set(""); }
        secrets.peer_url = url;
        if let Some(t) = s.token.filter(|t| !t.trim().is_empty()) { secrets.peer_token = t.trim().into(); }
        config::save_secrets(&app.data, &secrets)?;
    }
    let plan = auto_sync::plan(&config::load(), &config::read_json(&app.data.join("settings.json")));
    if !s.mobile && !auto_sync::allowed(plan, &auto_sync::network(&app)) {
        return Err(conflict("сейчас мобильная сеть или связи нет, а синхронизация разрешена только по Wi-Fi"));
    }
    Ok(Json(run(&app, s.force).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn m(items: &[(&str, &str)]) -> Manifest { items.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect() }

    #[test]
    fn three_way_plan() {
        let base = m(&[("same", "1"), ("mine", "1"), ("theirs", "1"), ("both", "1"), ("gone", "1"), ("lost", "1"), ("edited", "1")]);
        let local = m(&[("same", "1"), ("mine", "2"), ("theirs", "1"), ("both", "2"), ("lost", "1"), ("new", "9")]);
        let remote = m(&[("same", "1"), ("mine", "1"), ("theirs", "3"), ("both", "3"), ("gone", "1"), ("edited", "4")]);
        let got: BTreeMap<_, _> = plan(&local, &remote, &base).into_iter().collect();
        let want = [("same", Step::Agree), ("mine", Step::Push), ("theirs", Step::Pull), ("both", Step::Conflict),
            ("gone", Step::DeleteRemote), ("lost", Step::DeleteLocal), ("edited", Step::Pull), ("new", Step::Push)];
        for (k, v) in want { assert_eq!(got[k], v, "{k}"); }
        // Без прошлого состояния ничего не удаляется.
        assert!(plan(&local, &remote, &m(&[])).iter().all(|s| !matches!(s.1, Step::DeleteLocal | Step::DeleteRemote)));
    }
}
