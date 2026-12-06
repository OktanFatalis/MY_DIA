#!/usr/bin/env bash
# Запуск MY_DIA на ноутбуке: эмбеддинги, нода и браузер. Ctrl+C останавливает ноду (зашифрованные данные запираются).
set -u
cd "$(dirname "$0")"
EMB="/home/user/Documents/AI_PROGS/MCP_qwen_emb/start.sh"
[ -x "$EMB" ] && "$EMB"
SPEECH="/home/user/Documents/AI_PROGS/Giga/start_http.sh"
[ -x "$SPEECH" ] && "$SPEECH"
# Лёгкая чат-модель. Тяжёлые запускаются сами, когда их выбирают в чате. Без неё: NO_MODEL=1 ./start.sh
LIGHT="/home/user/Documents/AI_PROGS/Qwen3.5/start_4b.sh"
[ -z "${NO_MODEL:-}" ] && [ -x "$LIGHT" ] && "$LIGHT"
PORT="$(sed -n 's/^port *= *//p' config.toml)"
if curl -sf -m 2 -o /dev/null "http://localhost:$PORT/"; then
  echo "Нода уже запущена."; xdg-open "http://localhost:$PORT/" >/dev/null 2>&1; exit 0
fi
cargo build --release || exit 1
( for _ in $(seq 1 40); do curl -sf -m 1 -o /dev/null "http://localhost:$PORT/" && { xdg-open "http://localhost:$PORT/" >/dev/null 2>&1; break; }; sleep 0.5; done ) &
exec ./target/release/MY_DIA
