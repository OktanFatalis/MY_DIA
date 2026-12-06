package ru.mydia.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

/** Запись маршрута: работает при выключенном экране и отправляет точки в свою ноду. */
public class TrackService extends Service implements LocationListener {
    static volatile boolean running;
    private static final long FLUSH_MS = 10_000;
    private final List<JSONObject> buffer = new ArrayList<>();
    private final ExecutorService sender = Executors.newSingleThreadExecutor();
    private final Handler handler = new Handler(Looper.getMainLooper());
    private LocationManager manager;
    private final Runnable tick = new Runnable() {
        @Override public void run() { flush(); handler.postDelayed(this, FLUSH_MS); }
    };

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && "stop".equals(intent.getStringExtra("action"))) {
            flush();
            sender.execute(() -> handler.post(this::stopSelf));
            return START_NOT_STICKY;
        }
        if (running) return START_NOT_STICKY;
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) { stopSelf(); return START_NOT_STICKY; }
        NotificationManager notes = getSystemService(NotificationManager.class);
        notes.createNotificationChannel(new NotificationChannel("track", "Маршрут", NotificationManager.IMPORTANCE_LOW));
        Notification note = new Notification.Builder(this, "track").setContentTitle("MY_DIA").setContentText("Идёт запись маршрута")
            .setSmallIcon(getResources().getIdentifier("ic_stat", "drawable", getPackageName())).setOngoing(true).build();
        startForeground(2, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        running = true;
        manager = getSystemService(LocationManager.class);
        for (String provider : new String[] {LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER}) {
            try { if (manager.isProviderEnabled(provider)) manager.requestLocationUpdates(provider, 4000, 0, this, Looper.getMainLooper()); }
            catch (SecurityException | IllegalArgumentException e) { /* провайдера нет */ }
        }
        handler.postDelayed(tick, FLUSH_MS);
        return START_NOT_STICKY;
    }

    @Override public void onLocationChanged(Location l) {
        try {
            JSONObject p = new JSONObject().put("lat", l.getLatitude()).put("lon", l.getLongitude()).put("t", l.getTime());
            if (l.hasAccuracy()) p.put("acc", l.getAccuracy());
            if (l.hasAltitude()) p.put("alt", l.getAltitude());
            synchronized (buffer) { buffer.add(p); }
        } catch (Exception e) { /* точка пропущена */ }
    }

    private void flush() {
        final List<JSONObject> points;
        synchronized (buffer) { points = new ArrayList<>(buffer); buffer.clear(); }
        if (points.isEmpty()) return;
        sender.submit(() -> {
            try {
                HttpURLConnection http = (HttpURLConnection) new URL("http://localhost:" + NodeService.NODE_PORT + "/api/track").openConnection();
                http.setRequestMethod("POST");
                http.setConnectTimeout(3000);
                http.setDoOutput(true);
                http.setRequestProperty("content-type", "application/json");
                http.setRequestProperty("x-mydia", "1");
                http.setRequestProperty("authorization", "Bearer " + NodeService.token);
                byte[] body = new JSONObject().put("action", "points").put("points", new JSONArray(points)).toString().getBytes(StandardCharsets.UTF_8);
                try (OutputStream out = http.getOutputStream()) { out.write(body); }
                int code = http.getResponseCode();
                http.disconnect();
                // 409 — запись уже закончена на ноде.
                if (code == 409) handler.post(this::stopSelf);
                else if (code >= 500) throw new java.io.IOException("node " + code);
            } catch (Exception e) {
                synchronized (buffer) { buffer.addAll(0, points); }
            }
        });
    }

    @Override public void onDestroy() {
        running = false;
        handler.removeCallbacks(tick);
        if (manager != null) manager.removeUpdates(this);
        sender.shutdown();
        super.onDestroy();
    }
}
