package ru.mydia.app;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.InputStream;
import java.io.OutputStream;

/** «Поделиться» и «Сохранить в галерею» для файлов базы: другим приложениям — только этот файл и только по разовому разрешению. */
public final class Shared extends ContentProvider {
    static final String AUTHORITY = "ru.mydia.app.shared";

    static File vaultFile(Context c, String rel) throws FileNotFoundException {
        File root = new File(c.getFilesDir(), "data/vault");
        File f = new File(root, rel);
        try {
            if (rel.contains("..") || !f.getCanonicalPath().startsWith(root.getCanonicalPath() + File.separator) || !f.isFile()) throw new FileNotFoundException(rel);
        } catch (java.io.IOException e) { throw new FileNotFoundException(rel); }
        return f;
    }

    static String mime(String name) {
        String ext = MimeTypeMap.getFileExtensionFromUrl(name.replace(' ', '_')).toLowerCase();
        if (ext.equals("avif")) return "image/avif";
        String m = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
        return m == null ? "application/octet-stream" : m;
    }

    /** Системное окно «Поделиться». */
    static void share(MainActivity app, String rel) {
        Uri uri = new Uri.Builder().scheme("content").authority(AUTHORITY).path(rel).build();
        Intent send = new Intent(Intent.ACTION_SEND).setType(mime(rel)).putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        app.startActivity(Intent.createChooser(send, "Поделиться").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
    }

    /** Копия в Pictures/MY_DIA (или Download/MY_DIA для не-картинок). Возвращает пустую строку или текст ошибки. */
    static String save(Context c, String rel) {
        try {
            File f = vaultFile(c, rel);
            String type = mime(f.getName());
            boolean image = type.startsWith("image/");
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, f.getName());
            v.put(MediaStore.MediaColumns.MIME_TYPE, type);
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, (image ? "Pictures" : "Download") + "/MY_DIA");
            Uri target = c.getContentResolver().insert(image ? MediaStore.Images.Media.EXTERNAL_CONTENT_URI : MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
            if (target == null) return "не удалось создать файл";
            try (InputStream in = new FileInputStream(f); OutputStream out = c.getContentResolver().openOutputStream(target)) {
                byte[] buf = new byte[65536];
                for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
            }
            return "";
        } catch (Exception e) { return e.getMessage() == null ? "ошибка" : e.getMessage(); }
    }

    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) { return mime(uri.getPath()); }
    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (!"r".equals(mode)) throw new FileNotFoundException("только чтение");
        return ParcelFileDescriptor.open(vaultFile(getContext(), uri.getPath().replaceFirst("^/", "")), ParcelFileDescriptor.MODE_READ_ONLY);
    }
    @Override public Cursor query(Uri uri, String[] p, String s, String[] a, String o) {
        try {
            File f = vaultFile(getContext(), uri.getPath().replaceFirst("^/", ""));
            MatrixCursor cur = new MatrixCursor(new String[] {OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE});
            cur.addRow(new Object[] {f.getName(), f.length()});
            return cur;
        } catch (FileNotFoundException e) { return null; }
    }
    @Override public Uri insert(Uri uri, ContentValues v) { return null; }
    @Override public int delete(Uri uri, String s, String[] a) { return 0; }
    @Override public int update(Uri uri, ContentValues v, String s, String[] a) { return 0; }
}
