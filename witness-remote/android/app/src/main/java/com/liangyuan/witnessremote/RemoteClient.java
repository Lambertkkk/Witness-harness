package com.liangyuan.witnessremote;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Handler;
import android.os.Looper;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

final class RemoteClient {
    interface Listener {
        default void onTransport(boolean connected) {}
        default void onEvent(JSONObject event) {}
        default void onUnauthorized() {}
    }

    interface ApiCallback {
        void onResult(boolean ok, JSONObject body, String error, int status);
    }

    private static RemoteClient instance;

    static synchronized RemoteClient init(Context context) {
        if (instance == null) instance = new RemoteClient(context.getApplicationContext());
        return instance;
    }

    static synchronized RemoteClient get(Context context) {
        return init(context);
    }

    private final Context context;
    private final SecureStore store;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newCachedThreadPool();
    private final CopyOnWriteArrayList<Listener> listeners = new CopyOnWriteArrayList<>();
    private final AtomicLong generation = new AtomicLong();
    private final AtomicBoolean unauthorizedNotified = new AtomicBoolean(false);

    private volatile String baseUrl;
    private volatile String token;
    private volatile String deviceId;
    private volatile String serverName;
    private volatile boolean connected = false;
    private volatile boolean blocked = false;
    private volatile HttpURLConnection sseConnection;
    private volatile Thread sseThread;

    private RemoteClient(Context context) {
        this.context = context;
        this.store = new SecureStore(context);
        SecureStore.Credentials saved = store.load();
        if (saved != null) {
            baseUrl = saved.url;
            token = saved.token;
            deviceId = saved.deviceId;
            serverName = saved.serverName;
        }
        registerNetworkCallback();
        if (token != null) startSse();
    }

    void addListener(Listener listener) {
        if (listener == null || listeners.contains(listener)) return;
        listeners.add(listener);
        main.post(() -> listener.onTransport(connected));
    }

    void removeListener(Listener listener) {
        listeners.remove(listener);
    }

    boolean hasCredentials() {
        return token != null && baseUrl != null;
    }

    boolean isConnected() {
        return connected;
    }

    String getBaseUrl() {
        return baseUrl == null ? "" : baseUrl;
    }

    String getServerName() {
        return serverName == null ? "" : serverName;
    }

    void pair(String rawUrl, String code, String deviceName, ApiCallback callback) {
        final String base = Ui.normalizeBaseUrl(rawUrl);
        if (base.isEmpty()) {
            deliver(callback, false, null, "服务器地址必须是有效的 HTTPS 地址", 0);
            return;
        }
        final JSONObject body = new JSONObject();
        try {
            body.put("code", code == null ? "" : code.trim());
            body.put("deviceName", deviceName == null ? "Android" : deviceName);
        } catch (Exception error) {
            deliver(callback, false, null, "请求编码失败", 0);
            return;
        }
        io.execute(() -> {
            RawResponse response = executeJson(base, "/v1/pair", "POST", body, null);
            if (response.json == null || response.status < 200 || response.status >= 300
                    || !response.json.optBoolean("ok", false)) {
                main.post(() -> callback.onResult(false, response.json,
                        friendlyError(response), response.status));
                return;
            }
            String newToken = response.json.optString("token", "");
            if (newToken.isEmpty()) {
                main.post(() -> callback.onResult(false, response.json, "电脑返回了无效的配对结果", response.status));
                return;
            }
            try {
                store.save(base, newToken, response.json.optString("deviceId", ""),
                        response.json.optString("serverName", ""));
            } catch (Exception error) {
                main.post(() -> callback.onResult(false, response.json, "无法安全保存设备凭据", response.status));
                return;
            }
            main.post(() -> {
                stopSseInternal();
                baseUrl = base;
                token = newToken;
                deviceId = response.json.optString("deviceId", "");
                serverName = response.json.optString("serverName", "");
                blocked = false;
                unauthorizedNotified.set(false);
                startSse();
                callback.onResult(true, response.json, null, response.status);
            });
        });
    }

