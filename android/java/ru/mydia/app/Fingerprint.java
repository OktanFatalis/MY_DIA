package ru.mydia.app;

import android.app.Activity;
import android.content.SharedPreferences;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.os.CancellationSignal;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.util.Log;
import android.webkit.WebView;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

/**
 * Вход по отпечатку: пароль зашифрован ключом Android Keystore, который работает только после касания пальцем
 * (и стирается, если добавить новый отпечаток). Расшифрованный пароль получает только страница самого приложения.
 */
final class Fingerprint {
    private static final String KEY = "mydia-login";

    static boolean available(Activity a) { return a.getSystemService(BiometricManager.class).canAuthenticate() == BiometricManager.BIOMETRIC_SUCCESS; }
    static boolean saved(Activity a) { return prefs(a).contains("data"); }
    static void forget(Activity a) { prefs(a).edit().clear().apply(); }
    private static SharedPreferences prefs(Activity a) { return a.getSharedPreferences("fingerprint", 0); }

    private static SecretKey key(boolean fresh) throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (!fresh) return (SecretKey) store.getKey(KEY, null);
        KeyGenerator maker = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        maker.init(new KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setUserAuthenticationRequired(true).setInvalidatedByBiometricEnrollment(true).build());
        return maker.generateKey();
    }

    /** password != null — запомнить его; null — достать. Ответ странице: onFingerprint(пароль, "" или null при отказе). */
    static void ask(Activity a, WebView web, String password) {
        try {
            boolean saving = password != null;
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            if (saving) cipher.init(Cipher.ENCRYPT_MODE, key(true));
            else cipher.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(128, Base64.decode(prefs(a).getString("iv", ""), Base64.NO_WRAP)));
            BiometricPrompt prompt = new BiometricPrompt.Builder(a).setTitle("MY_DIA").setSubtitle(saving ? "Приложите палец, чтобы входить по отпечатку" : "Вход по отпечатку")
                .setNegativeButton("Пароль", a.getMainExecutor(), (dialog, which) -> reply(web, null)).build();
            prompt.authenticate(new BiometricPrompt.CryptoObject(cipher), new CancellationSignal(), a.getMainExecutor(), new BiometricPrompt.AuthenticationCallback() {
                @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                    try {
                        Cipher open = result.getCryptoObject().getCipher();
                        if (saving) {
                            byte[] data = open.doFinal(password.getBytes(StandardCharsets.UTF_8));
                            prefs(a).edit().putString("iv", Base64.encodeToString(open.getIV(), Base64.NO_WRAP)).putString("data", Base64.encodeToString(data, Base64.NO_WRAP)).apply();
                            reply(web, "");
                        } else reply(web, new String(open.doFinal(Base64.decode(prefs(a).getString("data", ""), Base64.NO_WRAP)), StandardCharsets.UTF_8));
                    } catch (Exception e) {
                        Log.e("mydia", "fingerprint", e);
                        reply(web, null);
                    }
                }
                @Override public void onAuthenticationError(int code, CharSequence text) { reply(web, null); }
            });
        } catch (Exception e) {
            // Ключ стёрт (сменились отпечатки) — начинаем заново с пароля.
            Log.e("mydia", "fingerprint", e);
            forget(a);
            reply(web, null);
        }
    }

    private static void reply(WebView web, String value) {
        web.evaluateJavascript("window.onFingerprint && onFingerprint(" + (value == null ? "null" : JSONObject.quote(value)) + ")", null);
    }
}
