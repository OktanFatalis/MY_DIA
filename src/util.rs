//! Общие мелочи: тип ошибки API, время, случайные строки.
use axum::{http::StatusCode, response::{IntoResponse, Response}, Json};

#[derive(Debug)]
pub struct ApiError(pub StatusCode, pub String);

pub type ApiResult<T> = Result<T, ApiError>;

pub fn bad(msg: impl Into<String>) -> ApiError { ApiError(StatusCode::BAD_REQUEST, msg.into()) }
pub fn forbidden(msg: impl Into<String>) -> ApiError { ApiError(StatusCode::FORBIDDEN, msg.into()) }
pub fn not_found(msg: impl Into<String>) -> ApiError { ApiError(StatusCode::NOT_FOUND, msg.into()) }
pub fn conflict(msg: impl Into<String>) -> ApiError { ApiError(StatusCode::CONFLICT, msg.into()) }

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(serde_json::json!({ "error": self.1 }))).into_response()
    }
}

macro_rules! internal {
    ($($t:ty),*) => { $(impl From<$t> for ApiError {
        fn from(e: $t) -> Self { ApiError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()) }
    })* };
}
internal!(std::io::Error, rusqlite::Error, serde_json::Error, zip::result::ZipError, tokio::task::JoinError);

/// Метка времени для имён файлов.
pub fn stamp() -> String { chrono::Local::now().format("%Y-%m-%d_%H-%M-%S").to_string() }

pub fn now_human() -> String { chrono::Local::now().format("%Y-%m-%d %H:%M").to_string() }

pub fn random_hex(bytes: usize) -> String {
    let mut b = vec![0u8; bytes];
    getrandom::getrandom(&mut b).expect("нет источника случайности");
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// Запись через временный файл: оборванная запись не испортит оригинал.
pub fn write_atomic(path: &std::path::Path, data: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() { std::fs::create_dir_all(dir)?; }
    let tmp = path.with_file_name(format!(".tmp-{}", random_hex(8)));
    std::fs::write(&tmp, data)?;
    std::fs::rename(&tmp, path).inspect_err(|_| { let _ = std::fs::remove_file(&tmp); })
}
