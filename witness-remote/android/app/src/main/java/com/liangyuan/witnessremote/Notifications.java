package com.liangyuan.witnessremote;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

final class Notifications {
    static final String CHANNEL_ID = "witness_connected";
    static final String CONNECTION_CHANNEL_ID = "witness_connection_status";
    private static final Set<Integer> activeAlerts = ConcurrentHashMap.newKeySet();
    private Notifications() {}

    static void createChannel(Context context) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) return;
        NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                context.getString(R.string.notification_channel_name),
                NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription(context.getString(R.string.notification_channel_description));
        manager.createNotificationChannel(channel);

        NotificationChannel connectionChannel = new NotificationChannel(
                CONNECTION_CHANNEL_ID,
                context.getString(R.string.connection_channel_name),
                NotificationManager.IMPORTANCE_LOW);
        connectionChannel.setDescription(context.getString(R.string.connection_channel_description));
        connectionChannel.setShowBadge(false);
        manager.createNotificationChannel(connectionChannel);
    }

    static void showApproval(
            Context context,
            String approvalId,
            String sessionId,
            String sessionTitle,
            String toolName,
            String reason) {
        String title = "Witness · " + (sessionTitle == null || sessionTitle.isEmpty() ? "会话" : sessionTitle);
        String text = "需要确认：" + toolName;
        post(context, ("approval:" + approvalId).hashCode(), title, text,
                Ui.compact(reason == null ? "" : reason, 180), sessionId, sessionTitle);
    }

    static void showTaskEnded(
            Context context,
            String sessionId,
            String sessionTitle,
            String reason) {
        String result;
        if ("completed".equals(reason)) result = "任务完成";
        else if ("aborted".equals(reason) || "cancelled".equals(reason)) result = "任务已停止";
        else if ("error".equals(reason)) result = "任务失败";
        else result = "任务状态更新";
        String title = "Witness · " + (sessionTitle == null || sessionTitle.isEmpty() ? "会话" : sessionTitle);
        post(context, ("task:" + sessionId).hashCode(), title, result, "",
                sessionId, sessionTitle);
    }

    private static void post(
            Context context,
            int id,
            String title,
            String text,
            String detail,
            String sessionId,
            String sessionTitle) {
        try {
            Intent intent = new Intent(context, ChatActivity.class)
                    .putExtra(ChatActivity.EXTRA_SESSION_ID, sessionId)
                    .putExtra(ChatActivity.EXTRA_SESSION_TITLE, sessionTitle)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            PendingIntent pending = PendingIntent.getActivity(
                    context,
                    id,
                    intent,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
                    .setSmallIcon(R.drawable.ic_notification)
                    .setContentTitle(title)
                    .setContentText(text)
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(detail.isEmpty() ? text : text + "\n" + detail))
                    .setContentIntent(pending)
                    .setAutoCancel(true)
                    .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setDefaults(NotificationCompat.DEFAULT_ALL);
            NotificationManagerCompat.from(context).notify(id, builder.build());
            activeAlerts.add(id);
        } catch (SecurityException ignored) {
            // POST_NOTIFICATIONS was denied; the in-app state still works.
        }
    }

    static void cancelAll(Context context) {
        for (Integer id : activeAlerts) {
            try {
                NotificationManagerCompat.from(context).cancel(id);
            } catch (SecurityException ignored) {
                // nothing to cancel
            }
        }
        activeAlerts.clear();
    }
}
