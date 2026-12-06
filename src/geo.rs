//! Карта и маршруты: кэш тайлов (страница не ходит в интернет сама), поиск мест и запись маршрута в GeoJSON.
use crate::{config, util::{bad, conflict, write_atomic, ApiResult}, vault, App};
use axum::{extract::{Path, Query, State}, http::header, response::{IntoResponse, Response}, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;

#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct MapCfg {
    /// Адрес тайлов с {z}, {x}, {y}. Тёмная тема рисуется из тех же тайлов.
    pub tiles: String,
    pub attribution: String,
    pub geocoder: String,
    pub max_zoom: u32,
    /// Как часто страница отправляет накопленные точки, секунды.
    pub track_flush_secs: u64,
    /// Точки менее точные (метры) и ближе этого шага к прежней не записываются.
    pub track_min_accuracy_m: f64,
    pub track_min_step_m: f64,
    pub tracks_folder: String,
}
impl Default for MapCfg {
    fn default() -> Self {
        MapCfg {
            tiles: "https://tile.openstreetmap.org/{z}/{x}/{y}.png".into(),
            attribution: "© участники OpenStreetMap".into(),
            geocoder: "https://nominatim.openstreetmap.org/search".into(),
            max_zoom: 19, track_flush_secs: 10, track_min_accuracy_m: 80.0, track_min_step_m: 4.0,
            tracks_folder: "notes/Маршруты".into(),
        }
    }
}

pub async fn settings() -> Json<MapCfg> {
    let mut m = config::load().map;
    m.tiles.clear();
    m.geocoder.clear();
    Json(m)
}

/// Тайл: из кэша data/tiles, иначе скачивается с сервера карт из config.toml.
pub async fn tile(State(app): State<Arc<App>>, Path((z, x, y)): Path<(u32, u32, u32)>) -> ApiResult<Response> {
    let cfg = config::load().map;
    if z > cfg.max_zoom || x >= 1 << z || y >= 1 << z { return Err(bad("нет такого тайла")); }
    let file = app.data.join("tiles").join(format!("{z}-{x}-{y}.png"));
    let body = match std::fs::read(&file) {
        Ok(b) => b,
        Err(_) => {
            let url = cfg.tiles.replace("{z}", &z.to_string()).replace("{x}", &x.to_string()).replace("{y}", &y.to_string());
            let res = app.http.get(&url).header("User-Agent", "MY_DIA").timeout(std::time::Duration::from_secs(15)).send().await
                .map_err(|e| bad(format!("карта недоступна: {e}")))?;
            if !res.status().is_success() { return Err(bad(format!("сервер карты ответил {}", res.status()))); }
            let b = res.bytes().await.map_err(|e| bad(e.to_string()))?;
            if b.len() > 400_000 { return Err(bad("слишком большой тайл")); }
            if let Some(dir) = file.parent() { std::fs::create_dir_all(dir)?; }
            let _ = write_atomic(&file, &b);
            b.to_vec()
        }
    };
    Ok(([(header::CONTENT_TYPE, "image/png")], body).into_response())
}

#[derive(Deserialize)]
pub struct Find { q: String }

/// Поиск места по названию. Запрос уходит на геокодер из config.toml.
pub async fn find(State(app): State<Arc<App>>, Query(f): Query<Find>) -> ApiResult<Json<Value>> {
    let cfg = config::load().map;
    if cfg.geocoder.is_empty() || f.q.trim().is_empty() { return Ok(Json(json!([]))); }
    let res = app.http.get(&cfg.geocoder).query(&[("q", f.q.trim()), ("format", "json"), ("limit", "6"), ("accept-language", "ru")])
        .header("User-Agent", "MY_DIA").timeout(std::time::Duration::from_secs(10)).send().await.map_err(|e| bad(format!("поиск недоступен: {e}")))?;
    let list: Vec<Value> = res.json().await.map_err(|e| bad(e.to_string()))?;
    let pick = |v: &Value, k: &str| v[k].as_str().and_then(|s| s.parse::<f64>().ok());
    Ok(Json(Value::Array(list.iter().filter_map(|v| Some(json!({
        "name": v["display_name"].as_str()?, "lat": pick(v, "lat")?, "lon": pick(v, "lon")?,
    }))).collect())))
}