    void clearCredentials() {
        stopSseInternal();
        store.clear();
        baseUrl = null;
        token = null;
        deviceId = "";
        serverName = "";
        blocked = false;
        unauthorizedNotified.set(false);
    }

    void listSessions(ApiCallback callback) {
        request("GET", "/v1/sessions", null, callback);
    }

    void listModels(ApiCallback callback) {
        request("GET", "/v1/models", null, callback);
    }

    void setModel(String provider, String model, ApiCallback callback) {
        try {
            JSONObject body = new JSONObject().put("provider", provider).put("model", model);
            request("POST", "/v1/model", body, callback);
        } catch (Exception error) {
            deliver(callback, false, null, "请求编码失败", 0);
        }
    }

    void newSession(ApiCallback callback) {
        request("POST", "/v1/sessions/new", new JSONObject(), callback);
    }

    void archiveSession(String sessionId, boolean archived, ApiCallback callback) {
        try {
            JSONObject body = new JSONObject().put("sessionId", sessionId).put("archived", archived);
            request("POST", "/v1/sessions/archive", body, callback);
        } catch (Exception error) {
            deliver(callback, false, null, "请求编码失败", 0);
        }
    }

    void uploadAttachment(
            String sessionId,
            String name,
            String mime,
            String kind,
            byte[] data,
            ApiCallback callback) {
        final String base = baseUrl;
        final String bearer = token;
        if (base == null || bearer == null) {
            deliver(callback, false, null, "尚未配对设备", 0);
            return;
        }
        io.execute(() -> {
            HttpURLConnection connection = null;
            RawResponse response = new RawResponse();
            try {
                String query = "sessionId=" + URLEncoder.encode(sessionId, "UTF-8")
                        + "&kind=" + URLEncoder.encode(kind, "UTF-8")
                        + "&name=" + URLEncoder.encode(name, "UTF-8");
                connection = (HttpURLConnection) new URL(base + "/v1/uploads?" + query).openConnection();
                connection.setRequestMethod("POST");
                connection.setConnectTimeout(12_000);
                connection.setReadTimeout(90_000);
                connection.setUseCaches(false);
                connection.setDoOutput(true);
                connection.setRequestProperty("Authorization", "Bearer " + bearer);
                connection.setRequestProperty("Accept", "application/json");
                connection.setRequestProperty("Content-Type", mime);
                connection.setRequestProperty("User-Agent", "WitnessRemote-Android/1.0");
                connection.setFixedLengthStreamingMode(data.length);
                try (OutputStream out = connection.getOutputStream()) {
                    out.write(data);
                }
                response.status = connection.getResponseCode();
                InputStream stream = response.status >= 400
                        ? connection.getErrorStream()
                        : connection.getInputStream();
                String text = readAll(stream);
                if (!text.isEmpty()) response.json = new JSONObject(text);
            } catch (Exception error) {
                response.error = error.getMessage() == null
                        ? error.getClass().getSimpleName() : error.getMessage();
            } finally {
                if (connection != null) connection.disconnect();
            }
            if (response.status == 401) handleUnauthorized();
            MainResult result = new MainResult(response);
            main.post(() -> callback.onResult(result.ok, result.body,
                    result.ok ? null : result.error, result.status));
        });
    }

    void resume(String sessionId, int limit, ApiCallback callback) {
        try {
            JSONObject body = new JSONObject().put("sessionId", sessionId).put("limit", limit);
            request("POST", "/v1/sessions/resume", body, callback);
        } catch (Exception error) {
            deliver(callback, false, null, "请求编码失败", 0);
        }
    }

    void prompt(String sessionId, String text, ApiCallback callback) {
        try {
            JSONObject body = new JSONObject().put("sessionId", sessionId).put("text", text);
            request("POST", "/v1/prompt", body, callback);
        } catch (Exception error) {
            deliver(callback, false, null, "请求编码失败", 0);
        }
    }

    void promptWithAttachments(JSONObject body, ApiCallback callback) {
        request("POST", "/v1/prompt", body, callback);
    }

    void steer(String sessionId, String text, ApiCallback callback) {
        try {
            JSONObject body = new JSONObject().put("sessionId", sessionId).put("text", text);
            request("POST", "/v1/steer", body, callback);
        } catch (Exception error) {
            deliver(callback, false, null, "请求编码失败", 0);
        }
    }

