package com.liangyuan.witnessremote;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.widget.TextView;
import android.widget.Toast;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.ContextCompat;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.RecyclerView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

public final class SessionsActivity extends AppCompatActivity implements RemoteClient.Listener {
    private RemoteClient client;
    private SessionAdapter adapter;
    private RecyclerView list;
    private TextView statusView;
    private TextView banner;
    private TextView emptyView;
    private View newButton;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable poll = () -> refreshSessions(false);
    private ActivityResultLauncher<String> notificationPermission;
    private boolean loading = false;
    private boolean pendingRefresh = false;
    private boolean redirected = false;
    private boolean started = false;
    private boolean created = false;
    private boolean showArchived = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        client = RemoteClient.init(this);
        if (!client.hasCredentials()) {
            goPair(false);
            return;
        }
        setContentView(R.layout.activity_sessions);
        Ui.edgeToEdge(this, findViewById(R.id.root));
        statusView = findViewById(R.id.tvStatus);
        banner = findViewById(R.id.tvBanner);
        emptyView = findViewById(R.id.tvEmpty);
        newButton = findViewById(R.id.btnNew);
        list = findViewById(R.id.listSessions);
        adapter = new SessionAdapter(this::openChat, this::openSessionMenu);
        list.setLayoutManager(new LinearLayoutManager(this));
        list.setAdapter(adapter);
        findViewById(R.id.btnMenu).setOnClickListener(view -> showMenu());
        newButton.setOnClickListener(view -> createSession());

