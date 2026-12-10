package ru.mydia.app;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.view.ActionMode;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.TextView;
import android.widget.Toast;
import java.net.HttpURLConnection;
import java.net.URL;
import org.json.JSONObject;

public class MainActivity extends Activity {
    private static final String HOME = "http://localhost:" + NodeService.NODE_PORT + "/";
    private final Handler handler = new Handler(Looper.getMainLooper());
    private ValueCallback<Uri[]> picking;
    private PermissionRequest waiting;
    private android.webkit.GeolocationPermissions.Callback locating;
    private String locatingOrigin;
    private WebView web;
    private String pairLink;
    static long began;
    /** Отметки запуска в журнале: adb logcat -s mydia. */
    static void mark(String what) { android.util.Log.i("mydia", "boot: " + what + " " + (android.os.SystemClock.elapsedRealtime() - began) + " мс"); }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        began = android.os.SystemClock.elapsedRealtime();
        TextView splash = new TextView(this);
        splash.setText("MY_DIA запускается…");
        splash.setPadding(60, 160, 60, 60);
        splash.setTextSize(18);
        setContentView(splash);
        takeLink(getIntent());
        requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS, Manifest.permission.RECORD_AUDIO}, 1);
        // Скачать модели предлагает обучение внутри приложения и «Настройки».
        begin(splash);
    }

    void fingerprint(String password) { runOnUiThread(() -> { if (web != null) Fingerprint.ask(this, web, password); }); }

    boolean locationGranted() { return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED; }

    void askGallery() { requestPermissions(Gallery.permissions(), 7); }

    void askLocation() { requestPermissions(new String[] {Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, 5); }

    void service(String action) { startForegroundService(new Intent(this, NodeService.class).putExtra("action", action)); }

    private void begin(TextView splash) {
        service("start");
        new Thread(() -> {
            // Первый запуск распаковывает модель распознавания, поэтому ждём до трёх минут.
            for (int i = 0; i < 1800; i++) {
                if (alive()) { mark("нода отвечает"); handler.post(() -> open(HOME)); return; }
                if (!NodeService.status.isEmpty()) { String text = NodeService.status; handler.post(() -> splash.setText(text)); }
                try { Thread.sleep(100); } catch (InterruptedException e) { return; }
            }
            handler.post(() -> splash.setText("Нода не запустилась. " + NodeService.status));
        }).start();
    }

    /** Отвечает именно наш процесс: если порт занят чужим приложением, токен ему не отдаём. */
    private boolean alive() {
        try {
            HttpURLConnection http = (HttpURLConnection) new URL(HOME).openConnection();
            http.setConnectTimeout(500);
            boolean ok = http.getResponseCode() == 200;
            Thread.sleep(150);
            return ok && NodeService.alive(NodeService.node);
        } catch (Exception e) {
            return false;
        }
    }

    private void open(String start) {
        // Системное меню выделения скрыто: копировать и вставить можно в панели самого приложения.
        web = new WebView(this) {
            @Override public ActionMode startActionMode(ActionMode.Callback callback, int type) {
                return super.startActionMode(new QuietSelection(callback), type);
            }
        };
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setMediaPlaybackRequiresUserGesture(false);
        web.addJavascriptInterface(new Bridge(this), "MyDiaAndroid");
        CookieManager.getInstance().setCookie(HOME, "mydia_token=" + NodeService.token + "; Path=/; HttpOnly; SameSite=Strict");
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (request.getUrl().toString().startsWith(HOME)) return false;
                startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()));
                return true;
            }
            @Override public void onPageFinished(WebView view, String url) { mark("страница загружена"); offerPairing(); }
        });
        web.setWebChromeClient(new Chrome());
        web.setDownloadListener((url, agent, disposition, mime, length) -> {
            if (!url.startsWith(HOME)) {
                Toast.makeText(this, "Расшифрованные файлы сейфа скачивайте с ноутбука", Toast.LENGTH_LONG).show();
                return;
            }
            DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url))
                .addRequestHeader("Cookie", "mydia_token=" + NodeService.token)
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, URLUtil.guessFileName(url, disposition, mime));
            getSystemService(DownloadManager.class).enqueue(request);
        });
        setContentView(web);
        web.loadUrl(start);
    }

    private final class Chrome extends WebChromeClient {
        /** Без этого Android рисует поверх камеры значок и панель видеоплеера. */
        @Override public Bitmap getDefaultVideoPoster() { return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888); }

        /** Камера (QR) и микрофон — только для нашей страницы. */
        @Override public void onPermissionRequest(PermissionRequest request) {
            if (!request.getOrigin().toString().startsWith("http://localhost:" + NodeService.NODE_PORT)) { request.deny(); return; }
            handler.post(() -> {
                String needed = null;
                for (String r : request.getResources()) {
                    String permission = PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r) ? Manifest.permission.CAMERA : Manifest.permission.RECORD_AUDIO;
                    if (checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED) needed = permission;
                }
                if (needed == null) request.grant(request.getResources());
                else {
                    waiting = request;
                    requestPermissions(new String[] {needed}, 3);
                }
            });
        }

        /** «Где я» и запись маршрута: место отдаём только нашей странице. */
        @Override public void onGeolocationPermissionsShowPrompt(String origin, android.webkit.GeolocationPermissions.Callback callback) {
            if (!origin.startsWith("http://localhost:" + NodeService.NODE_PORT)) { callback.invoke(origin, false, false); return; }
            if (locationGranted()) { callback.invoke(origin, true, false); return; }
            locating = callback;
            locatingOrigin = origin;
            askLocation();
        }

        @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (picking != null) picking.onReceiveValue(null);
            picking = callback;
            // Для изображений открываем галерею, а не общий список файлов.
            String[] accept = params.getAcceptTypes();
            String type = accept.length == 1 && accept[0].startsWith("image/") ? "image/*" : "*/*";
            Intent intent = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType(type)
                .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
            startActivityForResult(intent, 2);
            return true;
        }
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        // Галерея: странице сообщаем, что доступ дали (или нет) — она перерисует снимки.
        if (code == 7 && web != null) web.evaluateJavascript("window.onGalleryAccess && onGalleryAccess(" + Gallery.allowed(this) + ")", null);
        if (code == 5 && locating != null) {
            locating.invoke(locatingOrigin, locationGranted(), false);
            locating = null;
        }
        if (code != 3 || waiting == null) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) waiting.grant(waiting.getResources());
        else waiting.deny();
        waiting = null;
    }

    void pickModel() {
        startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*"), 4);
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        if (code == 2 && picking != null) {
            Uri[] chosen = null;
            if (result == RESULT_OK && data != null) {
                ClipData many = data.getClipData();
                if (many != null) {
                    chosen = new Uri[many.getItemCount()];
                    for (int i = 0; i < chosen.length; i++) chosen[i] = many.getItemAt(i).getUri();
                } else if (data.getData() != null) chosen = new Uri[] {data.getData()};
            }
            picking.onReceiveValue(chosen);
            picking = null;
        }
        if (code == 4 && result == RESULT_OK && data != null && data.getData() != null) {
            Uri uri = data.getData();
            new Thread(() -> {
                try { Models.importFrom(this, getContentResolver().openInputStream(uri)); service("start"); }
                catch (Exception e) { Models.error = e.getMessage(); }
            }).start();
        }
    }

    private void takeLink(Intent intent) {
        Uri data = intent == null ? null : intent.getData();
        if (data != null && "mydia".equals(data.getScheme())) pairLink = data.toString();
    }

    /** Жест «назад» закрывает то, что открыто на странице; из начального экрана приложение сворачивается. */
    @Override public void onBackPressed() {
        if (web == null) { moveTaskToBack(true); return; }
        web.evaluateJavascript("typeof goBack === 'function' && goBack()", handled -> {
            if (!"true".equals(handled)) moveTaskToBack(true);
        });
    }

    private long leftAt;

    @Override protected void onStop() {
        super.onStop();
        leftAt = System.currentTimeMillis();
    }

    /** Вернулись в приложение после паузы: если включён вход по паролю, страница сама запрёт данные. */
    @Override protected void onRestart() {
        super.onRestart();
        if (web != null && leftAt > 0 && System.currentTimeMillis() - leftAt > 30000) web.evaluateJavascript("typeof lockNow === 'function' && lockNow()", null);
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        takeLink(intent);
        offerPairing();
    }

    /** Ссылка могла прийти от кого угодно, поэтому без согласия не подключаемся. */
    private void offerPairing() {
        if (pairLink == null || web == null) return;
        String link = pairLink;
        pairLink = null;
        int at = link.indexOf("&u=");
        new AlertDialog.Builder(this).setTitle("Синхронизация")
            .setMessage("Подключиться к " + (at > 0 ? link.substring(at + 3) : link) + "? Все заметки будут обменяны с этой нодой.")
            .setPositiveButton("Подключить", (d, w) -> web.evaluateJavascript(
                "showView('settings'); setTimeout(() => safe(connectPeer)(" + JSONObject.quote(link) + "), 800)", null))
            .setNegativeButton("Нет", null).show();
    }
}
