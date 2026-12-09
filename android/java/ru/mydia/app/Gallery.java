package ru.mydia.app;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.Context;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Size;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import org.json.JSONArray;
import org.json.JSONObject;

/** Недавние фото телефона для меню «+» в чате, как в Telegram: миниатюры и сам снимок по выбору. */
final class Gallery {
    private Gallery() {}

    /** Готовые миниатюры по номеру снимка: повторное открытие меню не перекодирует их. */
    private static final java.util.LinkedHashMap<Long, String> THUMBS = new java.util.LinkedHashMap<Long, String>(64, 0.75f, true) {
        @Override protected boolean removeEldestEntry(java.util.Map.Entry<Long, String> e) { return size() > 400; }
    };

    static String[] permissions() {
        if (Build.VERSION.SDK_INT >= 34) return new String[] {Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED};
        if (Build.VERSION.SDK_INT >= 33) return new String[] {Manifest.permission.READ_MEDIA_IMAGES};
        return new String[] {Manifest.permission.READ_EXTERNAL_STORAGE};
    }

    /** Есть ли доступ хотя бы к выбранным пользователем фото. */
    static boolean allowed(Context c) {
        for (String p : permissions()) if (c.checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED) return true;
        return false;
    }

    static String recent(Context c, int limit) { return recent(c, limit, ""); }

    /** Альбомы (папки), как в выборе Telegram: [{id, name, count}] — по числу снимков. */
    static String albums(Context c) {
        JSONArray out = new JSONArray();
        if (!allowed(c)) return out.toString();
        java.util.LinkedHashMap<String, Object[]> found = new java.util.LinkedHashMap<>();
        String[] columns = {MediaStore.Images.Media.BUCKET_ID, MediaStore.Images.Media.BUCKET_DISPLAY_NAME};
        try (Cursor cur = c.getContentResolver().query(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, columns, null, null, null)) {
            while (cur != null && cur.moveToNext()) {
                String id = cur.getString(0), name = cur.getString(1);
                Object[] row = found.get(id);
                if (row == null) found.put(id, new Object[] {name == null ? "Без папки" : name, 1});
                else row[1] = (int) row[1] + 1;
            }
        } catch (Exception e) { android.util.Log.e("mydia", "albums", e); }
        java.util.List<java.util.Map.Entry<String, Object[]>> list = new java.util.ArrayList<>(found.entrySet());
        list.sort((a, b) -> (int) b.getValue()[1] - (int) a.getValue()[1]);
        try { for (java.util.Map.Entry<String, Object[]> e : list) out.put(new JSONObject().put("id", e.getKey()).put("name", e.getValue()[0]).put("count", e.getValue()[1])); } catch (Exception ignored) {}
        return out.toString();
    }

    /** JSON: [{id, name, w, h, thumb: data-URL}] — по дате съёмки, самые новые первыми; bucket — альбом (пусто — все). */
    static String recent(Context c, int limit, String bucket) {
        JSONArray out = new JSONArray();
        if (!allowed(c)) return out.toString();
        ContentResolver resolver = c.getContentResolver();
        String[] columns = {MediaStore.Images.Media._ID, MediaStore.Images.Media.DISPLAY_NAME, MediaStore.Images.Media.WIDTH, MediaStore.Images.Media.HEIGHT};
        // Порядок — по дате съёмки, как в галерее (дата добавления в базу Android путает скачанное и снятое).
        String where = bucket == null || bucket.isEmpty() ? null : MediaStore.Images.Media.BUCKET_ID + "=?";
        String[] args = where == null ? null : new String[] {bucket};
        String order = "COALESCE(" + MediaStore.Images.Media.DATE_TAKEN + ", " + MediaStore.Images.Media.DATE_MODIFIED + " * 1000) DESC";
        try (Cursor cur = resolver.query(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, columns, where, args, order)) {
            while (cur != null && cur.moveToNext() && out.length() < limit) {
                long id = cur.getLong(0);
                Uri uri = ContentUris.withAppendedId(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, id);
                try {
                    String data;
                    synchronized (THUMBS) { data = THUMBS.get(id); }
                    if (data == null) {
                        Bitmap thumb = resolver.loadThumbnail(uri, new Size(240, 240), null);
                        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                        thumb.compress(Bitmap.CompressFormat.JPEG, 65, bytes);
                        data = "data:image/jpeg;base64," + Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP);
                        synchronized (THUMBS) { THUMBS.put(id, data); }
                    }
                    out.put(new JSONObject().put("id", id).put("name", cur.getString(1)).put("w", cur.getInt(2)).put("h", cur.getInt(3)).put("thumb", data));
                } catch (Exception ignored) { /* снимок недоступен — пропускаем */ }
            }
        } catch (Exception e) { android.util.Log.e("mydia", "gallery", e); }
        return out.toString();
    }

    /** Сам снимок (оригинал) в base64; пусто, если не прочитать. */
    static String photo(Context c, long id) {
        Uri uri = ContentUris.withAppendedId(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, id);
        try (InputStream in = c.getContentResolver().openInputStream(uri)) {
            if (in == null) return "";
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            byte[] buf = new byte[65536];
            for (int n; (n = in.read(buf)) > 0; ) bytes.write(buf, 0, n);
            return Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP);
        } catch (Exception e) { return ""; }
    }
}
