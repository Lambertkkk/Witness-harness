package com.liangyuan.witnessremote;

import android.app.Activity;
import android.content.Context;
import android.graphics.Color;
import android.net.Uri;
import android.view.View;
import android.view.Window;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;

import org.json.JSONObject;

import java.net.URI;
import java.text.SimpleDateFormat;
import java.time.Duration;
import java.time.Instant;
import java.util.Date;
import java.util.Locale;

final class Ui {
    private Ui() {}

    static int dp(Context context, float value) {
        return Math.round(value * context.getResources().getDisplayMetrics().density);
    }

    static void edgeToEdge(Activity activity, View root) {
        Window window = activity.getWindow();
        WindowCompat.setDecorFitsSystemWindows(window, false);
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);
        final int left = root.getPaddingLeft();
        final int top = root.getPaddingTop();
        final int right = root.getPaddingRight();
        final int bottom = root.getPaddingBottom();
        ViewCompat.setOnApplyWindowInsetsListener(root, (view, insets) -> {
            Insets bars = insets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
            view.setPadding(
                    left + bars.left,
                    top + bars.top,
                    right + bars.right,
                    bottom + Math.max(bars.bottom, ime.bottom));
            return insets;
        });
        ViewCompat.requestApplyInsets(root);
    }

    static String normalizeBaseUrl(String raw) {
        String value = raw == null ? "" : raw.trim();
        if (value.isEmpty()) return "";
        if (!value.contains("://")) value = "https://" + value;
        try {
            URI uri = new URI(value);
            String scheme = uri.getScheme();
            String host = uri.getHost();
            if (scheme == null || host == null) return "";
            scheme = scheme.toLowerCase(Locale.ROOT);
            if (!scheme.equals("https") && !scheme.equals("http")) return "";
            if (scheme.equals("http") && !isLocalTestHost(host)) return "";
            if (uri.getUserInfo() != null) return "";
            int port = uri.getPort();
            String base = scheme + "://" + host + (port > 0 ? ":" + port : "");
            return new URI(base).toString();
        } catch (Exception ignored) {
            return "";
        }
    }

    private static boolean isLocalTestHost(String host) {
        return host.equals("127.0.0.1") || host.equals("localhost") || host.equals("10.0.2.2");
    }

    static PairData parsePairPayload(String raw) {
        if (raw == null) return null;
        String text = raw.trim();
        try {
            if (text.startsWith("witnessremote://")) {
                Uri uri = Uri.parse(text);
                String url = uri.getQueryParameter("url");
                String code = uri.getQueryParameter("code");
                if (url != null && code != null) return new PairData(url, code);
            }
            if (text.startsWith("{")) {
                JSONObject json = new JSONObject(text);
                String url = json.optString("url", "");
                String code = json.optString("code", "");
                if (!url.isEmpty() && !code.isEmpty()) return new PairData(url, code);
            }
            if (text.contains("url=") && text.contains("code=")) {
                Uri uri = Uri.parse(text.startsWith("http") ? "witnessremote://pair?" + Uri.parse(text).getEncodedQuery() : text);
                String url = uri.getQueryParameter("url");
                String code = uri.getQueryParameter("code");
                if (url != null && code != null) return new PairData(url, code);
            }
        } catch (Exception ignored) {
            // fall through
        }
        return null;
    }

    static String prettyArgs(String raw) {
        if (raw == null) return "";
        String trimmed = raw.trim();
        if (trimmed.startsWith("{")) {
            try {
                JSONObject json = new JSONObject(trimmed);
                for (String key : new String[]{"command", "cmd", "path", "pattern", "query", "url"}) {
                    String value = json.optString(key, "");
                    if (!value.isEmpty()) return compact(value, 1200);
                }
            } catch (Exception ignored) {
                // show the raw arguments
            }
        }
        return compact(trimmed, 1200);
    }

    static String compact(String text, int max) {
        if (text == null) return "";
        String clean = text.replace('\r', '\n').trim();
        if (clean.length() <= max) return clean;
        return clean.substring(0, Math.max(0, max - 1)) + "…";
    }

    static String formatDuration(long ms) {
        if (ms <= 0) return "";
        if (ms < 1000) return ms + "ms";
        if (ms < 60_000) return String.format(Locale.ROOT, "%.1fs", ms / 1000.0);
        return (ms / 60_000) + "m" + ((ms % 60_000) / 1000) + "s";
    }

    static String relativeTime(Object raw) {
        if (raw == null) return "";
        long millis;
        try {
            if (raw instanceof Number) {
                long n = ((Number) raw).longValue();
                millis = n < 10_000_000_000L ? n * 1000L : n;
            } else {
                String text = String.valueOf(raw);
                if (text.isEmpty()) return "";
                millis = Instant.parse(text).toEpochMilli();
            }
        } catch (Exception ignored) {
            return "";
        }
        long delta = Math.max(0, System.currentTimeMillis() - millis);
        Duration d = Duration.ofMillis(delta);
        long minutes = d.toMinutes();
        if (minutes < 1) return "刚刚";
        if (minutes < 60) return minutes + " 分钟前";
        long hours = d.toHours();
        if (hours < 24) return hours + " 小时前";
        long days = d.toDays();
        if (days < 30) return days + " 天前";
        return new SimpleDateFormat("MM-dd", Locale.CHINA).format(new Date(millis));
    }

    static String folderName(String cwd) {
        if (cwd == null || cwd.isEmpty()) return "";
        String normalized = cwd.replace('\\', '/');
        while (normalized.endsWith("/") && normalized.length() > 1) {
            normalized = normalized.substring(0, normalized.length() - 1);
        }
        int slash = normalized.lastIndexOf('/');
        return slash >= 0 ? normalized.substring(slash + 1) : normalized;
    }

    static final class PairData {
        final String url;
        final String code;

        PairData(String url, String code) {
            this.url = url;
            this.code = code;
        }
    }
}