    void cancel(String sessionId, ApiCallback callback) {
        try {
            request("POST", "/v1/cancel", new JSONObject().put("sessionId", sessionId), callback);
        } catch (Exception error) {
            deliver(callback, false, null, "请求编码失败", 0);
        }
    }

    void decide(String approvalId, String decision, ApiCallback callback) {
        try {
            JSONObject body = new JSONObject().put("approvalId", approvalId).put("decision", decision);
            request("POST", "/v1/approvals/decide", body, callback);
        } catch (Exception error) {
            deliver(callback, false, null, "请求编码失败", 0);
        }
    }

    private void request(String method, String path, JSONObject body, ApiCallback callback) {
        final String base = baseUrl;
        final String bearer = token;
        if (base == null || bearer == null) {
            deliver(callback, false, null, "尚未配对设备", 0);
            return;
        }
        io.execute(() -> {
            RawResponse response = executeJson(base, path, method, body, bearer);
            if (response.status == 401) handleUnauthorized();
            main.post(() -> {
                boolean ok = response.status >= 200 && response.status < 300
                        && response.json != null && response.json.optBoolean("ok", false);
                callback.onResult(ok, response.json, ok ? null : friendlyError(response), response.status);
            });
        });
    }

    private void deliver(ApiCallback callback, boolean ok, JSONObject body, String error, int status) {
        if (callback == null) return;
        main.post(() -> callback.onResult(ok, body, error, status));
    }

    private String friendlyError(RawResponse response) {
        if (response.json != null) {
            String message = response.json.optString("error", "");
            if (!message.isEmpty()) return message;
        }
        if (response.error != null && !response.error.isEmpty()) {
            return "无法连接电脑：" + response.error;
        }
        if (response.status > 0) return "电脑返回 HTTP " + response.status;
        return "连接失败";
    }

    private RawResponse executeJson(
            String base, String path, String method, JSONObject body, String bearer) {
        HttpURLConnection connection = null;
        RawResponse result = new RawResponse();
        try {
            connection = (HttpURLConnection) new URL(base + path).openConnection();
            connection.setRequestMethod(method);
            connection.setConnectTimeout(12_000);
            connection.setReadTimeout(35_000);
            connection.setUseCaches(false);
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty("User-Agent", "WitnessRemote-Android/1.0");
            if (bearer != null) connection.setRequestProperty("Authorization", "Bearer " + bearer);
            if (body != null) {
                byte[] data = body.toString().getBytes(StandardCharsets.UTF_8);
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                connection.setFixedLengthStreamingMode(data.length);
                try (OutputStream out = connection.getOutputStream()) {
                    out.write(data);
                }
            }
            result.status = connection.getResponseCode();
            InputStream stream = result.status >= 400
                    ? connection.getErrorStream()
                    : connection.getInputStream();
            String text = readAll(stream);
            if (!text.isEmpty()) {
                try {
                    result.json = new JSONObject(text);
                } catch (Exception ignored) {
                    result.error = "电脑返回了无法解析的数据";
                }
            }
        } catch (Exception error) {
            result.error = error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage();
        } finally {
            if (connection != null) connection.disconnect();
        }
        return result;
    }

    private static String readAll(InputStream stream) throws IOException {
        if (stream == null) return "";
        try (InputStream input = stream; ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int read;
            while ((read = input.read(buffer)) >= 0) output.write(buffer, 0, read);
            return output.toString(StandardCharsets.UTF_8.name());
        }
    }

    private synchronized void startSse() {
        if (token == null || baseUrl == null || blocked) return;
        stopSseInternal();
        final long gen = generation.incrementAndGet();
        Thread thread = new Thread(() -> sseLoop(gen), "witness-sse");
        thread.setDaemon(true);
        sseThread = thread;
        thread.start();
    }

    private synchronized void stopSseInternal() {
        generation.incrementAndGet();
        HttpURLConnection connection = sseConnection;
        sseConnection = null;
        if (connection != null) connection.disconnect();
        Thread thread = sseThread;
        sseThread = null;
        if (thread != null) thread.interrupt();
        setConnected(false);
    }

