package com.liangyuan.witnessremote;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Base64;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.SecureRandom;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;

final class SecureStore {
    private static final String PREFS = "witness_remote";
    private static final String ALIAS = "witness_remote_token_aes";
    private static final String KEY_URL = "base_url";
    private static final String KEY_TOKEN = "device_token";
    private static final String KEY_DEVICE = "device_id";
    private static final String KEY_SERVER = "server_name";

    private final SharedPreferences prefs;

    SecureStore(Context context) {
        prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    Credentials load() {
        String url = prefs.getString(KEY_URL, "");
        String encrypted = prefs.getString(KEY_TOKEN, "");
        if (url == null || url.isEmpty() || encrypted == null || encrypted.isEmpty()) return null;
        String token = decrypt(encrypted);
        if (token == null || token.isEmpty()) return null;
        return new Credentials(
                url,
                token,
                prefs.getString(KEY_DEVICE, ""),
                prefs.getString(KEY_SERVER, ""));
    }

    boolean hasCredentials() {
        return load() != null;
    }

    void save(String url, String token, String deviceId, String serverName) {
        String encrypted = encrypt(token);
        if (encrypted == null) throw new IllegalStateException("无法安全保存设备凭据");
        prefs.edit()
                .putString(KEY_URL, url)
                .putString(KEY_TOKEN, encrypted)
                .putString(KEY_DEVICE, deviceId)
                .putString(KEY_SERVER, serverName)
                .apply();
    }

    void clear() {
        prefs.edit().clear().apply();
    }

    private SecretKey getOrCreateKey() throws Exception {
        KeyStore keyStore = KeyStore.getInstance("AndroidKeyStore");
        keyStore.load(null);
        if (keyStore.containsAlias(ALIAS)) {
            KeyStore.SecretKeyEntry entry = (KeyStore.SecretKeyEntry) keyStore.getEntry(ALIAS, null);
            if (entry != null) return entry.getSecretKey();
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(
                ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .build());
        return generator.generateKey();
    }

    private String encrypt(String plain) {
        try {
            SecretKey key = getOrCreateKey();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key);
            byte[] iv = cipher.getIV();
            byte[] ciphertext = cipher.doFinal(plain.getBytes(StandardCharsets.UTF_8));
            return Base64.encodeToString(iv, Base64.NO_WRAP) + ":"
                    + Base64.encodeToString(ciphertext, Base64.NO_WRAP);
        } catch (Exception ignored) {
            return null;
        }
    }

    private String decrypt(String stored) {
        try {
            int split = stored.indexOf(':');
            if (split <= 0) return null;
            byte[] iv = Base64.decode(stored.substring(0, split), Base64.NO_WRAP);
            byte[] ciphertext = Base64.decode(stored.substring(split + 1), Base64.NO_WRAP);
            SecretKey key = getOrCreateKey();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));
            return new String(cipher.doFinal(ciphertext), StandardCharsets.UTF_8);
        } catch (Exception ignored) {
            return null;
        }
    }

    static final class Credentials {
        final String url;
        final String token;
        final String deviceId;
        final String serverName;

        Credentials(String url, String token, String deviceId, String serverName) {
            this.url = url;
            this.token = token;
            this.deviceId = deviceId;
            this.serverName = serverName;
        }
    }
}
