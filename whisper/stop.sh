#!/usr/bin/env bash
# Остановка: stop.sh <имя модели>
HERE="$(cd "$(dirname "$0")" && pwd)"
FILE="$HERE/$1.pid"
PID="$(cat "$FILE" 2>/dev/null)"
if [ -n "$PID" ] && grep -qa "server.py" "/proc/$PID/cmdline" 2>/dev/null; then
  kill "$PID"; for _ in $(seq 1 50); do kill -0 "$PID" 2>/dev/null || break; sleep 0.2; done; echo "Whisper остановлен."
else echo "Whisper не запущен."; fi
rm -f "$FILE"
