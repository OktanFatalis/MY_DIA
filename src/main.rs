//! MY_DIA: личная база знаний. Нода на axum: интерфейс из static/, API под /api.
mod asr;
mod assist;
mod attach;
mod auth;
mod auto_sync;
mod backup;
mod bases;
mod calendar;
mod calendar_tools;
mod chat;
mod chats;
mod config;
mod context;
mod crypt;
mod devices;
mod docs;
mod embed;
mod enrich;
mod files_api;
mod flac;
mod gate;
mod import;
mod index;
mod index_api;
mod llm;
mod local_models;
mod log;
mod mesh;
mod mesh_net;
mod models;
mod pair;
mod peer;
mod plugins;
mod qr;
mod relay;
mod remote_speech;
mod search;
mod secure;
mod services;
mod settings_api;
mod spaces;
mod speech;
mod stream;
mod swarm;
mod swarm_api;
mod sync;
mod sync_plan;
mod sync_scope;
mod rooms;
mod images;
mod transfers;
mod chat_ops;
mod static_check;
mod sync_state;
mod tls;
mod tools;
mod tunnel;
mod geo;
mod harness;
mod transcripts;
mod util;
mod vault;
mod voice;
mod webm;

use axum::{extract::DefaultBodyLimit, middleware, routing::{delete, get, post, put}, Router};
use std::{net::{IpAddr, SocketAddr}, path::PathBuf, sync::{atomic::AtomicBool, Arc, Mutex, MutexGuard}, time::{Duration, Instant}};
use tower_http::services::ServeDir;

pub struct App {
    pub data: PathBuf,
    pub http: reqwest::Client,
    db: Mutex<rusqlite::Connection>,
    embed_error: Mutex<Option<String>>,
    /// Ошибка эмбеддингов сопряжённой ноды.
    peer_error: Mutex<Option<String>>,
    pub speech: Mutex<speech::Status>,
    pub syncing: Mutex<sync_state::Progress>,
    pub write_lock: tokio::sync::Mutex<()>,
    pub reindex: tokio::sync::Notify,
    /// Запросы держат на чтение; запирание данных берёт на запись.
    pub session: tokio::sync::RwLock<()>,
    pub sync_lock: tokio::sync::Mutex<()>,
    pub paused: AtomicBool,
    pub service_lock: tokio::sync::Mutex<()>,
    pub enrich: Mutex<enrich::Progress>,
    pub asr: tokio::sync::Mutex<Option<asr::Daemon>>,
    pub downloads: local_models::Jobs,
    /// Отпечатки сертификатов нод роя: только им доверяют при синхронизации.
    pub pin: tls::Pin,
    /// Карта роя, пути и обратные каналы.
    pub mesh: mesh::State,
    pub mesh_kick: AtomicBool, // перемерить пути, не дожидаясь срока
    pub gate: AtomicBool, // вход по паролю закрыт
    // Идущая запись маршрута.
    pub track: Mutex<geo::Track>,
    // Открытый в сеть порт синхронизации.
    pub share: tokio::sync::Mutex<Option<tokio::task::JoinHandle<()>>>,
    active: Mutex<Instant>,
}
impl App {
    pub fn vault(&self) -> PathBuf { self.data.join("vault") }
    pub fn db(&self) -> MutexGuard<'_, rusqlite::Connection> { self.db.lock().unwrap_or_else(|e| e.into_inner()) }
    pub fn embed_error(&self) -> Option<String> { self.embed_error.lock().unwrap_or_else(|e| e.into_inner()).clone() }
    pub fn set_embed_error(&self, e: Option<String>) { *self.embed_error.lock().unwrap_or_else(|e| e.into_inner()) = e; }
    pub fn peer_error(&self) -> Option<String> { self.peer_error.lock().unwrap_or_else(|e| e.into_inner()).clone() }
    pub fn set_peer_error(&self, e: Option<String>) { *self.peer_error.lock().unwrap_or_else(|e| e.into_inner()) = e; }
    pub fn embed_key(&self) -> Option<String> {
        config::read_json::<config::Secrets>(&self.data.join("secrets.json")).keys.get("embeddings").cloned()
    }
    pub fn touch(&self) { *self.active.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now(); }
    pub fn idle(&self) -> Duration { self.active.lock().unwrap_or_else(|e| e.into_inner()).elapsed() }
    /// Для интерфейса: None, пока не введён пароль входа или заперт зашифрованный диск.
    pub async fn open_session(&self) -> Option<tokio::sync::RwLockReadGuard<'_, ()>> {
        let guard = self.data_session().await?;
        (!gate::closed(self)).then_some(guard)
    }
    /// Для роя и фоновой работы: устройства доверяют друг другу по ключу роя и без пароля входа.
    /// None — только когда файлы физически недоступны (зашифрованный диск заперт).
    pub async fn data_session(&self) -> Option<tokio::sync::RwLockReadGuard<'_, ()>> {
        let guard = self.session.read().await;
        (!crypt::locked(&self.data)).then_some(guard)
    }
    /// Закрывает файл индекса, чтобы папку можно было отключить.
    pub fn close_db(&self) {
        if let Ok(empty) = index::open(std::path::Path::new(":memory:")) { *self.db() = empty; }
    }
    pub fn open_data(&self) -> util::ApiResult<()> {
        if crypt::locked(&self.data) { return Err(util::bad("зашифрованный диск не подключён")); }
        vault::init(&self.vault())?;
        std::fs::create_dir_all(self.data.join("secure/blobs"))?;
        config::ensure_token(&self.data)?;
        mesh::restore(self);
        self.mesh_kick.store(true, std::sync::atomic::Ordering::Relaxed);
        // Вход по паролю закрывается при каждом открытии данных (запуск, повторное открытие).
        if !crypt::password_locked(&self.data) { gate::reset(self); }
        *self.db() = index::open(&self.data.join("index.db"))?;
        Ok(())
    }
}
async fn shutdown() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        if let Ok(mut term) = signal(SignalKind::terminate()) {
            tokio::select! { _ = tokio::signal::ctrl_c() => {}, _ = term.recv() => {} }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}
