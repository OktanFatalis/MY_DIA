//! Движки распознавания речи: HTTP-сервер (ноутбук), постоянный процесс (телефон) или разовая программа.
//! Возвращают текст и, если движок умеет, время каждого слова.
use crate::{config, util::random_hex, App};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{process::Stdio, time::Duration};
use tokio::{io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines}, process::{Child, ChildStdin, ChildStdout, Command}};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Word { pub w: String, pub s: f32, pub e: f32 }

#[derive(Default)]
pub struct Heard { pub text: String, pub words: Vec<Word> }

/// Склеивает куски слов sherpa-onnx (новое слово начинается с пробела).
fn from_tokens(tokens: &[String], times: &[f32]) -> Vec<Word> {
    let mut words: Vec<Word> = Vec::new();
    for (token, &at) in tokens.iter().zip(times) {
        let fresh = token.starts_with(' ') || token.starts_with('▁') || words.is_empty();
        let piece = token.trim_start_matches([' ', '▁']);
        match words.last_mut() {
            Some(last) if !fresh || piece.is_empty() => { last.w.push_str(piece); last.e = at + 0.12; }
            _ if !piece.is_empty() => words.push(Word { w: piece.into(), s: at, e: at + 0.12 }),
            _ => {}
        }
    }
    words
}

pub fn from_json(v: &Value) -> Option<Heard> {
    let text = v["text"].as_str()?.trim().to_string();
    let words = if v["words"].as_array().is_some_and(|w| !w.is_empty()) {
        serde_json::from_value(v["words"].clone()).unwrap_or_default()
    } else {
        let tokens: Vec<String> = serde_json::from_value(v["tokens"].clone()).unwrap_or_default();
        let times: Vec<f32> = serde_json::from_value(v["timestamps"].clone()).unwrap_or_default();
        from_tokens(&tokens, &times)
    };
    Some(Heard { text, words })
}

/// Строка JSON с полем text в выводе программы, иначе весь stdout.
pub fn parse_output(stdout: &str, stderr: &str) -> Heard {
    stdout.lines().chain(stderr.lines()).rev()
        .filter_map(|l| serde_json::from_str::<Value>(l.trim()).ok())
        .find_map(|v| from_json(&v))
        .unwrap_or_else(|| Heard { text: stdout.trim().to_string(), words: Vec::new() })
}

pub fn expand(arg: &str) -> String {
    let var = |n: &str| std::env::var(n).unwrap_or_default();
    arg.replace("{lib}", &var("MYDIA_LIB")).replace("{files}", &var("MYDIA_FILES")).replace("{home}", &var("HOME"))
}

/// Программа, один раз загрузившая модель: получает путь к WAV строкой, отвечает строкой JSON.
pub struct Daemon { argv: Vec<String>, _child: Child, input: ChildStdin, output: Lines<BufReader<ChildStdout>> }

fn spawn(argv: &[String]) -> Result<Daemon, String> {
    let (program, args) = argv.split_first().ok_or("распознавание не настроено")?;
    let mut child = Command::new(expand(program)).args(args.iter().map(|a| expand(a)))
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true)
        .spawn().map_err(|e| format!("{program}: {e}"))?;
    let input = child.stdin.take().ok_or("нет ввода")?;
    let output = BufReader::new(child.stdout.take().ok_or("нет вывода")?).lines();
    Ok(Daemon { argv: argv.to_vec(), _child: child, input, output })
}

async fn ask(app: &App, argv: &[String], path: &str) -> Result<Heard, String> {
    let mut slot = app.asr.lock().await;
    // Другой язык — это другие аргументы программы: запускаем её заново.
    if slot.as_ref().is_none_or(|d| d.argv != argv) { *slot = Some(spawn(argv)?); }
    let daemon = slot.as_mut().ok_or("распознавание не запустилось")?;
    let exchange = async {
        daemon.input.write_all(format!("{path}\n").as_bytes()).await.ok()?;
        daemon.input.flush().await.ok()?;
        while let Ok(Some(line)) = daemon.output.next_line().await {
            if let Ok(v) = serde_json::from_str::<Value>(&line) { return Some(v); }
        }
        None
    };
    match tokio::time::timeout(Duration::from_secs(120), exchange).await.ok().flatten() {
        Some(v) => from_json(&v).ok_or_else(|| v["error"].as_str().unwrap_or("ошибка распознавания").to_string()),
        None => { *slot = None; Err("программа распознавания перестала отвечать".into()) }
    }
}

