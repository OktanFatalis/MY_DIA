//! MediaRecorder браузера кладёт звук Opus в контейнер WebM. Перекладываем те же пакеты в Ogg —
//! без перекодирования и потерь: получается обычный .ogg (Opus), который понимают все плееры.

const SEGMENT: u32 = 0x1853_8067;
const TRACKS: u32 = 0x1654_AE6B;
const TRACK_ENTRY: u32 = 0xAE;
const CLUSTER: u32 = 0x1F43_B675;
const BLOCK_GROUP: u32 = 0xA0;
const EBML: u32 = 0x1A45_DFA3;
const CODEC_ID: u32 = 0x86;
const CODEC_PRIVATE: u32 = 0x63A2;
const SIMPLE_BLOCK: u32 = 0xA3;
const BLOCK: u32 = 0xA1;

/// Число переменной длины: значение и его длина. keep — оставить метку длины (так пишутся идентификаторы).
fn vint(data: &[u8], keep: bool) -> Option<(u64, usize)> {
    let first = *data.first()?;
    let len = first.leading_zeros() as usize + 1;
    if len > 8 || data.len() < len { return None; }
    let mut value = if keep { first as u64 } else { (first as u64) & (0xFF >> len) };
    for b in &data[1..len] { value = value << 8 | *b as u64; }
    Some((value, len))
}

/// Заголовок Opus и пакеты единственной звуковой дорожки.
fn packets(data: &[u8]) -> Option<(Vec<u8>, Vec<&[u8]>)> {
    if data.get(..4) != Some(&EBML.to_be_bytes()[..]) { return None; }
    let (mut at, mut head, mut out, mut opus, mut tracks) = (0usize, None, Vec::new(), false, 0);
    while at < data.len() {
        let Some((id, a)) = vint(&data[at..], true) else { break };
        let Some((size, b)) = vint(&data[at + a..], false) else { break };
        let id = u32::try_from(id).ok()?;
        let body = at + a + b;
        // Внутрь этих элементов просто заходим: у записи браузера их длина часто неизвестна.
        if [SEGMENT, TRACKS, TRACK_ENTRY, CLUSTER, BLOCK_GROUP].contains(&id) {
            if id == TRACK_ENTRY { tracks += 1; }
            at = body;
            continue;
        }
        if size == (1u64 << (7 * b)) - 1 { return None; }
        let end = body.checked_add(usize::try_from(size).ok()?)?;
        // Оборванный конец записи отбрасываем.
        if end > data.len() { break; }
        let content = &data[body..end];
        match id {
            CODEC_ID => opus = content == b"A_OPUS",
            CODEC_PRIVATE => head = Some(content.to_vec()),
            SIMPLE_BLOCK | BLOCK => {
                let (_, t) = vint(content, false)?;
                let flags = *content.get(t + 2)?;
                if flags & 0x06 != 0 { return None; }
                let packet = content.get(t + 3..)?;
                if !packet.is_empty() { out.push(packet); }
            }
            _ => {}
        }
        at = end;
    }
    let head = head.filter(|h| h.starts_with(b"OpusHead"))?;
    (opus && tracks == 1 && !out.is_empty()).then_some((head, out))
}

/// Длительность пакета в отсчётах 48 кГц — по его первому байту (RFC 6716).
fn samples(packet: &[u8]) -> u64 {
    let Some(&toc) = packet.first() else { return 0 };
    let config = (toc >> 3) as usize;
    let size: u64 = match config {
        0..=11 => [480, 960, 1920, 2880][config % 4],
        12..=15 => [480, 960][config % 2],
        _ => [120, 240, 480, 960][config % 4],
    };
    size * match toc & 3 { 0 => 1, 1 | 2 => 2, _ => packet.get(1).map_or(0, |b| (b & 0x3F) as u64) }
}

fn crc(data: &[u8]) -> u32 {
    data.iter().fold(0u32, |mut c, &b| {
        c ^= (b as u32) << 24;
        for _ in 0..8 { c = if c & 0x8000_0000 != 0 { c << 1 ^ 0x04C1_1DB7 } else { c << 1 }; }
        c
    })
}

