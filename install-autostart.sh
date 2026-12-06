#!/usr/bin/env bash
# Нода будет запускаться сама при входе в систему. Убрать: ./install-autostart.sh remove
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
UNIT="$HOME/.config/systemd/user/mydia.service"
if [ "${1:-}" = "remove" ]; then
  systemctl --user disable --now mydia.service; rm -f "$UNIT"; systemctl --user daemon-reload; echo "Автозапуск убран."; exit 0
fi
cd "$HERE" && cargo build --release
mkdir -p "$(dirname "$UNIT")"
cat > "$UNIT" <<EOF
[Unit]
Description=MY_DIA

[Service]
WorkingDirectory=$HERE
ExecStartPre=-/home/user/Documents/AI_PROGS/MCP_qwen_emb/start.sh
ExecStart=$HERE/target/release/MY_DIA
Restart=on-failure

[Install]
WantedBy=default.target
EOF
systemctl --user daemon-reload
systemctl --user enable --now mydia.service
echo "Готово: http://localhost:8090"
