#!/usr/bin/env bash
# Запуск Whisper: start.sh <имя папки в models> <порт>
HERE="$(cd "$(dirname "$0")" && pwd)"
NAME="$1"; PORT="$2"
MODEL="$HERE/models/$NAME"; PID="$HERE/$NAME.pid"; LOG="$HERE/$NAME.log"
alive() { curl -sf -m 2 "http://127.0.0.1:$PORT/" >/dev/null; }
alive && { echo "Whisper уже запущен."; exit 0; }
[ -f "$MODEL/model.bin" ] || { echo "Модель не скачана: «Настройки → Модели на устройстве»"; exit 1; }
"$HERE/setup.sh" || exit 1
nohup "$HERE/.venv/bin/python" "$HERE/server.py" "$MODEL" "$PORT" >"$LOG" 2>&1 &
echo $! >"$PID"
for _ in $(seq 1 240); do
  alive && { echo "Whisper запущен."; exit 0; }
  kill -0 "$(cat "$PID")" 2>/dev/null || break
  sleep 1
done
echo "Не запустился, см. $LOG"; tail -15 "$LOG"; exit 1