        notificationPermission = registerForActivityResult(
                new ActivityResultContracts.RequestPermission(),
                granted -> { /* notifications are optional */ });
        created = true;
    }

    @Override
    protected void onStart() {
        super.onStart();
        if (!created) return;
        started = true;
        RemoteConnectionService.start(this);
        client.addListener(this);
        maybeAskNotificationPermission();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (!created) return;
        RemoteApp.clearActiveChat();
        refreshSessions(true);
        handler.removeCallbacks(poll);
        handler.postDelayed(poll, 5_000);
    }

    @Override
    protected void onPause() {
        handler.removeCallbacks(poll);
        super.onPause();
    }

    @Override
    protected void onStop() {
        started = false;
        client.removeListener(this);
        super.onStop();
    }

    @Override
    public void onTransport(boolean connected) {
        if (!created) return;
        if (connected) {
            statusView.setText("已连接 · " + (client.getServerName().isEmpty() ? "电脑" : client.getServerName()));
            hideBanner();
            refreshSessions(false);
        } else {
            statusView.setText("未连接，正在重连…");
            showBanner("连接中断，正在重连…", false);
        }
    }

    @Override
    public void onEvent(JSONObject event) {
        if (!created) return;
        String method = event.optString("method", "");
        if ("session/update".equals(method)) {
            JSONObject params = event.optJSONObject("params");
            JSONObject update = params == null ? null : params.optJSONObject("update");
            String type = update == null ? "" : update.optString("type", "");
            if ("agent_start".equals(type) || "agent_end".equals(type)
                    || "session_title".equals(type)) {
                handler.removeCallbacks(poll);
                handler.postDelayed(poll, 350);
            }
        } else if ("remote/sessions_changed".equals(method)) {
            handler.removeCallbacks(poll);
            handler.postDelayed(poll, 100);
        }
    }

    @Override
    public void onUnauthorized() {
        goPair(true);
    }

    private void refreshSessions(boolean showLoading) {
        if (!created || isFinishing() || isDestroyed()) return;
        if (loading) {
            pendingRefresh = true;
            return;
        }
        loading = true;
        pendingRefresh = false;
        if (showLoading && adapter.getItemCount() == 0) {
            emptyView.setText("正在加载会话…");
            emptyView.setVisibility(View.VISIBLE);
        }
        client.listSessions((ok, body, error, status) -> {
            if (isFinishing() || isDestroyed()) return;
            loading = false;
            if (ok) {
                List<SessionInfo> sessions = parseSessions(body);
                adapter.setSessions(sessions);
                emptyView.setText("还没有会话\n在电脑上打开 Witness，或新建一个会话");
                emptyView.setVisibility(sessions.isEmpty() ? View.VISIBLE : View.GONE);
                if (client.isConnected()) {
                    statusView.setText("已连接 · " + (client.getServerName().isEmpty() ? "电脑" : client.getServerName()));
                    hideBanner();
                }
            } else if (status != 401) {
                if (client.isConnected()) showBanner("刷新失败：" + (error == null ? "未知错误" : error), true);
            }
            if (pendingRefresh) {
                pendingRefresh = false;
                refreshSessions(false);
            }
        });
    }

    private List<SessionInfo> parseSessions(JSONObject body) {
        List<SessionInfo> sessions = new ArrayList<>();
        JSONArray array = body.optJSONArray("sessions");
        if (array == null) return sessions;
        RemoteApp.updateTitles(array);
        for (int i = 0; i < array.length(); i++) {
            JSONObject item = array.optJSONObject(i);
            if (item == null) continue;
            if (!showArchived && item.optBoolean("archived", false)) continue;
            SessionInfo info = SessionInfo.from(item);
            if (!info.id.isEmpty()) sessions.add(info);
        }
        Collections.sort(sessions, (a, b) -> {
            if (a.archived != b.archived) return a.archived ? 1 : -1;
            if (a.running != b.running) return a.running ? -1 : 1;
            long left = epoch(a.updatedAt);
            long right = epoch(b.updatedAt);
            return Long.compare(right, left);
        });
        return sessions;
    }

    private static long epoch(String iso) {
        try {
            return Instant.parse(iso).toEpochMilli();
        } catch (Exception ignored) {
            return 0;
        }
    }

    private void createSession() {
        newButton.setEnabled(false);
        newButton.setAlpha(0.6f);
        ((TextView) newButton).setText("正在创建…");
        client.newSession((ok, body, error, status) -> {
            if (isFinishing() || isDestroyed()) return;
            newButton.setEnabled(true);
            newButton.setAlpha(1f);
            ((TextView) newButton).setText("新建会话");
            if (ok && body != null && !body.optString("sessionId", "").isEmpty()) {
                Intent intent = new Intent(this, ChatActivity.class)
                        .putExtra(ChatActivity.EXTRA_SESSION_ID, body.optString("sessionId", ""))
                        .putExtra(ChatActivity.EXTRA_SESSION_TITLE, "新会话");
                startActivity(intent);
            } else {
                Toast.makeText(this, error == null ? "创建会话失败" : error, Toast.LENGTH_LONG).show();
            }
        });
    }

    private void openChat(SessionInfo session) {
        Intent intent = new Intent(this, ChatActivity.class)
                .putExtra(ChatActivity.EXTRA_SESSION_ID, session.id)
                .putExtra(ChatActivity.EXTRA_SESSION_TITLE, session.title);
        startActivity(intent);
    }

    private void showMenu() {
        String[] items = new String[]{
                "刷新会话",
                showArchived ? "隐藏已归档会话" : "显示已归档会话",
                "本机配对信息",
                "断开并清除本机配对"
        };
        new AlertDialog.Builder(this)
                .setTitle("Witness Remote")
                .setItems(items, (dialog, which) -> {
                    if (which == 0) refreshSessions(true);
                    else if (which == 1) {
                        showArchived = !showArchived;
                        refreshSessions(true);
                    } else if (which == 2) showPairInfo();
                    else confirmDisconnect();
                })
                .show();
    }

    private void openSessionMenu(SessionInfo session) {
        String archiveLabel = session.archived ? "取消归档" : "归档会话";
        new AlertDialog.Builder(this)
                .setTitle(session.title)
                .setItems(new String[]{archiveLabel, "打开会话"}, (dialog, which) -> {
                    dialog.dismiss();
                    if (which == 0) setArchived(session, !session.archived);
                    else openChat(session);
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private void setArchived(SessionInfo session, boolean archived) {
        client.archiveSession(session.id, archived, (ok, body, error, status) -> {
            if (isFinishing() || isDestroyed()) return;
            if (ok) {
                Toast.makeText(this, archived ? "会话已归档" : "会话已取消归档", Toast.LENGTH_SHORT).show();
                refreshSessions(false);
            } else {
                Toast.makeText(this, error == null ? "更新归档状态失败" : error, Toast.LENGTH_LONG).show();
            }
        });
    }

    private void showPairInfo() {
        String info = "电脑：" + (client.getServerName().isEmpty() ? "未知" : client.getServerName())
                + "\n入口：" + client.getBaseUrl()
                + "\n\n设备令牌由 Android Keystore 加密保存在本机。"
                + "\n如需撤销，可在电脑运行 witness-remote devices 后 revoke <设备ID>。";
        new AlertDialog.Builder(this)
                .setTitle("已配对设备")
                .setMessage(info)
                .setPositiveButton("关闭", null)
                .show();
    }

    private void confirmDisconnect() {
        new AlertDialog.Builder(this)
                .setTitle("断开并清除本机配对？")
                .setMessage("手机上保存的设备密钥会被删除，需要重新扫码配对。电脑上的会话不会受到影响。")
                .setNegativeButton("取消", null)
                .setPositiveButton("断开", (dialog, which) -> {
                    client.clearCredentials();
                    RemoteConnectionService.stop(this);
                    goPair(false);
                })
                .show();
    }

    private void maybeAskNotificationPermission() {
        if (Build.VERSION.SDK_INT < 33) return;
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED) return;
        boolean asked = getSharedPreferences("witness_ui", MODE_PRIVATE)
                .getBoolean("notification_asked", false);
        if (asked) return;
        getSharedPreferences("witness_ui", MODE_PRIVATE).edit()
                .putBoolean("notification_asked", true).apply();
        notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS);
    }

    private void showBanner(String text, boolean error) {
        banner.setText(text);
        banner.setBackgroundResource(error ? R.drawable.bg_error_notice : R.drawable.bg_banner_warning);
        banner.setTextColor(ContextCompat.getColor(this, error ? R.color.danger : R.color.warning));
        banner.setVisibility(View.VISIBLE);
    }

    private void hideBanner() {
        banner.setVisibility(View.GONE);
    }

    private void goPair(boolean unauthorized) {
        if (redirected) return;
        redirected = true;
        RemoteConnectionService.stop(this);
        client.clearCredentials();
        Intent intent = new Intent(this, PairActivity.class)
                .putExtra(PairActivity.EXTRA_FORCE_PAIR, unauthorized)
                .putExtra(PairActivity.EXTRA_NOTICE, unauthorized
                        ? "此设备的授权已失效，请重新扫描电脑上的配对码。" : null)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
        startActivity(intent);
        finish();
    }
}
