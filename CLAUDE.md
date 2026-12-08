# MY_DIA

Веб-приложение на Rust (axum), создано из шаблона Rust Builder.

- `src/main.rs` — сервер: статика из `static/`, API `/api/*`.
- `src/vault.rs`, `files_api.rs` — файлы; `index.rs`, `search.rs` — индекс и поиск; `chat.rs`, `tools.rs`, `llm/` — ИИ.
- `src/auth.rs` — доступ; `secure.rs` — сейф (сервер не видит ключей); `backup.rs`, `audio.rs`.
- `src/crypt.rs` — шифрование диска (gocryptfs); `sync.rs` — синхронизация нод; `services.rs` — запуск моделей.
- `android/` — приложение (Java + нода и llama-server внутри APK), сборка `android/build-apk.sh`.
- `src/voice.rs` — речь (`flac.rs` — FLAC, `speech.rs` — модель распознавания); `pair.rs` — QR/ссылка; `calendar.rs`, `import.rs`, `index_api.rs`.
- `src/chats.rs` — список чатов; `auto_sync.rs` — режим и сеть синхронизации.
- Интерфейс: чаты — `chat-list.js`, `chat-groups.js`; выделенный текст — `selection.js`, `text-tools.js`; `board-link.js` — связи холста; `press.js` — отклик нажатий.
- `src/transcripts.rs` — расшифровки записей (поиск, правка); `webm.rs` — WebM→Ogg; `local_models.rs` — скачивание и удаление моделей; `whisper/` — сервер Whisper.
- Интерфейс: окна — `dialogs.js` (не `prompt/confirm`); буфер — `clipboard.js`, выделение — `selection.js`; `transcript.js`, `models-ui.js`, `tour.js`, `calendar-swipe.js`.
- `src/tls.rs` — TLS между нодами (постквантовый обмен ключами); `gate.rs` — вход по паролю.
- `src/log.rs` — журнал ноды (`crate::log!`, `log::changed` — только при изменении). Читать: `/api/logs`, с другой ноды роя — `/api/mesh/log`; телефон — `/sdcard/Android/data/ru.mydia.app/files/node.log` (adb).
- Рой нод: `swarm.rs` — ключ из пароля хранилища, знакомство; `mesh.rs` — карта роя и кратчайшие пути; `mesh_net.rs` — свои адреса, маяки в локальной сети, замеры; `relay.rs` — пересылка через ноды; `tunnel.rs` — обратный канал для нод за NAT; `swarm_api.rs` — создать/подключиться/выйти; `pair.rs` — порт роя и QR. Интерфейс — `swarm.js`.
- Интерфейс: `mode-ui.js` — режим хранения; `tour.js` — обучение с подсветкой; `pdf-view.js` — PDF (pdf.js в `static/vendor/pdfjs`); сейф — `vault.js`, `vaults.js`, `vault-docs.js`.
- `src/geo.rs` — тайлы карты, поиск места, запись маршрута. Интерфейс: `map-core.js` (карта на canvas), `map-layers.js`, `map-input.js`, `map-ui.js` (карточки и окно), `map-pick.js` (выбор места), `geo.js` (координаты), `geo-track.js` (запись маршрута); Android — `TrackService.java`.
- `src/docs.rs` — текст из PDF/DOCX; `context.rs` — что добавить к вопросу; `peer.rs` — базы другой ноды.
- Интерфейс: низ чата — `chat-menu.js`, `peer-bases.js`, `camera.js`; вставка в заметки и холст — `insert.js`; `notes-search.js`; телефон и «назад» — `mobile.js`; граф — `graph-input.js`.
- `src/attach.rs` — вложения в чате; `embed.rs` — чьи эмбеддинги у базы; `sync_state.rs` — состояние синхронизации.
- Интерфейс: запись — `js/voice.js`, `recorder-ui.js`; чат — `smooth.js`, `attach.js`, `model-picker.js`; `kanban.js`; плашки настроек — `status-ui.js`.
- `static/index.html`, `static/*.css`, `static/js/` — интерфейс (обычный HTML/CSS/JS, без innerHTML); значки в `js/icons.js`.
- Проверка: `cargo test`. Данные пользователя в `data/` (не в git) — не трогать.
- `config.toml` — параметры (порт, заголовок, числа). Читается на каждый запрос — правки применяются без перезапуска.

Правила:
- У элементов интерфейса — понятные `id` и `class` (по ним Rust Builder находит место в коде по клику).
- Числа и тексты настроек — в `config.toml`, не в коде.
- Файлы ≤ 300 строк.
