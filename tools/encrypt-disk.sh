#!/usr/bin/env bash
# Переводит папку данных (по умолчанию data и data.spaces) в зашифрованную: ключ хранит связка ключей,
# нода открывает папки сама. Нода должна быть остановлена. KEY_CMD — программа ключа (для проверок).
set -euo pipefail
cd "${APP_DIR:-$(dirname "$0")/..}"
KEY_CMD=${KEY_CMD:-tools/disk-key.py}
KEY="$($KEY_CMD create)"
[ -n "$KEY" ] || { echo "нет ключа"; exit 1; }
for dir in data data.spaces; do
  [ -f "$dir.enc/gocryptfs.conf" ] && { echo "$dir уже зашифрована"; continue; }
  mkdir -p "$dir"
  plain="$dir.plain-$$"
  mv "$dir" "$plain"
  mkdir "$dir" "$dir.enc"
  gocryptfs -init -q -passfile <(printf '%s' "$KEY") "$dir.enc"
  gocryptfs -q -passfile <(printf '%s' "$KEY") "$dir.enc" "$dir"
  cp -a "$plain/." "$dir/"
  diff -r "$plain" "$dir"            # копия проверена — открытые файлы можно убрать
  if [ "$dir" = data ] && [ -f data/secrets.json ]; then
    ( umask 077; python3 -I -c 'import json; print(json.load(open("data/secrets.json"))["token"], end="")' > data.token )
  fi
  touch "$dir.autokey"
  fusermount3 -u "$dir"
  rm -rf -- "$plain"
  echo "$dir зашифрована"
done