fn router(app: Arc<App>, max_upload: usize) -> Router {
    Router::new()
        .route("/api/login", post(auth::login))
        .route("/api/login-info", get(auth::login_info))
        .route("/api/spaces", get(spaces::list).post(spaces::action))
        .route("/api/status", get(settings_api::status))
        .route("/api/settings", post(settings_api::save))
        .route("/api/token", get(settings_api::token))
        .route("/api/tree", get(files_api::tree))
        .route("/api/file", get(files_api::read).put(files_api::write).delete(files_api::remove))
        .route("/api/folder", post(files_api::folder))
        .route("/api/move", post(files_api::rename))
        .route("/api/raw", get(files_api::raw))
        .route("/api/upload", put(files_api::upload))
        .route("/api/audio", put(voice::upload))
        .route("/api/transcribe", post(voice::transcribe))
        .route("/api/transcript", get(transcripts::get).post(voice::transcript))
        .route("/api/transcript/edit", post(transcripts::edit))
        .route("/api/map", get(geo::settings))
        .route("/api/tile/{z}/{x}/{y}", get(geo::tile))
        .route("/api/geocode", get(geo::find))
        .route("/api/track", get(geo::state).post(geo::act))
        .route("/api/local-models", get(local_models::list).post(local_models::action))
        .route("/api/complete", post(assist::complete))
        .route("/api/bases", get(bases::list).post(bases::create))
        .route("/api/enrich", get(enrich::status).post(enrich::start).delete(enrich::stop))
        .route("/api/enrich/note", get(enrich::get).delete(enrich::remove))
        .route("/api/index", get(index_api::status).post(index_api::action))
        .merge(calendar::routes())
        .merge(plugins::routes()).merge(harness::routes())
        .merge(qr::routes())
        .route("/api/pair", get(pair::status))
        .route("/api/swarm", get(swarm_api::status).post(swarm_api::action))
        .route("/api/pair/qr", get(pair::qr))
        .route("/api/pair/scan", post(pair::scan))
        .route("/api/search", get(search::handler))
        .route("/api/graph", get(search::graph))
        .route("/api/chat", get(chat::get).post(chat::send))
        .route("/api/chat/summarize", post(chat::summarize))
        .route("/api/secure/vaults", get(secure::list))
        .route("/api/secure/vaults/{id}", post(secure::act))
        .route("/api/secure/{id}/meta", get(secure::get_meta).put(secure::put_meta))
        .route("/api/secure/{id}/blob/{blob}", get(secure::get_blob).put(secure::put_blob))
        .route("/api/secure/{id}/blob/{blob}", delete(secure::delete_blob))
        .route("/api/backup", get(backup::download))
        .route("/api/import", post(import::begin))
        .route("/api/import/file", put(import::file))
        .route("/api/import/zip", put(import::archive))
        .route("/api/lock", get(crypt::status).post(crypt::action))
        .route("/api/devices", get(devices::list))
        .route("/api/devices/power", post(remote_speech::power))
        .route("/api/speech/remote", post(remote_speech::choose))
        .route("/api/services", get(services::list).post(services::control))
        .route("/api/devices/manage", post(local_models::manage::order))
        .route("/api/sync", post(sync::start))
        .route("/api/sync/status", get(sync_state::status))
        .route("/api/logs", get(log::get))
        .route("/api/sync/auto", get(auto_sync::get).post(auto_sync::save))
        .route("/api/chats", get(chats::list))
        .route("/api/rooms", get(rooms::get).post(rooms::create).put(rooms::update))
        .route("/api/rooms/note", post(rooms::note))
        .route("/api/rooms/find", get(rooms::find))
        .route("/api/image", put(images::upload))
        .route("/api/chat/delivery", get(chat_ops::delivery))
        .route("/api/chat/messages", post(chat_ops::change))
        .route("/api/chat/forward", post(chat_ops::forward))
        .route("/api/speech", get(speech::status).post(speech::action))
        .route("/api/bases/engine", post(embed::choose))
        .route("/api/peer/bases", get(peer::bases))
        .route("/api/peer/tree", get(peer::tree))
        .route("/api/peer/file", get(peer::file))
        .route("/api/sync/manifest", get(sync::get_manifest))
        .route("/api/sync/file", put(sync::put_file).delete(sync::delete_file))
        .fallback_service(ServeDir::new("static"))
        .layer(DefaultBodyLimit::max(max_upload))
        .layer(middleware::from_fn_with_state(app.clone(), auth::guard))
        .with_state(app)
}
#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let cfg = config::load();
    let main_data = PathBuf::from(std::env::var("MYDIA_DATA").unwrap_or(cfg.data_dir.clone()));
    let others = spaces::folder_for(&main_data);
    crypt::auto_mount(&others).await;
    let data = spaces::start(main_data);
    let bind: IpAddr = std::env::var("MYDIA_BIND").unwrap_or(cfg.bind.clone()).parse()?;
    let pin = tls::Pin::default();
    let app = Arc::new(App {
        db: Mutex::new(index::open(std::path::Path::new(":memory:"))?),
        // Без перенаправлений (ключ API не уйдёт на чужой адрес); TLS 1.3, ноды — по отпечатку. Переменные окружения — для Docker.
        http: reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).use_preconfigured_tls(tls::client_config(&pin)).https_only(false).build()?,
        embed_error: Mutex::new(None),
        peer_error: Mutex::new(None),
        speech: Default::default(),
        syncing: Default::default(),
        write_lock: Default::default(),
        reindex: Default::default(),
        session: Default::default(),
        sync_lock: Default::default(),
        paused: Default::default(),
        service_lock: Default::default(),
        enrich: Default::default(),
        asr: Default::default(),
        downloads: Default::default(),
        pin,
        mesh: Default::default(),
        mesh_kick: AtomicBool::new(true),
        gate: Default::default(),
        track: Default::default(),
        share: Default::default(),
        active: Mutex::new(Instant::now()),
        data: data.clone(),
    });
    crypt::auto_mount(&data).await;
    if crypt::locked(&data) {
        println!("Данные зашифрованы и заперты: введите пароль в браузере.");
    } else {
        app.open_data().map_err(|e| e.1)?;
        spaces::resume(&app);
    }
    tokio::spawn(index::background(app.clone()));
    tokio::spawn(crypt::auto_lock(app.clone()));
    tokio::spawn(auto_sync::background(app.clone()));
    tokio::spawn(mesh_net::background(app.clone()));
    tokio::spawn(mesh_net::beacon(app.clone()));
    // Порт роя; сервер без интерфейса входит в рой по переменным окружения.
    if !crypt::locked(&data) {
        // Пароль роя из окружения (Docker) относится только к основному пространству.
        if spaces::in_main() { swarm_api::from_env(&app).await; }
        if swarm::load(&app).is_some() { if let Err(e) = pair::listen(&app).await { crate::log!("swarm", "{}", e.1); } }
    }
    let router = router(app.clone(), cfg.max_upload_mb.max(1) * 1024 * 1024);
    let listener = tokio::net::TcpListener::bind((bind, cfg.port)).await
        .map_err(|e| format!("не удалось открыть порт {}: {e} — поменяйте port в config.toml", cfg.port))?;
    println!("MY_DIA: http://localhost:{}/", cfg.port);
    println!("Данные: {}", data.display());
    if !bind.is_loopback() {
        println!("Нода доступна из сети. Токен для входа — в {}", data.join("secrets.json").display());
    }
    tokio::select! {
        r = axum::serve(listener, router.into_make_service_with_connect_info::<SocketAddr>()) => r?,
        _ = shutdown() => {}
    }
    app.asr.lock().await.take(); // сначала распознавание (держит файлы), затем расшифрованные папки
    if let Err(e) = crypt::lock(&app).await { eprintln!("не удалось запереть данные: {}", e.1); }
    crypt::close(&others).await;
    Ok(())
}
