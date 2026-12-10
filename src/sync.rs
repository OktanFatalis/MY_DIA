//! Синхронизация файлов двух нод (трёхстороннее сравнение с прошлым состоянием).
//! Правки с обеих сторон не теряются: чужая версия сохраняется рядом как «конфликт».
//! Сейф не синхронизируется. Нода синхронизируется с каждой нодой роя, до которой есть прямая связь;
//! дальние получают правки по цепочке (у каждой пары своё прошлое состояние).
use crate::{auto_sync, config, mesh, swarm, sync_scope, sync_plan::{conflict_path, plan, Step}, sync_state::{self, progress, Last, Progress}, util::{bad, conflict, write_atomic, ApiError, ApiResult}, vault, App};
use axum::{body::Bytes, extract::{Query, State}, http::StatusCode, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, path::Path, sync::Arc, time::Duration};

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

// --- сторона, к которой подключаются ---

#[derive(Deserialize)]
pub struct Prefix { #[serde(default)] prefix: String }

/// prefix — только файлы одного чата (для синхронизации чата с теми нодами, что его хранят).
pub async fn get_manifest(State(app): State<Arc<App>>, Query(p): Query<Prefix>) -> ApiResult<Json<Manifest>> {
    let root = app.vault();
    let mut m = tokio::task::spawn_blocking(move || manifest(&root)).await??;
    if !p.prefix.is_empty() { m.retain(|k, _| k.starts_with(&p.prefix)); }
    Ok(Json(m))
}

#[derive(Deserialize)]
pub struct Target { path: String, #[serde(default)] expect: String, #[serde(default)] from: String /* номер приславшей ноды */ }

/// Запоминает файл приславшей ноды (None — удалён): иначе удалённый ею сразу после этого мы вернули бы как новый.
fn remember(app: &App, from: &str, path: &str, sum: Option<String>) -> ApiResult<()> {
    if from.is_empty() || from.len() > 32 || !from.bytes().all(|b| b.is_ascii_hexdigit()) { return Ok(()); }
    let file = state_file(app, from);
    let mut base: Manifest = config::read_json(&file);
    match sum { Some(s) => base.insert(path.into(), s), None => base.remove(path) };
    Ok(write_atomic(&file, &serde_json::to_vec(&base)?)?)
}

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
    remember(&app, &t.from, &t.path, Some(hash(&body)))?;
    app.reindex.notify_one();
    Ok(Json(json!({ "ok": true })))
}

pub async fn delete_file(State(app): State<Arc<App>>, Query(t): Query<Target>) -> ApiResult<Json<Value>> {
    let full = vault::resolve(&app.vault(), &t.path)?;
    if !t.path.contains('/') { return Err(bad("нужен файл")); }
    let _lock = app.write_lock.lock().await;
    check(&full, &t.expect)?;
    vault::to_trash(&app.data, &full)?;
    remember(&app, &t.from, &t.path, None)?;
    app.reindex.notify_one();
    Ok(Json(json!({ "ok": true })))
}

// --- сторона, которая начинает ---

pub(crate) struct Peer<'a> { pub(crate) app: &'a App, pub(crate) url: String, pub(crate) token: String, pub(crate) node: String }

impl Peer<'_> {
    pub(crate) fn request(&self, method: reqwest::Method, route: &str, query: &[(&str, &str)]) -> reqwest::RequestBuilder {
        let from = crate::swarm::load(self.app).map(|s| s.node).unwrap_or_default();
        self.app.http.request(method, format!("{}{route}", self.url)).query(query).query(&[("from", from)])
            .bearer_auth(&self.token).header("x-mydia", "1").timeout(Duration::from_secs(600))
    }
    pub(crate) async fn send(&self, builder: reqwest::RequestBuilder) -> ApiResult<reqwest::Response> {
        let res = builder.send().await.map_err(|e| ApiError(StatusCode::BAD_GATEWAY, format!("другая нода недоступна: {}", crate::mesh_net::why(&e))))?;
        if !res.status().is_success() {
            return Err(ApiError(StatusCode::BAD_GATEWAY, format!("другая нода ответила {}", res.status())));
        }
        Ok(res)
    }
    async fn download(&self, path: &str) -> ApiResult<Vec<u8>> {
        let res = self.send(self.request(reqwest::Method::GET, "/api/raw", &[("path", path)])).await?;
        if let (Some(limit), Some(size)) = (auto_sync::mobile_limit(self.app), res.content_length()) {
            if size > limit { return Err(auto_sync::too_big(size, limit)); }
        }
        crate::transfers::download(&self.node, path, res).await.map_err(bad)
    }
}

