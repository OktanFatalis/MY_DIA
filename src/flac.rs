//! Упаковка записи в FLAC без потерь.
use crate::voice::Wav;
use flacenc::{component::BitRepr, error::Verify};

/// Коды стандартных частот в заголовке кадра.
fn rate_code(rate: u32) -> Option<u8> {
    [88200, 176400, 192000, 8000, 16000, 22050, 24000, 32000, 44100, 48000, 96000].iter().position(|&r| r == rate).map(|i| i as u8 + 1)
}

fn crc(data: &[u8], width: u32, poly: u32) -> u32 {
    let (top, mask) = (1u32 << (width - 1), (1u32 << width) - 1);
    data.iter().fold(0, |mut c, &b| {
        c ^= u32::from(b) << (width - 8);
        for _ in 0..8 { c = if c & top != 0 { (c << 1) ^ poly } else { c << 1 } & mask; }
        c
    })
}

/// Кодировщик пишет в кадрах «частота — в заголовке файла», а демультиплексор Chrome и WebView
/// тогда не может посчитать время и обрывает воспроизведение. Вписываем частоту в каждый кадр.
fn name_rate(frame: &mut [u8], code: u8) {
    if frame.len() < 8 || frame[2] & 0x0f != 0 { return; }
    frame[2] |= code;
    // Заголовок: 4 байта, номер кадра (как в UTF-8), при особом размере блока ещё 1–2 байта, затем CRC-8.
    let number = (frame[4].leading_ones() as usize).max(1);
    let block = match frame[2] >> 4 { 6 => 1, 7 => 2, _ => 0 };
    let at = 4 + number + block;
    frame[at] = crc(&frame[..at], 8, 0x07) as u8;
    let end = frame.len() - 2;
    let sum = crc(&frame[..end], 16, 0x8005) as u16;
    frame[end..].copy_from_slice(&sum.to_be_bytes());
}

fn bytes(part: &impl BitRepr) -> Result<Vec<u8>, String> {
    let mut sink = flacenc::bitsink::ByteSink::new();
    part.write(&mut sink).map_err(|e| format!("FLAC: {e:?}"))?;
    Ok(sink.as_slice().to_vec())
}

pub fn encode(w: &Wav) -> Result<Vec<u8>, String> {
    let config = flacenc::config::Encoder::default().into_verified().map_err(|_| "настройки FLAC")?;
    let mut samples: Vec<i32> = w.pcm.iter().map(|&s| s as i32).collect();
    // Кодировщик дописывает последний блок нулями, а в заголовке оставляет исходную длину —
    // такой файл часть плееров не открывает. Дополняем тишиной сами (меньше 0,5 с), и длины сходятся.
    let block = config.block_size * w.channels as usize;
    samples.resize(samples.len().div_ceil(block).max(1) * block, 0);
    let source = flacenc::source::MemSource::from_samples(&samples, w.channels as usize, 16, w.rate as usize);
    let stream = flacenc::encode_with_fixed_block_size(&config, source, config.block_size).map_err(|e| format!("FLAC: {e:?}"))?;
    let mut out = bytes(&stream)?;
    let Some(code) = rate_code(w.rate) else { return Ok(out) };
    let lengths = (0..stream.frame_count()).map(|i| bytes(stream.frame(i).ok_or("нет кадра FLAC")?).map(|b| b.len())).collect::<Result<Vec<_>, String>>()?;
    let mut at = out.len() - lengths.iter().sum::<usize>();
    for len in lengths {
        name_rate(&mut out[at..at + len], code);
        at += len;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voice;

    #[test]
    fn frames_carry_the_rate_and_lengths_agree() {
        let pcm: Vec<i16> = (0..700_000).map(|i| ((i % 97) * 200) as i16).collect();
        // Много кадров: проверяются и однобайтовые, и двухбайтовые номера.
        for n in [1, 100, 4096, 4097, 16007, 700_000] {
            let packed = encode(&voice::parse(&voice::wav(&pcm[..n])).unwrap()).unwrap();
            assert_eq!(&packed[..4], b"fLaC");
            let total = u64::from_be_bytes(packed[18..26].try_into().unwrap()) & ((1 << 36) - 1);
            assert_eq!(total as usize, n.div_ceil(4096) * 4096);
            // Первый кадр: 4 байта метки, 4 заголовка и 34 байта STREAMINFO; частота 16 кГц — код 5.
            assert_eq!((packed[42], packed[44] & 0x0f), (0xff, 5));
            assert_eq!(packed[47], crc(&packed[42..47], 8, 0x07) as u8);
        }
        assert_eq!(crc(b"123456789", 8, 0x07), 0xf4);
        assert_eq!(crc(b"123456789", 16, 0x8005), 0xfee8);
    }
}
