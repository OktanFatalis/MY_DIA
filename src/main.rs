//! MY_DIA: веб-сервер на axum. Статика из static/, API под /api.
use axum::{extract::State, routing::{get, post}, Json, Router};
use serde::{Deserialize, Serialize};
use std::sync::{atomic::{AtomicI64, Ordering}, Arc};
use tower_http::services::ServeDir;

#[derive(Clone, Serialize, Deserialize)]
struct Config {
    port: u16,
    title: String,
    step: i64,
}

fn config() -> Config {
    let s = std::fs::read_to_string("config.toml").unwrap_or_default();
    toml::from_str(&s).unwrap_or(Config { port: 8090, title: "Моё приложение".into(), step: 1 })
}

#[derive(Default)]
struct App {
    counter: AtomicI64,
}

/// Настройки для интерфейса (заголовок и т. п.).
async fn get_config() -> Json<Config> { Json(config()) }

/// Текущее значение счётчика.
async fn get_counter(State(app): State<Arc<App>>) -> Json<serde_json::Value> {
    Json(serde_json::json!({ "value": app.counter.load(Ordering::Relaxed) }))
}

/// Увеличить счётчик на step из config.toml.
async fn add(State(app): State<Arc<App>>) -> Json<serde_json::Value> {
    let v = app.counter.fetch_add(config().step, Ordering::Relaxed) + config().step;
    Json(serde_json::json!({ "value": v }))
}

#[tokio::main]
async fn main() {
    let app = Arc::new(App::default());
    let router = Router::new()
        .route("/api/config", get(get_config))
        .route("/api/counter", get(get_counter))
        .route("/api/add", post(add))
        .fallback_service(ServeDir::new("static"))
        .with_state(app);
    let port = config().port;
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await.expect("порт занят — поменяйте port в config.toml");
    println!("MY_DIA: http://127.0.0.1:{port}/");
    axum::serve(listener, router).await.unwrap();
}