#[derive(Default, serde::Serialize)]
/// deferred — отложены до Wi-Fi: слишком тяжёлые для мобильной сети.
pub struct Report { pub(crate) pushed: usize, pub(crate) pulled: usize, pub(crate) deleted: usize, conflicts: Vec<String>, pub(crate) errors: Vec<String>, nodes: Vec<String>, pub(crate) deferred: Vec<String> }

impl Report {
    pub(crate) fn add(&mut self, r: Report, name: &str) {
        (self.pushed, self.pulled, self.deleted) = (self.pushed + r.pushed, self.pulled + r.pulled, self.deleted + r.deleted);
        self.conflicts.extend(r.conflicts);
        self.deferred.extend(r.deferred);
        self.errors.extend(r.errors.into_iter().map(|e| format!("{name}: {e}")));
        self.nodes.push(name.to_string());
    }
}

async fn apply(peer: &Peer<'_>, path: &str, step: &Step, local: &Manifest, remote: &Manifest, report: &mut Report) -> ApiResult<()> {
    let app = peer.app;
    let full = vault::resolve(&app.vault(), path)?;
    let mine = local.get(path).map(String::as_str).unwrap_or("");
    let theirs = remote.get(path).map(String::as_str).unwrap_or("");
    match step {
        Step::Agree => {}
        Step::Push => {
            let size = std::fs::metadata(&full)?.len();
            if let Some(limit) = auto_sync::mobile_limit(app).filter(|l| size > *l) { return Err(auto_sync::too_big(size, limit)); }
            let body = std::fs::read(&full)?;
            peer.send(peer.request(reqwest::Method::PUT, "/api/sync/file", &[("path", path), ("expect", theirs)]).body(crate::transfers::upload_body(&peer.node, path, body))).await?;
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
            // Настройки чата не двоятся конфликтом: верна более новая версия.
            let newer = *step == Step::Conflict && crate::rooms::newer_settings(path, &body, &std::fs::read(&full).unwrap_or_default());
            // Чат не двоится: сообщения обеих версий склеиваются по времени, результат уходит и туда.
            if *step == Step::Conflict && crate::chat::is_chat_file(path) {
                let merged = crate::chat::merge(&std::fs::read_to_string(&full).unwrap_or_default(), &String::from_utf8_lossy(&body));
                write_atomic(&full, merged.as_bytes())?;
                drop(_lock);
                peer.send(peer.request(reqwest::Method::PUT, "/api/sync/file", &[("path", path), ("expect", theirs)]).body(merged)).await?;
                report.pulled += 1;
                return Ok(());
            }
            if *step == Step::Pull || newer {
                check(&full, mine)?;
                write_atomic(&full, &body)?;
                report.pulled += 1;
            } else {
                // Чужую версию кладём рядом, свою на следующем шаге отправляем.
                // Свои настройки чата новее — просто отправляем их, без копии.
                let settings = path.ends_with(&format!("/{}", crate::rooms::SETTINGS));
                let copy = conflict_path(path);
                if !settings { write_atomic(&vault::resolve(&app.vault(), &copy)?, &body)?; }
                drop(_lock);
                let body = std::fs::read(&full)?;
                peer.send(peer.request(reqwest::Method::PUT, "/api/sync/file", &[("path", path), ("expect", theirs)]).body(body)).await?;
                if !settings { report.conflicts.push(copy); }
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

/// Прошлое состояние пары «эта нода — нода роя».
pub(crate) fn state_file(app: &App, node: &str) -> std::path::PathBuf { app.data.join(format!("sync-node-{node}.json")) }

pub(crate) async fn remote_manifest(peer: &Peer<'_>, wait: u64, prefix: &str) -> ApiResult<Manifest> {
    let request = peer.request(reqwest::Method::GET, "/api/sync/manifest", &[("prefix", prefix)]).timeout(Duration::from_secs(wait));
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
    let s = swarm::load(app).ok_or_else(|| bad("эта нода не в рое: создайте хранилище или подключитесь к ноде"))?;
    let targets = mesh::sync_targets(app);
    crate::log!("sync", "начало: сеть {}, ноды: {}", auto_sync::network(app), targets.iter().map(|t| format!("{} {}", t.1, t.2)).collect::<Vec<_>>().join(", "));
    if targets.is_empty() && sync_scope::scoped_jobs(app, &s).is_empty() { return Err(ApiError(StatusCode::BAD_GATEWAY, "нет прямой связи ни с одной нодой роя".into())); }
    let (mut total, mut reached) = (Report::default(), 0);
    for (id, name, url) in targets {
        let peer = Peer { app, url, token: s.token(), node: id.clone() };
        let skip = sync_scope::exclusions(&peer, &s).await;
        let result = exchange_with(&peer, &id, force, Scope::General(skip)).await;
        match &result {
            Ok(r) => crate::log!("sync", "{name}: отправлено {}, получено {}, удалено {}, отложено {}, ошибок {}{}", r.pushed, r.pulled, r.deleted, r.deferred.len(), r.errors.len(),
                r.errors.first().map(|e| format!(" (первая: {e})")).unwrap_or_default() + &r.deferred.first().map(|d| format!(" (отложен {d})")).unwrap_or_default()),
            Err(e) => crate::log!("sync", "{name}: {}", e.1),
        }
        match result {
            Ok(r) => { reached += 1; total.add(r, &name); }
            // Подозрительно много удалений — спрашиваем пользователя.
            Err(e) if e.0 == StatusCode::CONFLICT => return Err(ApiError(e.0, format!("{name}: {}", e.1))),
            Err(e) => total.errors.push(format!("{name}: {}", e.1)),
        }
    }
    // Список отдельных чатов — после общей синхронизации: она могла убрать чаты, которые эта нода больше не хранит.
    reached += sync_scope::run(app, &s, sync_scope::scoped_jobs(app, &s), force, &mut total).await;
    if reached == 0 { return Err(ApiError(StatusCode::BAD_GATEWAY, total.errors.join("; "))); }
    Ok(total)
}

/// Что синхронизировать: всё, кроме чатов с особым хранением, — или только один такой чат.
pub(crate) enum Scope { General(Vec<String>), Chat(String) }

pub(crate) async fn exchange_with(peer: &Peer<'_>, node: &str, force: bool, scope: Scope) -> ApiResult<Report> {
    let app = peer.app;
    let (prefix, state) = match &scope { Scope::Chat(p) => (p.as_str(), sync_scope::state_file(app, node, p)), Scope::General(_) => ("", state_file(app, node)) };
    let mut remote = remote_manifest(peer, 600, prefix).await?;
    let mut local = manifest(&app.vault())?;
    let mut base: Manifest = config::read_json(&state);
    match &scope {
        Scope::General(skip) => for m in [&mut local, &mut remote, &mut base] { m.retain(|k, _| !skip.iter().any(|p| k.starts_with(p))); },
        Scope::Chat(p) => {
            for m in [&mut local, &mut remote, &mut base] { m.retain(|k, _| k.starts_with(p)); }
            // Своих сообщений чата нет — значит, копии здесь нет: только получаем, ничего не удаляя у другой ноды.
            if !local.contains_key(&format!("{p}{}", crate::rooms::MESSAGES)) { base.clear(); }
        }
    }
    let steps = plan(&local, &remote, &base);
    let deletions = steps.iter().filter(|s| matches!(s.1, Step::DeleteLocal | Step::DeleteRemote)).count();
    if !force && deletions > 20.max(base.len() / 2) {
        return Err(conflict(format!("синхронизация хочет удалить {deletions} файлов — проверьте другую ноду и подтвердите")));
    }
    let mut report = Report::default();
    progress(app).total += steps.iter().filter(|s| s.1 != Step::Agree).count();
    for (path, step) in steps {
        let moving = step != Step::Agree;
        if moving { progress(app).current = path.clone(); }
        let applied = apply(peer, &path, &step, &local, &remote, &mut report).await;
        if moving { progress(app).done += 1; }
        match applied {
            Ok(()) => {
                let result = match step { Step::Pull => remote.get(&path), Step::DeleteLocal | Step::DeleteRemote => None, _ => local.get(&path) };
                match result { Some(h) => base.insert(path, h.clone()), None => base.remove(&path) };
            }
            Err(e) if e.0 == StatusCode::PAYLOAD_TOO_LARGE => report.deferred.push(format!("{path}: {}", e.1)),
            Err(e) => report.errors.push(format!("{path}: {}", e.1)),
        }
    }
    write_atomic(&state, &serde_json::to_vec(&base)?)?;
    app.reindex.notify_one();
    Ok(report)
}

#[derive(Deserialize)]
pub struct Start { #[serde(default)] force: bool,
    /// Разовое разрешение синхронизироваться по мобильной сети.
    #[serde(default)] mobile: bool }

pub async fn start(State(app): State<Arc<App>>, Json(s): Json<Start>) -> ApiResult<Json<Report>> {
    let plan = auto_sync::plan(&config::load(), &config::read_json(&app.data.join("settings.json")));
    if !s.mobile && !auto_sync::allowed(plan, &auto_sync::network(&app)) {
        return Err(conflict("сейчас мобильная сеть или связи нет, а синхронизация разрешена только по Wi-Fi"));
    }
    Ok(Json(run(&app, s.force).await?))
}