    private void reconnectNow() {
        if (token == null || baseUrl == null || blocked) return;
        HttpURLConnection connection = sseConnection;
        if (connection != null) connection.disconnect();
        Thread thread = sseThread;
        if (thread != null) thread.interrupt();
    }

    private void registerNetworkCallback() {
        try {
            ConnectivityManager manager =
                    (ConnectivityManager) context.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (manager == null) return;
            manager.registerDefaultNetworkCallback(new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(Network network) {
                    reconnectNow();
                }
            });
        } catch (Exception ignored) {
            // Network changes still recover through normal SSE retry.
        }
    }

    private void sseLoop(long gen) {
        int backoff = 1_000;
        while (gen == generation.get() && !blocked) {
            HttpURLConnection connection = null;
            try {
                connection = (HttpURLConnection) new URL(baseUrl + "/v1/events").openConnection();
                connection.setRequestMethod("GET");
                connection.setConnectTimeout(12_000);
                connection.setReadTimeout(45_000);
                connection.setUseCaches(false);
                connection.setRequestProperty("Accept", "text/event-stream");
                connection.setRequestProperty("Cache-Control", "no-cache");
                connection.setRequestProperty("User-Agent", "WitnessRemote-Android/1.0");
                connection.setRequestProperty("Authorization", "Bearer " + token);
                sseConnection = connection;
                int status = connection.getResponseCode();
                if (gen != generation.get()) break;
                if (status == 401 || status == 403) {
                    handleUnauthorized();
                    break;
                }
                if (status != 200) throw new IOException("HTTP " + status);
                backoff = 1_000;
                setConnected(gen, true);
                try (BufferedReader reader = new BufferedReader(
                        new InputStreamReader(connection.getInputStream(), StandardCharsets.UTF_8))) {
                    StringBuilder data = null;
                    String line;
                    while (gen == generation.get() && (line = reader.readLine()) != null) {
                        if (line.startsWith(":")) continue;
                        if (line.startsWith("data:")) {
                            if (data == null) data = new StringBuilder();
                            else data.append('\n');
                            data.append(line.substring(5).trim());
                        } else if (line.isEmpty() && data != null) {
                            emitEvent(gen, data.toString());
                            data = null;
                        }
                    }
                }
            } catch (Exception ignored) {
                // reconnect below when this is still the current connection
            } finally {
                if (sseConnection == connection) sseConnection = null;
                if (connection != null) connection.disconnect();
            }
            if (gen != generation.get() || blocked) break;
            setConnected(gen, false);
            try {
                Thread.sleep(backoff);
            } catch (InterruptedException interrupted) {
                if (gen != generation.get()) break;
            }
            backoff = Math.min(15_000, backoff * 2);
        }
    }

    private void emitEvent(long gen, String data) {
        JSONObject event;
        try {
            event = new JSONObject(data);
        } catch (Exception ignored) {
            return;
        }
        main.post(() -> {
            if (gen != generation.get()) return;
            for (Listener listener : listeners) listener.onEvent(event);
        });
    }

    private void setConnected(boolean value) {
        if (connected == value) return;
        connected = value;
        main.post(() -> {
            for (Listener listener : listeners) listener.onTransport(value);
        });
    }

    private void setConnected(long gen, boolean value) {
        if (gen == generation.get()) setConnected(value);
    }

    private void handleUnauthorized() {
        blocked = true;
        setConnected(false);
        if (!unauthorizedNotified.compareAndSet(false, true)) return;
        main.post(() -> {
            for (Listener listener : listeners) listener.onUnauthorized();
        });
    }

    private static final class RawResponse {
        int status = 0;
        JSONObject json;
        String error;
    }

    private final class MainResult {
        final boolean ok;
        final JSONObject body;
        final String error;
        final int status;

        MainResult(RawResponse response) {
            status = response.status;
            ok = status >= 200 && status < 300 && response.json != null
                    && response.json.optBoolean("ok", false);
            body = response.json;
            error = ok ? null : friendlyError(response);
        }
    }
}
