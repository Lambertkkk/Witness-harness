package com.liangyuan.witnessremote;

import android.app.Notification;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONObject;

/**
 * Keeps the SSE connection alive while the app is in the background. Android
 * freezes ordinary cached apps; an explicit foreground service avoids silently
 * missing the session events that the user asked to be notified about.
 */
public final class RemoteConnectionService extends Service implements RemoteClient.Listener {
    private static final int CONNECTION_NOTIFICATION_ID = 1001;
    private static final long STOP_AFTER_DISCONNECT_MS = 45_000;

    private RemoteClient client;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable stopWhenStillOffline = () -> {
        if (!client.isConnected()) stopSelf();
    };

    static void start(Context context) {
        try {
            if (!RemoteClient.get(context).hasCredentials()) return;
            ContextCompat.startForegroundService(
                    context, new Intent(context, RemoteConnectionService.class));
        } catch (Exception ignored) {
            // A background start can be refused; the next foreground screen retries.
        }
    }

    static void stop(Context context) {
        try {
            context.stopService(new Intent(context, RemoteConnectionService.class));
        } catch (Exception ignored) {
            // nothing to stop
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        client = RemoteClient.get(this);
        client.addListener(this);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (!client.hasCredentials()) {
            stopSelf();
            return START_NOT_STICKY;
        }
        startForegroundState(client.isConnected());
        handler.removeCallbacks(stopWhenStillOffline);
        if (!client.isConnected()) {
            handler.postDelayed(stopWhenStillOffline, STOP_AFTER_DISCONNECT_MS);
        }
        return START_NOT_STICKY;
    }

    private void startForegroundState(boolean connected) {
        try {
            ServiceCompat.startForeground(
                    this,
                    CONNECTION_NOTIFICATION_ID,
                    buildNotification(connected),
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } catch (Exception ignored) {
            // If the OS refuses the FGS, the activity-bound connection still works.
        }
    }

    private Notification buildNotification(boolean connected) {
        Intent intent = new Intent(this, SessionsActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pending = PendingIntent.getActivity(
                this,
                1001,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Builder(this, Notifications.CONNECTION_CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle("Witness Remote")
                .setContentText(connected ? "已连接 · 保持远程会话" : "正在连接电脑…")
                .setContentIntent(pending)
                .setOngoing(true)
                .setSilent(true)
                .setOnlyAlertOnce(true)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .build();
    }

    @Override
    public void onTransport(boolean connected) {
        handler.removeCallbacks(stopWhenStillOffline);
        if (connected) {
            try {
                NotificationManagerCompat.from(this)
                        .notify(CONNECTION_NOTIFICATION_ID, buildNotification(true));
            } catch (SecurityException ignored) {
                // startForeground remains valid even when notification permission is denied.
            }
        } else {
            try {
                NotificationManagerCompat.from(this)
                        .notify(CONNECTION_NOTIFICATION_ID, buildNotification(false));
            } catch (SecurityException ignored) {
                // ignore
            }
            handler.postDelayed(stopWhenStillOffline, STOP_AFTER_DISCONNECT_MS);
        }
    }

    @Override
    public void onEvent(JSONObject event) {
        // Alerts for completed tasks and approvals are posted by RemoteApp.
    }

    @Override
    public void onUnauthorized() {
        stopSelf();
    }

    @Override
    public void onDestroy() {
        handler.removeCallbacks(stopWhenStillOffline);
        if (client != null) client.removeListener(this);
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
