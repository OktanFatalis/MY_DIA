package ru.mydia.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.res.AssetManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.IBinder;
import android.util.Log;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

/** Держит на телефоне ноду и серверы моделей, пока приложение работает. */
public class NodeService extends Service {
    static final int NODE_PORT = 8090;
    static volatile Process node, chat, embed;
    static volatile String token = "";
    static volatile String status = "";
    private static final List<Process> children = new ArrayList<>();
    private Thread worker, downloader;

    @Override public IBinder onBind(Intent intent) { return null; }

    private ConnectivityManager.NetworkCallback network;

    /** Нода не знает, по какой сети идёт связь, — записываем это для неё в файл. */
    private void watchNetwork() {
        if (network != null) return;
        ConnectivityManager manager = getSystemService(ConnectivityManager.class);
        network = new ConnectivityManager.NetworkCallback() {
            @Override public void onCapabilitiesChanged(Network n, NetworkCapabilities c) {
                boolean free = c.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) && !c.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR);
                writeNetwork(free ? "wifi" : "mobile");
            }
            @Override public void onLost(Network n) { writeNetwork("none"); }
        };
        if (manager.getActiveNetwork() == null) writeNetwork("none");
        manager.registerDefaultNetworkCallback(network);
    }

    private void writeNetwork(String kind) {
        try {
            File file = new File(getFilesDir(), "data/network");
            file.getParentFile().mkdirs();
            Files.write(file.toPath(), kind.getBytes(StandardCharsets.UTF_8));
        } catch (IOException e) {
            Log.e("mydia", "network", e);
        }
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        startForeground(1, notification("Нода работает", -1));
        watchNetwork();
        String action = intent == null ? null : intent.getStringExtra("action");
        if ("pause".equals(action)) Models.cancel = true;
        if ("restart".equals(action)) stopModels();
        // Нода запускается всегда и сразу: загрузка моделей идёт рядом и видна в настройках.
        if (worker == null || !worker.isAlive()) {
            worker = new Thread(this::launchAll);
            worker.start();
        }
        if ("download".equals(action) && (downloader == null || !downloader.isAlive())) {
            Models.busy = true;
            downloader = new Thread(() -> {
                watch();
                Models.download(this);
                Models.busy = false;
                // Скачанное «зрение» подхватывается только новым запуском сервера модели.
                if (Models.ready(this, Models.visionOf(Models.chat(this)))) stopModels();
                launchAll();
            });
            downloader.start();
        }
        return START_NOT_STICKY;
    }

    private Notification notification(String text, int percent) {
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel("node", "MY_DIA", NotificationManager.IMPORTANCE_LOW));
        Notification.Builder builder = new Notification.Builder(this, "node").setContentTitle("MY_DIA").setContentText(text)
            .setSmallIcon(getResources().getIdentifier("ic_stat", "drawable", getPackageName())).setOnlyAlertOnce(true);
        if (percent >= 0) builder.setProgress(100, percent, false);
        return builder.build();
    }

    /** Пока идёт загрузка, прогресс виден и в шторке. */
    private void watch() {
        new Thread(() -> {
            NotificationManager manager = getSystemService(NotificationManager.class);
            while (Models.busy) {
                long done = 0, size = 0;
                for (Models.Model m : Models.wanted(this)) { done += Models.done(this, m); size += m.size; }
                manager.notify(1, notification("Загрузка моделей", (int) (done * 100 / size)));
                try { Thread.sleep(1500); } catch (InterruptedException e) { return; }
            }
            manager.notify(1, notification(Models.error.isEmpty() ? "Нода работает" : Models.error, -1));
        }).start();
    }

    private synchronized void launchAll() {
        try {
            startNode(this);
            waitForInterface();
            startModels();
            status = "";
        } catch (Exception e) {
            Log.e("mydia", "start", e);
            status = "Ошибка: " + e.getMessage();
            Models.error = status;
        }
    }

    /** Страница показала чаты (или прошло слишком долго — например, ждёт пароль). */
    static volatile boolean shown;

    /** Загрузка модели занимает все быстрые ядра и диск: сначала даём открыться интерфейсу. */
    private void waitForInterface() throws InterruptedException {
        for (int i = 0; i < 80 && !shown; i++) Thread.sleep(100);
        shown = true;
    }

    private static String random() {
        byte[] bytes = new byte[24];
        new SecureRandom().nextBytes(bytes);
        StringBuilder s = new StringBuilder();
        for (byte b : bytes) s.append(String.format("%02x", b));
        return s.toString();
    }

    private static File secretsFile(Context c) { return new File(c.getFilesDir(), "data/secrets.json"); }

    /** Токен ноды и ключи серверов моделей: другие приложения телефона без них не подключатся. */
    private static JSONObject secrets(Context c) throws Exception {
        File file = secretsFile(c);
        JSONObject s = file.exists() ? new JSONObject(new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8)) : new JSONObject();
        if (s.optString("token").isEmpty()) s.put("token", random());
        JSONObject keys = s.optJSONObject("keys");
        if (keys == null) keys = new JSONObject();
        for (String id : new String[] {"phone", "embeddings"}) if (keys.optString(id).isEmpty()) keys.put(id, random());
        s.put("keys", keys);
        file.getParentFile().mkdirs();
        Files.write(file.toPath(), s.toString(2).getBytes(StandardCharsets.UTF_8));
        return s;
    }

    private static void copyAssets(AssetManager assets, String from, File to) throws IOException {
        String[] children = assets.list(from);
        if (children != null && children.length > 0) {
            to.mkdirs();
            for (String name : children) copyAssets(assets, from + "/" + name, new File(to, name));
            return;
        }
        try (InputStream in = assets.open(from); OutputStream out = new FileOutputStream(to)) {
            byte[] buffer = new byte[65536];
            for (int n; (n = in.read(buffer)) > 0; ) out.write(buffer, 0, n);
        }
    }

    /** Журналы — в папке приложения на общей памяти: их видно по USB (adb), без отладочной сборки. Больше 5 МБ — в .old. */
    private File logFile(String name) {
        File dir = getExternalFilesDir(null);
        File file = new File(dir != null ? dir : getFilesDir(), name);
        if (file.length() > 5_000_000) file.renameTo(new File(file.getPath() + ".old"));
        return file;
    }

    private Process launch(String library, File dir, String log, List<String> args) throws IOException {
        String lib = getApplicationInfo().nativeLibraryDir;
        File binary = new File(lib, library);
        if (!binary.exists()) throw new IOException("в APK нет " + library);
        List<String> command = new ArrayList<>();
        command.add(binary.getAbsolutePath());
        command.addAll(args);
        ProcessBuilder builder = new ProcessBuilder(command).directory(dir).redirectErrorStream(true)
            .redirectOutput(ProcessBuilder.Redirect.appendTo(logFile(log)));
        builder.environment().put("MYDIA_DATA", new File(getFilesDir(), "data").getAbsolutePath());
        // Отсюда нода берёт программу распознавания речи и её модель.
        builder.environment().put("MYDIA_LIB", lib);
        builder.environment().put("MYDIA_FILES", getFilesDir().getAbsolutePath());
        builder.environment().put("LD_LIBRARY_PATH", lib);
        builder.environment().put("HOME", getFilesDir().getAbsolutePath());
        Process process = builder.start();
        synchronized (children) { children.add(process); }
        return process;
    }

    private void startNode(Context c) throws Exception {
        token = secrets(c).getString("token");
        if (node != null && node.isAlive()) return;
        File dir = new File(getFilesDir(), "node");
        // Файлы интерфейса распаковываются только после установки или обновления: на каждый запуск это секунды.
        File copied = new File(getFilesDir(), "node.version");
        String version = String.valueOf(getPackageManager().getPackageInfo(getPackageName(), 0).lastUpdateTime);
        if (!copied.exists() || !version.equals(new String(Files.readAllBytes(copied.toPath()), StandardCharsets.UTF_8))) {
            copyAssets(getAssets(), "node", dir);
            Files.write(copied.toPath(), version.getBytes(StandardCharsets.UTF_8));
        }
        copySpeechModel();
        node = launch("libmydia.so", dir, "node.log", new ArrayList<>());
    }

    /** Модель распознавания лежит в APK; распаковывается один раз после установки или обновления. */
    private void copySpeechModel() throws Exception {
        File done = new File(getFilesDir(), "asr.version");
        String version = String.valueOf(getPackageManager().getPackageInfo(getPackageName(), 0).lastUpdateTime);
        if (done.exists() && version.equals(new String(Files.readAllBytes(done.toPath()), StandardCharsets.UTF_8))) return;
        String[] files = getAssets().list("asr");
        if (files == null || files.length == 0) return;
        status = "Распаковываю распознавание речи…";
        copyAssets(getAssets(), "asr", new File(getFilesDir(), "asr"));
        Files.write(done.toPath(), version.getBytes(StandardCharsets.UTF_8));
    }

    private synchronized void startModels() throws Exception {
        JSONObject keys = secrets(this).getJSONObject("keys");
        File chatKey = new File(getFilesDir(), "chat.key"), embedKey = new File(getFilesDir(), "embed.key");
        Files.write(chatKey.toPath(), keys.getString("phone").getBytes(StandardCharsets.UTF_8));
        Files.write(embedKey.toPath(), keys.getString("embeddings").getBytes(StandardCharsets.UTF_8));
        if (!Models.off(this, "embed") && Models.ready(this, Models.EMBEDDING) && !alive(embed)) embed = launch("libllama-server.so", getFilesDir(), "embed.log", Arrays.asList(
            "-m", Models.file(this, Models.EMBEDDING).getAbsolutePath(), "--host", "127.0.0.1", "--port", "8092",
            "--api-key-file", embedKey.getAbsolutePath(), "--embedding", "--pooling", "last",
            "-c", "4096", "-b", "2048", "-ub", "2048", "-t", "4"));
        Models.Model model = Models.chat(this);
        Models.publish(this);
        if (Models.off(this, "chat") || !Models.ready(this, model) || alive(chat)) return;
        List<String> args = new ArrayList<>(Arrays.asList(
            "-m", Models.file(this, model).getAbsolutePath(), "--host", "127.0.0.1", "--port", "8091",
            "--api-key-file", chatKey.getAbsolutePath(), "--jinja", "--chat-template-kwargs", "{\"enable_thinking\":false}",
            "-c", "6144", "--parallel", "1", "-t", "4"));
        Models.Model vision = Models.visionOf(model);
        // С картинками повторное использование кэша не поддерживается. Крупное фото ужимается, чтобы влезть в контекст.
        if (Models.ready(this, vision)) args.addAll(Arrays.asList("--mmproj", Models.file(this, vision).getAbsolutePath(), "--image-max-tokens", "1024"));
        else args.addAll(Arrays.asList("--cache-reuse", "256"));
        chat = launch("libllama-server.so", getFilesDir(), "chat.log", args);
    }

    static boolean alive(Process p) { return p != null && p.isAlive(); }

    private void stopModels() {
        for (Process p : new Process[] {chat, embed}) {
            if (p != null) {
                p.destroy();
                try { p.waitFor(5, TimeUnit.SECONDS); } catch (InterruptedException ignored) { }
            }
        }
        chat = null;
        embed = null;
        Models.error = "";
    }

    @Override public void onDestroy() {
        if (network != null) getSystemService(ConnectivityManager.class).unregisterNetworkCallback(network);
        network = null;
        Models.cancel = true;
        synchronized (children) {
            for (Process p : children) p.destroy();
            children.clear();
        }
        node = null;
        chat = null;
        embed = null;
    }
}
