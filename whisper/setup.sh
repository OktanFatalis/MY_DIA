#!/usr/bin/env bash
# Один раз ставит faster-whisper в whisper/.venv. Нужен интернет.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
PY="$HERE/.venv/bin/python"
[ -x "$PY" ] && "$PY" -c "import faster_whisper" 2>/dev/null && exit 0
UV="$(command -v uv || echo "$HOME/.local/bin/uv")"
if [ -x "$UV" ]; then
  [ -x "$PY" ] || "$UV" venv "$HERE/.venv"
  "$UV" pip install --python "$PY" faster-whisper
else
  [ -x "$PY" ] || python3 -m venv "$HERE/.venv"
  "$PY" -m pip install faster-whisper
fi
