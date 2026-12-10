package ru.mydia.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.os.IBinder;
import android.os.PowerManager;

/** Пока идёт голосовая запись: микрофон и процессор работают и при выключенном экране. */
public class RecordService extends Service {
    /** Предохранитель: забытая запись не держит телефон бодрым дольше. */
    private static final long LIMIT_MS = 3 * 60 * 60 * 1000L;
    private PowerManager.WakeLock awake;

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) { stopSelf(); return START_NOT_STICKY; }
        NotificationManager notes = getSystemService(NotificationManager.class);
        notes.createNotificationChannel(new NotificationChannel("record", "Голосовая запись", NotificationManager.IMPORTANCE_LOW));
        Notification note = new Notification.Builder(this, "record").setContentTitle("MY_DIA").setContentText("Идёт голосовая запись")
            .setSmallIcon(getResources().getIdentifier("ic_stat", "drawable", getPackageName())).setOngoing(true).setUsesChronometer(true).build();
        startForeground(3, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
        if (awake == null) {
            awake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "mydia:record");
            awake.acquire(LIMIT_MS);
        }
        return START_NOT_STICKY;
    }

    @Override public void onDestroy() {
        if (awake != null && awake.isHeld()) awake.release();
        awake = null;
        super.onDestroy();
    }
}
