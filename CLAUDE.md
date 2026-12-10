# MY_DIA

Веб-приложение на Rust (axum), создано из шаблона Rust Builder.

- `src/main.rs` — сервер: статика из `static/`, API `/api/*`.
- `src/vault.rs`, `files_api.rs` — файлы; `index.rs`, `search.rs` — индекс и поиск; `chat.rs`, `tools.rs`, `llm/` — ИИ.
- `src/auth.rs` — доступ; `secure.rs` — сейф (сервер не видит ключей); `backup.rs`, `audio.rs`.
- `src/crypt.rs` — шифрование диска (gocryptfs); `sync.rs` — синхронизация нод; `services.rs` — запуск моделей.
- `android/` — приложение (Java + нода и llama-server внутри APK), сборка `android/build-apk.sh`.
- `src/voice.rs` — речь (`flac.rs` — FLAC, `speech.rs` — модель распознавания); `pair.rs` — QR/ссылка; `calendar.rs`, `import.rs`, `index_api.rs`.
- `src/chats.rs` — список чатов; `auto_sync.rs` — режим и сеть синхронизации.
- Чаты-папки (как в мессенджере): `src/rooms.rs` — `chats/<название>/{chat.md,chat.json,files/}`, вид (ИИ/заметки), поиск по вложениям; `sync_scope.rs` — хранение чата только на выбранных нодах (остальные лишь пересылают); `sync_plan.rs` — трёхсторонний план. Интерфейс — `rooms.js` (создание, изменение, хранение), `room-info.js` (профиль, значок, меню «+»), `chat-media.js` (общие медиа), `chat-find.js` (поиск в чате), `chat-dates.js` (плашки дней, календарь), `lightbox.js` (фото на весь экран), `send-files.js` (сжатие фото, оригиналы, аудиофайл → текст), `attach-sheet.js` (меню «+»: галерея телефона — `android/…/Gallery.java`, кнопки вложений), `chat-bubble.js` (альбомы, время в пузыре), `board-card.js` (холст в чате); окна в духе Telegram — `tg-ui.js`, `tg.css`, лента — `tg-chat.css`.
- Интерфейс: чаты — `chat-list.js`, `chat-groups.js`; выделенный текст — `selection.js`, `text-tools.js`; `board-link.js` — связи холста; `press.js` — отклик нажатий.
- `src/transcripts.rs` — расшифровки записей (поиск, правка); `webm.rs` — WebM→Ogg; `local_models.rs` — скачивание и удаление моделей; `whisper/` — сервер Whisper.
- Интерфейс: окна — `dialogs.js` (не `prompt/confirm`); буфер — `clipboard.js`, выделение — `selection.js`; `transcript.js`, `models-ui.js`, `tour.js`, `calendar-swipe.js`.
- `src/tls.rs` — TLS между нодами (постквантовый обмен ключами); `gate.rs` — вход по паролю.
- `src/log.rs` — журнал ноды (`crate::log!`, `log::changed` — только при изменении). Читать: `/api/logs`, с другой ноды роя — `/api/mesh/log`; телефон — `/sdcard/Android/data/ru.mydia.app/files/node.log` (adb).
- Рой нод: `swarm.rs` — ключ из пароля хранилища, знакомство; `mesh.rs` — карта роя и кратчайшие пути; `mesh_net.rs` — свои адреса, маяки в локальной сети, замеры; `relay.rs` — пересылка через ноды; `tunnel.rs` — обратный канал для нод за NAT; `swarm_api.rs` — создать/подключиться/выйти; `pair.rs` — порт роя и QR. Интерфейс — `swarm.js`.
- Интерфейс: `mode-ui.js` — режим хранения; `tour.js` — обучение с подсветкой; `pdf-view.js` — PDF (pdf.js в `static/vendor/pdfjs`); сейф — `vault.js`, `vaults.js`, `vault-docs.js`.
- `src/geo.rs` — тайлы карты, поиск места, запись маршрута. Интерфейс: `map-core.js` (карта на canvas), `map-layers.js`, `map-input.js`, `map-ui.js` (карточки и окно), `map-pick.js` (выбор места), `geo.js` (координаты), `geo-track.js` (запись маршрута); Android — `TrackService.java`.
- `src/docs.rs` — текст из PDF/DOCX; `context.rs` — что добавить к вопросу (при «только календарь» — список событий); `peer.rs` — базы другой ноды.
- Интерфейс: низ чата — `chat-menu.js`, `peer-bases.js`, `camera.js`; вставка в заметки и холст — `insert.js`; `notes-search.js`; телефон и «назад» — `mobile.js`; граф — `graph-input.js`.
- Harness (Claude Code, Qwen Code): `harness.rs` (раздел `[harness]`), `llm/claude_code.rs`, `llm/qwen_code.rs`, `terminal.rs` + `js/terminal.js` (терминальный вид; с телефона — `terminal_remote.rs`: пароль пространства, только прямая связь, только ноутбук; xterm.js в `static/vendor/xterm`). Доступ «Компьютер» в чате: Claude Code — команды в авто-режиме; Qwen Code — только файлы (команды без подтверждения не давать). Настройки: «Модели» — `models-ui.js` и `manage.rs` (модели всех устройств), «Векторизация данных» — `vectorCard` в `settings.js`. Голос в календаре — `calendar_ask.rs`, `calendar-voice.js`.
- `src/calendar_tools.rs` — инструменты ИИ для календаря (создать, изменить, удалить, длительность, повтор); `record-guard.js` и `RecordService.java` — запись не обрывается при выключенном экране и запирании.
- `src/images.rs` — фото в AV1 (AVIF) на ноде + JPEG-копия `.preview.jpg` для ИИ; `chat_ops.rs` — удалить/изменить/переслать сообщения, доставка вложений по нодам; `transfers.rs` — ход передачи файлов. Интерфейс: `msg-select.js` (выделение сообщений), `media-prefs.js` (сжатие, вид загрузки), `delivery-ui.js` (полоски/кольца по нодам), `tg-select.css`; Android — `Shared.java` (поделиться, сохранить в галерею).
- `src/attach.rs` — вложения в чате; `embed.rs` — чьи эмбеддинги у базы; `sync_state.rs` — состояние синхронизации.
- Интерфейс: запись — `js/voice.js`, `recorder-ui.js`; чат — `smooth.js`, `attach.js`, `model-picker.js`; `kanban.js`; плашки настроек — `status-ui.js`.
- `src/spaces.rs` — пространства (`data.spaces/`, логин и пароль, смена с перезапуском ноды), интерфейс — `spaces.js`. `src/devices.rs` — устройства роя и состояния моделей (off/idle/busy), интерфейс — `devices.js`; `src/qr.rs`, `qr.js` — подключение по QR без пароля (QR только на открытом устройстве); `login.js` и `Fingerprint.java` — запоминание логина и вход по отпечатку; `remote_speech.rs` — распознавание на другом устройстве и выключатели его моделей; открытого режима нет, на ноутбуке диск открывается ключом из связки (`tools/disk-key.py`, метка `data.autokey`); `speech-menu.js` — модель и язык распознавания; `contrast.css` — фон чата.
- `static/index.html`, `static/*.css`, `static/js/` — интерфейс (обычный HTML/CSS/JS, без innerHTML); значки в `js/icons.js`.
- Проверка: `cargo test`. Данные пользователя в `data/` (не в git) — не трогать.
- `config.toml` — параметры (порт, заголовок, числа). Читается на каждый запрос — правки применяются без перезапуска.

Правила:
- У элементов интерфейса — понятные `id` и `class` (по ним Rust Builder находит место в коде по клику).
- Числа и тексты настроек — в `config.toml`, не в коде.
- Файлы ≤ 300 строк.