#[derive(Clone, Deserialize)]
pub struct Pt { lat: f64, lon: f64, #[serde(default)] alt: Option<f64>, #[serde(default)] acc: Option<f64>, #[serde(default)] t: i64 }

#[derive(Default)]
pub struct Track { path: String, name: String, started: i64, pts: Vec<Pt>, meters: f64 }

pub fn meters(a: &Pt, b: &Pt) -> f64 {
    let (p1, p2) = (a.lat.to_radians(), b.lat.to_radians());
    let h = ((p2 - p1) / 2.0).sin().powi(2) + p1.cos() * p2.cos() * ((b.lon - a.lon).to_radians() / 2.0).sin().powi(2);
    12_742_000.0 * h.sqrt().asin()
}

fn geojson(t: &Track) -> Value {
    let coords: Vec<Value> = t.pts.iter().map(|p| json!([p.lon, p.lat, p.alt.unwrap_or(0.0)])).collect();
    json!({ "type": "FeatureCollection", "features": [{
        "type": "Feature",
        "properties": { "name": t.name, "started": t.started, "times": t.pts.iter().map(|p| p.t).collect::<Vec<_>>() },
        "geometry": { "type": "LineString", "coordinates": coords },
    }]})
}

fn status(t: &Track) -> Value {
    json!({ "active": !t.path.is_empty(), "path": t.path, "count": t.pts.len(), "meters": t.meters.round(), "started": t.started,
        "last": t.pts.last().map(|p| json!({ "lat": p.lat, "lon": p.lon, "t": p.t })) })
}

fn save(app: &App, t: &Track) -> ApiResult<()> {
    let full = vault::resolve_writable(&app.vault(), &t.path)?;
    write_atomic(&full, serde_json::to_string(&geojson(t))?.as_bytes())?;
    app.reindex.notify_one();
    Ok(())
}

pub async fn state(State(app): State<Arc<App>>) -> Json<Value> {
    Json(status(&app.track.lock().unwrap_or_else(|e| e.into_inner())))
}

#[derive(Deserialize)]
pub struct Act { action: String, #[serde(default)] name: String, #[serde(default)] points: Vec<Pt> }

/// start — начать новый маршрут, points — добавить точки, stop — закончить.
pub async fn act(State(app): State<Arc<App>>, Json(a): Json<Act>) -> ApiResult<Json<Value>> {
    let cfg = config::load().map;
    let _lock = app.write_lock.lock().await;
    let mut t = app.track.lock().unwrap_or_else(|e| e.into_inner());
    match a.action.as_str() {
        "start" => {
            if !t.path.is_empty() { return Ok(Json(status(&t))); }
            let name = vault::safe_name(if a.name.trim().is_empty() { "Маршрут" } else { a.name.trim() });
            let (rel, _) = vault::free_path(&app.vault(), cfg.tracks_folder.trim_matches('/'), &name, ".geojson")?;
            *t = Track { path: rel, name, started: chrono::Utc::now().timestamp_millis(), ..Default::default() };
            save(&app, &t)?;
        }
        "points" => {
            if t.path.is_empty() { return Err(conflict("запись маршрута не идёт")); }
            for p in a.points {
                if !(-90.0..=90.0).contains(&p.lat) || !(-180.0..=180.0).contains(&p.lon) { continue; }
                if p.acc.is_some_and(|m| m > cfg.track_min_accuracy_m) { continue; }
                let step = t.pts.last().map(|l| meters(l, &p));
                if step.is_some_and(|s| s < cfg.track_min_step_m) { continue; }
                t.meters += step.unwrap_or(0.0);
                t.pts.push(p);
            }
            save(&app, &t)?;
        }
        "stop" => {
            if t.path.is_empty() { return Ok(Json(status(&t))); }
            save(&app, &t)?;
            let done = status(&t);
            *t = Track::default();
            return Ok(Json(json!({ "active": false, "saved": done })));
        }
        _ => return Err(bad("неизвестное действие")),
    }
    Ok(Json(status(&t)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn distance_is_about_right() {
        let a = Pt { lat: 55.7558, lon: 37.6173, alt: None, acc: None, t: 0 };
        let b = Pt { lat: 55.7658, lon: 37.6173, alt: None, acc: None, t: 0 };
        assert!((meters(&a, &b) - 1112.0).abs() < 10.0);
    }
}
