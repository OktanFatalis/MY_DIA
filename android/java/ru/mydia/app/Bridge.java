package ru.mydia.app;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import java.io.File;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONObject;

/** То, что страница настроек может спросить у приложения. */
final class Bridge {
    private final MainActivity app;
    Bridge(MainActivity app) { this.app = app; }

    /** Запрет скриншотов и показа в списке приложений, пока открыт сейф. */
    @JavascriptInterface public void secure(boolean on) {
        app.runOnUiThread(() -> {
            if (on) app.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            else app.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
        });
    }

    /** Голосовая запись: экран не гаснет, а если его выключили кнопкой — запись идёт дальше (RecordService). */
    @JavascriptInterface public void recording(boolean on) {
        app.runOnUiThread(() -> {
            android.content.Intent service = new android.content.Intent(app, RecordService.class);
            if (on) {
                app.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                app.startForegroundService(service);
            } else {
                app.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                app.stopService(service);
            }
        });
    }

    /** Вход по отпечатку (Fingerprint.java). */
    @JavascriptInterface public boolean fingerprintAvailable() { return Fingerprint.available(app); }
    @JavascriptInterface public boolean fingerprintSaved() { return Fingerprint.saved(app); }
    @JavascriptInterface public void fingerprintForget() { Fingerprint.forget(app); }
    @JavascriptInterface public void fingerprintSave(String password) { app.fingerprint(password); }
    @JavascriptInterface public void fingerprintLoad() { app.fingerprint(null); }

    /** Страница показала список чатов. */
    @JavascriptInterface public void ready() { NodeService.shown = true; MainActivity.mark("чаты показаны"); }

    /** Галерея телефона для меню «+» в чате. */
    @JavascriptInterface public boolean galleryAllowed() { return Gallery.allowed(app); }
    @JavascriptInterface public void askGallery() { app.runOnUiThread(app::askGallery); }
    @JavascriptInterface public String galleryRecent(int limit) { return Gallery.recent(app, Math.max(1, Math.min(limit, 200))); }
    @JavascriptInterface public String galleryPhoto(long id) { return Gallery.photo(app, id); }
    @JavascriptInterface public String galleryAlbums() { return Gallery.albums(app); }
    @JavascriptInterface public String galleryAlbum(String bucket, int limit) { return Gallery.recent(app, Math.max(1, Math.min(limit, 300)), bucket); }
    /** Файл базы: системное «Поделиться» и копия в галерею (Pictures/MY_DIA). */
    @JavascriptInterface public void shareFile(String rel) { app.runOnUiThread(() -> Shared.share(app, rel)); }
    @JavascriptInterface public String saveFile(String rel) { return Shared.save(app, rel); }

    /** Буфер обмена: в WebView страница сама не может из него читать. */
    @JavascriptInterface public void copy(String text) {
        app.getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("MY_DIA", text));
    }

    @JavascriptInterface public String paste() {
        ClipData data = app.getSystemService(ClipboardManager.class).getPrimaryClip();
        if (data == null || data.getItemCount() == 0) return "";
        CharSequence text = data.getItemAt(0).coerceToText(app);
        return text == null ? "" : text.toString();
    }

    /** Запись маршрута: службу запускает приложение, пока видно окно (иначе Android не даст доступ к месту). */
    @JavascriptInterface public boolean trackAllowed() { return app.locationGranted(); }

    @JavascriptInterface public void trackAsk() { app.runOnUiThread(app::askLocation); }

    @JavascriptInterface public void trackStart() {
        if (!app.locationGranted()) return;
        app.startForegroundService(new android.content.Intent(app, TrackService.class));
    }

    @JavascriptInterface public void trackStop() {
        if (TrackService.running) app.startService(new android.content.Intent(app, TrackService.class).putExtra("action", "stop"));
    }

    @JavascriptInterface public boolean trackRunning() { return TrackService.running; }

    /** Удаляет скачанную модель телефона (и недокачанную часть), затем перезапускает серверы. */
    @JavascriptInterface public void deleteModel(String id) {
        if (Models.busy || !Models.delete(app, id)) return;
        app.service("restart");
    }

    @JavascriptInterface public String modelsStatus() {
        try {
            JSONArray items = new JSONArray();
            Models.Model chosen = Models.chat(app);
            JSONArray vision = new JSONArray();
            for (Models.Model m : Models.CHATS) {
                Models.Model v = Models.visionOf(m);
                vision.put(new JSONObject().put("id", v.id).put("chat", m.id).put("title", v.title).put("size", v.size)
                    .put("done", Models.done(app, v)).put("wanted", Models.wantsVision(app, m)));
            }
            Models.Model[] every = {Models.EMBEDDING, Models.CHATS[0], Models.CHATS[1], Models.CHATS[2]};
            for (Models.Model m : every) {
                boolean embedding = m == Models.EMBEDDING;
                Process server = embedding ? NodeService.embed : NodeService.chat;
                items.put(new JSONObject().put("id", m.id).put("title", m.title).put("size", m.size).put("done", Models.done(app, m))
                    .put("off", Models.off(app, embedding ? "embed" : "chat"))
                    .put("chat", !embedding).put("selected", embedding || m == chosen)
                    .put("running", (embedding || m == chosen) && NodeService.alive(server)));
            }
            String error = Models.error;
            for (Process p : new Process[] {NodeService.chat, NodeService.embed}) {
                if (p != null && !p.isAlive()) error = "Модель остановилась (код " + p.exitValue() + "), откройте журнал";
            }
            return new JSONObject().put("items", items).put("vision", vision).put("downloading", Models.busy)
                .put("message", Models.message.isEmpty() ? NodeService.status : Models.message).put("error", error).toString();
        } catch (Exception e) {
            return "{\"items\":[],\"error\":\"" + e.getClass().getSimpleName() + "\"}";
        }
    }

    @JavascriptInterface public void chooseModel(String id) { Models.choose(app, id); app.service("restart"); }
    /** Выключатель модели ("chat" или "embed"): выключенная не запускается и не греет телефон. */
    @JavascriptInterface public void power(String what, boolean on) {
        if (!"chat".equals(what) && !"embed".equals(what)) return;
        Models.power(app, what, on);
        app.service("restart");
    }
    /** «Зрение» для чат-модели: выбирает её и качает всё недостающее. */
    @JavascriptInterface public void addVision(String chat) {
        for (Models.Model m : Models.CHATS) {
            if (!m.id.equals(chat)) continue;
            Models.wantVision(app, m, true);
            Models.choose(app, chat);
            app.service("download");
        }
    }
    @JavascriptInterface public void downloadModels() { app.service("download"); }
    @JavascriptInterface public void pauseDownload() { app.service("pause"); }
    @JavascriptInterface public void restartModels() { app.service("restart"); }
    @JavascriptInterface public void importModel() { app.runOnUiThread(app::pickModel); }

    @JavascriptInterface public String log() {
        StringBuilder out = new StringBuilder();
        for (String name : new String[] {"chat.log", "embed.log", "node.log"}) {
            out.append("── ").append(name).append('\n');
            File dir = app.getExternalFilesDir(null);
            try (RandomAccessFile file = new RandomAccessFile(new File(dir != null ? dir : app.getFilesDir(), name), "r")) {
                byte[] tail = new byte[(int) Math.min(file.length(), 2500)];
                file.seek(file.length() - tail.length);
                file.readFully(tail);
                out.append(new String(tail, StandardCharsets.UTF_8)).append('\n');
            } catch (Exception e) {
                out.append("пусто\n");
            }
        }
        return out.toString();
    }
}