pub fn available(app: &App) -> bool {
    if crate::remote_speech::chosen(app).is_some() { return true; }
    let cfg = crate::speech::config(app).transcribe;
    !cfg.url.is_empty() || !cfg.command.is_empty() || !cfg.server.is_empty()
}

/// lang — «ru», «en»… или пусто. Модели без выбора языка (GigaAM) подсказку не читают.
pub async fn recognize(app: &App, wav: Vec<u8>, lang: &str) -> Result<Heard, String> {
    if let Some(heard) = crate::remote_speech::recognize(app, wav.clone(), lang).await { return heard; }
    recognize_with(app, crate::speech::config(app).transcribe, wav, lang).await
}

/// Распознаёт заданной моделью этого устройства.
pub async fn recognize_with(app: &App, cfg: config::Transcribe, wav: Vec<u8>, lang: &str) -> Result<Heard, String> {
    if cfg.url.is_empty() && crate::speech::off(app) { return Err("распознавание речи выключено — включите его в «Настройках»".into()); }
    if !cfg.url.is_empty() {
        let res = app.http.post(&cfg.url).header("content-type", "audio/wav").header("x-language", lang).body(wav)
            .timeout(Duration::from_secs(300)).send().await
            .map_err(|_| "распознавание речи не запущено (Настройки → Локальные серверы)".to_string())?;
        let ok = res.status().is_success();
        let body: Value = res.json().await.map_err(|e| e.without_url().to_string())?;
        return if ok { from_json(&body).ok_or_else(|| "непонятный ответ распознавания".into()) }
            else { Err(body["error"].as_str().unwrap_or("ошибка распознавания").to_string()) };
    }
    let file = app.data.join(format!("voice-{}.wav", random_hex(6)));
    std::fs::write(&file, wav).map_err(|e| e.to_string())?;
    let mut cfg = cfg;
    for arg in cfg.server.iter_mut().chain(cfg.command.iter_mut()) { *arg = arg.replace("{lang}", lang); }
    let result = local(app, &cfg, &file.to_string_lossy()).await;
    let _ = std::fs::remove_file(&file);
    result
}

async fn local(app: &App, cfg: &config::Transcribe, path: &str) -> Result<Heard, String> {
    if !cfg.server.is_empty() {
        // Если постоянная программа не смогла — пробуем разовый запуск.
        match ask(app, &cfg.server, &std::path::absolute(path).map_err(|e| e.to_string())?.to_string_lossy()).await {
            Ok(h) => return Ok(h),
            Err(e) if cfg.command.is_empty() => return Err(e),
            Err(e) => eprintln!("распознавание: {e}"),
        }
    }
    let (program, args) = cfg.command.split_first().ok_or("распознавание речи не настроено")?;
    let args: Vec<String> = args.iter().map(|a| expand(a).replace("{wav}", path)).collect();
    let run = Command::new(expand(program)).args(args).kill_on_drop(true).output();
    let out = tokio::time::timeout(Duration::from_secs(300), run).await
        .map_err(|_| "распознавание не уложилось в 5 минут")?.map_err(|e| format!("{program}: {e}"))?;
    let (stdout, stderr) = (String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    if !out.status.success() {
        let tail = stderr.lines().rev().take(3).collect::<Vec<_>>().join(" ");
        return Err(format!("распознавание завершилось с ошибкой ({}) {tail}", out.status));
    }
    Ok(parse_output(&stdout, &stderr))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_sherpa_output_with_words() {
        let h = parse_output("", "loading\n{\"text\": \" Привет мир\", \"tokens\": [\" При\", \"вет\", \" мир\"], \"timestamps\": [0.1, 0.3, 0.8]}\nElapsed");
        assert_eq!(h.text, "Привет мир");
        assert_eq!(h.words.iter().map(|w| w.w.as_str()).collect::<Vec<_>>(), ["Привет", "мир"]);
        assert!((h.words[1].s - 0.8).abs() < 1e-6);
        assert_eq!(parse_output(" просто текст \n", "").text, "просто текст");
    }
}
