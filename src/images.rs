//! Фото в AV1 (AVIF): браузер присылает снимок (уменьшенный или исходный), нода уменьшает его до нужной стороны
//! и кодирует. Рядом кладётся маленькая JPEG-копия <файл>.preview.jpg — её видят модели ИИ (AVIF они не читают).
use crate::{util::{bad, write_atomic, ApiResult}, vault, App};
use axum::{body::Bytes, extract::{Query, State}, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

/// Раздел [images] в config.toml.
#[derive(Deserialize)]
#[serde(default)]
pub struct ImagesCfg { pub avif_speed: u8, pub preview_side: u32, pub preview_quality: u8 }
impl Default for ImagesCfg { fn default() -> Self { ImagesCfg { avif_speed: 9, preview_side: 1024, preview_quality: 80 } } }

#[derive(Deserialize, Default)]
struct Wrap { #[serde(default)] images: ImagesCfg }

pub fn cfg() -> ImagesCfg { toml::from_str::<Wrap>(&std::fs::read_to_string("config.toml").unwrap_or_default()).map(|w| w.images).unwrap_or_default() }

pub const PREVIEW: &str = ".preview.jpg";

/// Кодирует картинку в AVIF; возвращает (avif, jpeg-копия для ИИ).
pub fn encode(data: &[u8], max_side: u32, quality: f32, c: &ImagesCfg) -> Result<(Vec<u8>, Vec<u8>), String> {
    let img = image::load_from_memory(data).map_err(|e| format!("не удалось прочитать изображение: {e}"))?;
    let img = if img.width().max(img.height()) > max_side { img.resize(max_side, max_side, image::imageops::FilterType::Lanczos3) } else { img };
    let rgba = img.to_rgba8();
    let px: Vec<rgb::RGBA8> = rgba.pixels().map(|p| rgb::RGBA8::new(p[0], p[1], p[2], p[3])).collect();
    let avif = ravif::Encoder::new().with_quality(quality.clamp(20.0, 100.0)).with_alpha_quality(quality.clamp(20.0, 100.0)).with_speed(c.avif_speed.clamp(1, 10))
        .encode_rgba(ravif::Img::new(&px[..], rgba.width() as usize, rgba.height() as usize)).map_err(|e| e.to_string())?.avif_file;
    let small = img.resize(c.preview_side, c.preview_side, image::imageops::FilterType::Triangle).to_rgb8();
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, c.preview_quality.clamp(30, 95)).encode_image(&small).map_err(|e| e.to_string())?;
    Ok((avif, jpeg))
}

#[derive(Deserialize)]
pub struct Q { path: String, #[serde(default = "q70")] quality: f32, #[serde(default = "side")] max_side: u32 }
fn q70() -> f32 { 70.0 }
fn side() -> u32 { 1600 }

/// PUT /api/image?path=папка/имя.avif&quality=&max_side= — тело: снимок (JPEG, PNG, WebP).
pub async fn upload(State(app): State<Arc<App>>, Query(q): Query<Q>, body: Bytes) -> ApiResult<Json<Value>> {
    let (dir, name) = q.path.rsplit_once('/').ok_or_else(|| bad("нужна папка и имя файла"))?;
    let stem = name.rsplit_once('.').map_or(name, |(s, _)| s).to_string();
    vault::resolve_writable(&app.vault(), dir)?;
    let c = cfg();
    let started = std::time::Instant::now();
    let (avif, jpeg) = tokio::task::spawn_blocking(move || encode(&body, q.max_side.clamp(256, 8192), q.quality, &c)).await?.map_err(bad)?;
    let _lock = app.write_lock.lock().await;
    let (rel, full) = vault::free_path(&app.vault(), dir, &stem, ".avif")?;
    write_atomic(&full, &avif)?;
    write_atomic(&full.with_file_name(format!("{}{PREVIEW}", full.file_name().unwrap_or_default().to_string_lossy())), &jpeg)?;
    crate::log!("images", "{rel}: AVIF {} КБ за {} мс", avif.len() / 1024, started.elapsed().as_millis());
    app.reindex.notify_one();
    crate::auto_sync::kick();
    Ok(Json(json!({ "path": rel, "size": avif.len() })))
}

#[cfg(test)]
mod tests {
    #[test]
    fn encodes_avif_with_preview() {
        let img = image::RgbImage::from_fn(64, 48, |x, y| image::Rgb([x as u8 * 4, y as u8 * 5, 120]));
        let mut png = Vec::new();
        img.write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
        let (avif, jpeg) = super::encode(&png, 32, 70.0, &super::ImagesCfg::default()).unwrap();
        assert_eq!(&avif[4..12], b"ftypavif");
        assert_eq!(&jpeg[..2], &[0xFF, 0xD8]);
    }
}
