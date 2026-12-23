package com.liangyuan.witnessremote;

import org.json.JSONObject;

final class SessionInfo {
    final String id;
    final String title;
    final String cwd;
    final String updatedAt;
    final boolean running;
    final boolean archived;
    final int turnCount;

    private SessionInfo(
            String id,
            String title,
            String cwd,
            String updatedAt,
            boolean running,
            boolean archived,
            int turnCount) {
        this.id = id;
        this.title = title;
        this.cwd = cwd;
        this.updatedAt = updatedAt;
        this.running = running;
        this.archived = archived;
        this.turnCount = turnCount;
    }

    static SessionInfo from(JSONObject json) {
        String id = json.optString("id", "");
        String title = json.optString("title", "").trim();
        String firstPrompt = json.optString("firstPrompt", "").trim();
        if (title.isEmpty()) title = firstPrompt;
        if (title.isEmpty()) title = "新会话";
        title = Ui.compact(title, 120);
        return new SessionInfo(
                id,
                title,
                json.optString("cwd", ""),
                json.optString("updatedAt", ""),
                json.optBoolean("running", false),
                json.optBoolean("archived", false),
                json.optInt("turnCount", 0));
    }
}