const SERIAL: u32 = 0x4D59_4449;

fn page(out: &mut Vec<u8>, kind: u8, granule: u64, number: u32, packets: &[&[u8]]) {
    let mut lacing = Vec::new();
    for p in packets {
        lacing.resize(lacing.len() + p.len() / 255, 255u8);
        lacing.push((p.len() % 255) as u8);
    }
    let start = out.len();
    out.extend_from_slice(b"OggS\0");
    out.push(kind);
    out.extend_from_slice(&granule.to_le_bytes());
    for v in [SERIAL, number, 0] { out.extend_from_slice(&v.to_le_bytes()); }
    out.push(lacing.len() as u8);
    out.extend_from_slice(&lacing);
    for p in packets { out.extend_from_slice(p); }
    let sum = crc(&out[start..]);
    out[start + 22..start + 26].copy_from_slice(&sum.to_le_bytes());
}

/// None — это не WebM с одной дорожкой Opus: тогда файл сохраняют как есть.
pub fn to_ogg(webm: &[u8]) -> Option<Vec<u8>> {
    let (head, list) = packets(webm)?;
    // Пакет должен помещаться в одну страницу.
    if head.len() >= 255 * 200 || list.iter().any(|p| p.len() >= 255 * 200) { return None; }
    let mut out = Vec::with_capacity(webm.len() + 4096);
    page(&mut out, 2, 0, 0, &[&head]);
    let mut tags = b"OpusTags".to_vec();
    tags.extend_from_slice(&6u32.to_le_bytes());
    tags.extend_from_slice(b"MY_DIA");
    tags.extend_from_slice(&0u32.to_le_bytes());
    page(&mut out, 0, 0, 1, &[&tags]);
    let (mut from, mut total, mut number) = (0, 0u64, 2);
    while from < list.len() {
        let (mut to, mut segments, mut length) = (from, 0, 0u64);
        // Страница — не длиннее секунды: так перемотка остаётся точной.
        while to < list.len() && segments + list[to].len() / 255 + 1 <= 255 && length < 48_000 {
            segments += list[to].len() / 255 + 1;
            length += samples(list[to]);
            to += 1;
        }
        total += length;
        page(&mut out, if to == list.len() { 4 } else { 0 }, total, number, &list[from..to]);
        (from, number) = (to, number + 1);
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn element(id: &[u8], body: &[u8]) -> Vec<u8> {
        let mut out = id.to_vec();
        out.push(0x01);
        out.extend_from_slice(&(body.len() as u64).to_be_bytes()[1..]);
        out.extend_from_slice(body);
        out
    }

    #[test]
    fn repacks_a_browser_recording() {
        let unknown = [0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF];
        let mut head = b"OpusHead".to_vec();
        head.extend_from_slice(&[1, 1, 0x38, 1, 0x80, 0xBB, 0, 0, 0, 0, 0]);
        let mut data = element(&[0x1A, 0x45, 0xDF, 0xA3], b"");
        data.extend_from_slice(&[0x18, 0x53, 0x80, 0x67]);
        data.extend_from_slice(&unknown);
        let track = [element(&[0x86], b"A_OPUS"), element(&[0x63, 0xA2], &head)].concat();
        data.extend(element(&[0x16, 0x54, 0xAE, 0x6B], &element(&[0xAE], &track)));
        data.extend_from_slice(&[0x1F, 0x43, 0xB6, 0x75]);
        data.extend_from_slice(&unknown);
        // 100 пакетов по 20 мс (CELT, один кадр).
        for _ in 0..100 { data.extend(element(&[0xA3], &[0x81, 0, 0, 0x80, 0xF8, 1, 2, 3])); }
        let ogg = to_ogg(&data).unwrap();
        assert!(ogg.starts_with(b"OggS"));
        let last = ogg.windows(4).rposition(|w| w == b"OggS").unwrap();
        assert_eq!(ogg[last + 5], 4);
        assert_eq!(u64::from_le_bytes(ogg[last + 6..last + 14].try_into().unwrap()), 96_000);
        assert!(to_ogg(b"RIFFjunk").is_none() && to_ogg(&data[..40]).is_none());
    }
}
