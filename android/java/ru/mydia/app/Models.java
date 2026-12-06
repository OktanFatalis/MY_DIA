package ru.mydia.app;

import android.content.Context;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

/** Модели телефона: загрузка с докачкой и проверкой суммы или копирование из файла. Всё состояние видно в настройках. */
final class Models {
    static final class Model {
        final String id, title, repo, name, sha256;
        final long size;
        Model(String id, String title, String repo, String name, long size, String sha256) {
            this.id = id; this.title = title; this.repo = repo; this.name = name; this.size = size; this.sha256 = sha256;
        }
    }

    /** Q4_0 на ARM считается заметно быстрее других квантований: llama.cpp перепаковывает его под i8mm. */
    static final Model[] CHATS = {
        new Model("fast", "Qwen3.5-0.8B · самая быстрая", "unsloth/Qwen3.5-0.8B-GGUF", "Qwen3.5-0.8B-Q4_0.gguf", 507154688L,
            "444406ddd926550c724ec18d5120a9d40ded44908a063b0e66e9a7e5464c652c"),
        new Model("balanced", "Qwen3.5-2B · быстрая", "unsloth/Qwen3.5-2B-GGUF", "Qwen3.5-2B-Q4_0.gguf", 1214873856L,
            "cd70221bebaee0503e0f6717e174250cd7825aa88438b3aabec9ad55731d9bb1"),
        new Model("smart", "Qwen3.5-4B · умная, медленная", "unsloth/Qwen3.5-4B-GGUF", "Qwen3.5-4B-Q4_K_M.gguf", 2740937888L,
            "00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4"),
    };
    /** Та же модель эмбеддингов, что и на ноутбуке. */
    static final Model EMBEDDING = new Model("embed", "Qwen3-Embedding · поиск", "Qwen/Qwen3-Embedding-0.6B-GGUF", "Qwen3-Embedding-0.6B-Q8_0.gguf", 639150592L,
        "06507c7b42688469c4e7298b0a1e16deff06caf291cf0a5b278c308249c3e439");

    /** Выбранная чат-модель. Пока выбор не сделан — быстрая, но уже скачанную прежнюю не бросаем. */
    static Model chat(Context c) {
        String id = c.getSharedPreferences("models", 0).getString("chat", "");
        for (Model m : CHATS) if (m.id.equals(id)) return m;
        for (Model m : CHATS) if (ready(c, m)) return m;
        return CHATS[1];
    }

    static void choose(Context c, String id) { c.getSharedPreferences("models", 0).edit().putString("chat", id).apply(); }
    static boolean off(Context c, String what) { return c.getSharedPreferences("models", 0).getBoolean("off_" + what, false); }
    static void power(Context c, String what, boolean on) { c.getSharedPreferences("models", 0).edit().putBoolean("off_" + what, !on).apply(); }
    static Model[] wanted(Context c) { return new Model[] {EMBEDDING, chat(c)}; }

    static boolean delete(Context c, String id) {
        for (Model m : new Model[] {EMBEDDING, CHATS[0], CHATS[1], CHATS[2]}) {
            if (!m.id.equals(id)) continue;
            boolean full = file(c, m).delete(), half = part(c, m).delete();
            error = "";
            message = "";
            return full || half;
        }
        return false;
    }

    static volatile boolean busy, cancel;
    static volatile String message = "", error = "";

    static File file(Context c, Model m) { return new File(new File(c.getFilesDir(), "models"), m.name); }
    private static File part(Context c, Model m) { return new File(file(c, m).getPath() + ".part"); }
    static boolean ready(Context c, Model m) { return file(c, m).length() == m.size; }
    static boolean present(Context c) { return ready(c, chat(c)) && ready(c, EMBEDDING); }
    static long done(Context c, Model m) { return ready(c, m) ? m.size : Math.min(part(c, m).length(), m.size - 1); }

