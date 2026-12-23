package com.liangyuan.witnessremote;

import android.app.Application;
import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

public final class RemoteApp extends Application implements RemoteClient.Listener {
    private RemoteClient client;
    private static volatile String activeChatSessionId;
    private static final Map<String, String> sessionTitles = new ConcurrentHashMap<>();

    @Override
    public void onCreate() {
        super.onCreate();
        Notifications.createChannel(this);
        client = RemoteClient.init(this);
        client.addListener(this);
    }

    @Override
    public void onTransport(boolean connected) {
        if (!connected) Notifications.cancelAll(this);
    }

    @Override
    public void onUnauthorized() {
        Notifications.cancelAll(this);
        RemoteConnectionService.stop(this);
    }

    @Override
    public void onEvent(JSONObject event) {
        String method = event.optString("method", "");
        JSONObject params = event.optJSONObject("params");
        if (params == null) return;
        if ("session/update".equals(method)) {
            JSONObject update = params.optJSONObject("update");
            if (update != null && "session_title".equals(update.optString("type", ""))) {
                String sessionId = params.optString("sessionId", "");
                String title = update.optString("title", "");
                if (!sessionId.isEmpty() && !title.isEmpty()) sessionTitles.put(sessionId, title);
            }
            if (update != null && "agent_end".equals(update.optString("type", ""))) {
                String sessionId = params.optString("sessionId", "");
                if (sessionId.isEmpty() || sessionId.equals(activeChatSessionId)) return;
                Notifications.showTaskEnded(
                        this,
                        sessionId,
                        titleFor(sessionId),
                        update.optString("reason", "completed"));
            }
            return;
        }
        if ("session/request_permission".equals(method)) {
            String sessionId = params.optString("sessionId", "");
            if (sessionId.isEmpty() || sessionId.equals(activeChatSessionId)) return;
            Notifications.showApproval(
                    this,
                    String.valueOf(event.opt("id")),
                    sessionId,
                    titleFor(sessionId),
                    params.optString("name", "tool"),
                    params.optString("reason", ""));
        }
    }

    static void setActiveChat(String sessionId, String title) {
        activeChatSessionId = sessionId;
        if (title != null && !title.isEmpty()) sessionTitles.put(sessionId, title);
    }

    static void clearActiveChat(String sessionId) {
        if (activeChatSessionId != null && activeChatSessionId.equals(sessionId)) {
            activeChatSessionId = null;
        }
    }

    static void clearActiveChat() {
        activeChatSessionId = null;
    }

    static String titleFor(String sessionId) {
        String title = sessionTitles.get(sessionId);
        if (title == null || title.isEmpty()) {
            return sessionId == null || sessionId.isEmpty()
                    ? "会话" : sessionId.substring(0, Math.min(8, sessionId.length()));
        }
        return title;
    }

    static void putTitle(String sessionId, String title) {
        if (sessionId != null && !sessionId.isEmpty() && title != null && !title.isEmpty()) {
            sessionTitles.put(sessionId, title);
        }
    }

    static void updateTitles(JSONArray sessions) {
        if (sessions == null) return;
        for (int i = 0; i < sessions.length(); i++) {
            JSONObject item = sessions.optJSONObject(i);
            if (item == null) continue;
            String id = item.optString("id", "");
            String title = item.optString("title", "");
            if (title.isEmpty()) title = item.optString("firstPrompt", "");
            if (!id.isEmpty() && !title.isEmpty()) sessionTitles.put(id, Ui.compact(title, 100));
        }
    }

    static RemoteClient client(Context context) {
        return RemoteClient.get(context);
    }
}