    static void download(Context c) {
        cancel = false;
        error = "";
        try {
            for (Model m : wanted(c)) fetch(c, m);
            message = "";
        } catch (InterruptedException e) {
            message = "Остановлено";
        } catch (Exception e) {
            message = "";
            error = "Не удалось скачать: " + e.getMessage();
        }
    }

    private static void fetch(Context c, Model m) throws Exception {
        if (ready(c, m)) return;
        file(c, m).getParentFile().mkdirs();
        long free = file(c, m).getParentFile().getUsableSpace(), need = m.size - part(c, m).length();
        if (free < need + 200_000_000L) throw new IOException("мало места: нужно ещё " + (need / 1000000) + " МБ");
        message = "Подключаюсь к huggingface.co…";
        for (int attempt = 0; part(c, m).length() < m.size; attempt++) {
            try {
                receive(m, part(c, m));
            } catch (IOException e) {
                if (attempt >= 8) throw e;
                message = "Связь прервалась (" + e.getMessage() + "), повторяю…";
                Thread.sleep(4000);
            }
            if (cancel) throw new InterruptedException();
        }
        accept(c, m, part(c, m));
    }

    private static void receive(Model m, File part) throws IOException {
        long done = part.length();
        HttpURLConnection http = (HttpURLConnection) new URL("https://huggingface.co/" + m.repo + "/resolve/main/" + m.name).openConnection();
        http.setConnectTimeout(20000);
        http.setReadTimeout(40000);
        if (done > 0) http.setRequestProperty("Range", "bytes=" + done + "-");
        int code = http.getResponseCode();
        if (code != 200 && code != 206) throw new IOException("сервер ответил " + code);
        if (code == 200) done = 0;
        try (InputStream in = http.getInputStream(); RandomAccessFile out = new RandomAccessFile(part, "rw")) {
            out.setLength(done);
            out.seek(done);
            byte[] buffer = new byte[1 << 17];
            long start = System.currentTimeMillis(), from = done;
            for (int n; !cancel && (n = in.read(buffer)) > 0; ) {
                out.write(buffer, 0, n);
                done += n;
                long seconds = Math.max(1, (System.currentTimeMillis() - start) / 1000);
                message = m.name + " · " + done * 100 / m.size + "% · " + (done - from) / seconds / 1000000 + " МБ/с";
            }
        } finally {
            http.disconnect();
        }
    }

    /** Проверяет сумму и ставит файл на место. */
    private static void accept(Context c, Model m, File part) throws Exception {
        message = "Проверяю " + m.name + "…";
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(part)) {
            byte[] buffer = new byte[1 << 20];
            for (int n; (n = in.read(buffer)) > 0; ) digest.update(buffer, 0, n);
        }
        StringBuilder hex = new StringBuilder();
        for (byte b : digest.digest()) hex.append(String.format("%02x", b));
        if (!hex.toString().equals(m.sha256)) {
            part.delete();
            throw new IOException("файл повреждён: " + m.name);
        }
        if (!part.renameTo(file(c, m))) throw new IOException("не удалось сохранить " + m.name);
    }

    /** Модель из файла, скачанного браузером или перенесённого по кабелю. Узнаётся по размеру. */
    static void importFrom(Context c, InputStream source) {
        error = "";
        File temp = new File(c.getFilesDir(), "import.part");
        try (InputStream in = source; RandomAccessFile out = new RandomAccessFile(temp, "rw")) {
            out.setLength(0);
            byte[] buffer = new byte[1 << 20];
            long total = 0;
            for (int n; (n = in.read(buffer)) > 0; ) {
                out.write(buffer, 0, n);
                total += n;
                message = "Копирую файл: " + total / 1000000 + " МБ";
            }
            Model[] every = {EMBEDDING, CHATS[0], CHATS[1], CHATS[2]};
            for (Model m : every) {
                if (m.size == total) {
                    file(c, m).getParentFile().mkdirs();
                    accept(c, m, temp);
                    message = "";
                    return;
                }
            }
            throw new IOException("это не одна из моделей приложения");
        } catch (Exception e) {
            message = "";
            error = e.getMessage();
            temp.delete();
        }
    }
}
