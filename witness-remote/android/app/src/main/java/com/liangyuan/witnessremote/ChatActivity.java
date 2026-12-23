package com.liangyuan.witnessremote;

import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.OpenableColumns;
import android.text.TextUtils;
import android.view.View;
import android.view.ViewGroup;
import android.widget.EditText;
import android.widget.LinearLayout;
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

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;

public final class ChatActivity extends AppCompatActivity implements RemoteClient.Listener {
    static final String EXTRA_SESSION_ID = "session_id";
    static final String EXTRA_SESSION_TITLE = "session_title";
    private static final int HISTORY_LIMIT = 120;
    private static final int MAX_ATTACHMENTS = 4;

    private RemoteClient client;
    private String sessionId;
    private String title = "会话";
    private Transcript transcript;
    private MessageAdapter adapter;
    private RecyclerView list;
    private LinearLayoutManager layoutManager;
    private EditText input;
    private View sendButton;
    private View stopButton;
    private View attachButton;
    private View attachmentScroll;
    private LinearLayout attachmentList;
    private TextView subtitle;
    private TextView titleView;
    private TextView runState;
    private TextView banner;
    private TextView emptyView;
    private TextView modelNameView;
    private final ArrayList<ModelChoice> models = new ArrayList<>();
    private final ArrayList<PendingAttachment> pendingAttachments = new ArrayList<>();
    private ActivityResultLauncher<String[]> attachmentPicker;
    private int uploadsInFlight = 0;
    private String currentModelId = "";
    private String currentModelProvider = "";
    private String currentModelLabel = "";
    private String currentModelProviderLabel = "";
    private boolean switchingModel = false;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ArrayList<JSONObject> buffer = new ArrayList<>();
    private boolean connected = false;
    private boolean remoteReady = true;
    private boolean transportInitialized = false;
    private boolean loading = false;
    private boolean rebuilding = false;
    private boolean loaded = false;
    private boolean desktopReplayActive = false;
    private boolean ignoringOlderReplay = false;
    private boolean sending = false;
    private boolean stopping = false;
    private boolean destroyed = false;
    private boolean redirected = false;
    private boolean nearBottom = true;
    private int loadGeneration = 0;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        client = RemoteClient.init(this);
        if (!client.hasCredentials()) {
            goPair(false);
            return;
        }
        Intent intent = getIntent();
        sessionId = intent.getStringExtra(EXTRA_SESSION_ID);
        if (sessionId == null || sessionId.isEmpty()) {
            finish();
            return;
        }
        String suppliedTitle = intent.getStringExtra(EXTRA_SESSION_TITLE);
        if (suppliedTitle != null && !suppliedTitle.isEmpty()) title = suppliedTitle;
        else title = RemoteApp.titleFor(sessionId);

        setContentView(R.layout.activity_chat);
        Ui.edgeToEdge(this, findViewById(R.id.root));
        titleView = findViewById(R.id.tvTitle);
        subtitle = findViewById(R.id.tvSub);
        runState = findViewById(R.id.tvRunState);
        banner = findViewById(R.id.tvBanner);
        emptyView = findViewById(R.id.tvEmpty);
        input = findViewById(R.id.etInput);
        sendButton = findViewById(R.id.btnSend);
        stopButton = findViewById(R.id.btnStop);
        attachButton = findViewById(R.id.btnAttach);
        attachmentScroll = findViewById(R.id.attachmentScroll);
        attachmentList = findViewById(R.id.attachmentList);
        list = findViewById(R.id.listMessages);
        modelNameView = findViewById(R.id.tvModelName);
        modelNameView.setOnClickListener(view -> showModelPicker());
        titleView.setText(title);

        transcript = new Transcript();
        adapter = new MessageAdapter(transcript, this::onApprovalDecision);
        layoutManager = new LinearLayoutManager(this);
        list.setLayoutManager(layoutManager);
        list.setAdapter(adapter);
        list.addOnScrollListener(new RecyclerView.OnScrollListener() {
            @Override
            public void onScrolled(RecyclerView recyclerView, int dx, int dy) {
                nearBottom = isNearBottom();
            }
        });
        findViewById(R.id.btnBack).setOnClickListener(view -> goSessions());
        sendButton.setOnClickListener(view -> sendPrompt());
        stopButton.setOnClickListener(view -> stopTask());
        attachButton.setOnClickListener(view -> openAttachmentPicker());
        attachmentPicker = registerForActivityResult(
                new ActivityResultContracts.OpenMultipleDocuments(),
                uris -> {
                    if (uris != null && !uris.isEmpty()) handlePickedUris(uris);
                });
        emptyView.setText("在下方输入消息，交给电脑上的 Witness");
        updateAttachmentTray();
        updateUi();
    }

    @Override
    protected void onStart() {
        super.onStart();
        if (destroyed || sessionId == null) return;
        RemoteConnectionService.start(this);
        client.addListener(this);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (sessionId == null) return;
        RemoteApp.setActiveChat(sessionId, title);
        if (client.isConnected() && !loading) startResume();
        else updateUi();
        loadModels();
    }

    @Override
    protected void onPause() {
        if (sessionId != null) RemoteApp.clearActiveChat(sessionId);
        super.onPause();
    }

    @Override
    protected void onStop() {
        client.removeListener(this);
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        destroyed = true;
        loadGeneration++;
        buffer.clear();
        client.removeListener(this);
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        goSessions();
    }

    @Override
    public void onTransport(boolean nextConnected) {
        if (destroyed) return;
        if (transportInitialized && nextConnected == connected) {
            updateUi();
            return;
        }
        boolean wasConnected = connected;
        connected = nextConnected;
        transportInitialized = true;
        if (connected) {
            loadModels();
            if (!wasConnected || !loaded) startResume();
            else updateUi();
        } else {
            loadGeneration++;
            loading = false;
            rebuilding = false;
            loaded = false;
            desktopReplayActive = false;
            ignoringOlderReplay = false;
            buffer.clear();
            updateUi();
        }
    }

    @Override
    public void onUnauthorized() {
        goPair(true);
    }

    @Override
    public void onEvent(JSONObject event) {
        if (destroyed) return;
        String method = event.optString("method", "");
        JSONObject params = event.optJSONObject("params");
        if (params == null) params = new JSONObject();
        if ("remote/hello".equals(method) || "remote/status".equals(method)) {
            remoteReady = params.optBoolean("ready", true) && params.optBoolean("enabled", true);
            updateUi();
            return;
        }
        if ("remote/model_changed".equals(method)) {
            String nextId = params.optString("modelId", "");
            String nextLabel = params.optString("label", "");
            if (!nextLabel.isEmpty()) {
                currentModelId = nextId;
                currentModelProvider = params.optString("provider", "");
                currentModelLabel = nextLabel;
                currentModelProviderLabel = params.optString("providerLabel", currentModelProvider);
                updateModelUi();
            }
            return;
        }
        if ("remote/user_prompt".equals(method)) {
            if (!sessionId.equals(params.optString("sessionId", ""))) return;
            if (rebuilding) {
                buffer.add(event);
                return;
            }
            boolean stick = nearBottom;
            if (applyEvent(event)) {
                adapter.notifyDataSetChanged();
                updateUi();
                if (stick) scrollToBottom(false);
            }
            return;
        }
        if ("remote/replay_started".equals(method)) {
            if (!sessionId.equals(params.optString("sessionId", ""))) return;
            if (params.optBoolean("older", false)) {
                ignoringOlderReplay = true;
                return;
            }
            loadGeneration++;
            buffer.clear();
            desktopReplayActive = true;
            ignoringOlderReplay = false;
            rebuilding = true;
            loading = true;
            loaded = false;
            nearBottom = true;
            transcript.clear();
            adapter.notifyDataSetChanged();
            updateUi();
            return;
        }
        if ("remote/replay_finished".equals(method)) {
            if (!sessionId.equals(params.optString("sessionId", ""))) return;
            if (params.optBoolean("older", false)) {
                if (ignoringOlderReplay) {
                    ignoringOlderReplay = false;
                    if (connected) startResume();
                }
                return;
            }
            if (!desktopReplayActive) return;
            desktopReplayActive = false;
            loading = false;
            rebuilding = false;
            ignoringOlderReplay = false;
            boolean ok = params.optBoolean("ok", true);
            if (ok) {
                loaded = true;
                ArrayList<JSONObject> replay = new ArrayList<>(buffer);
                buffer.clear();
                for (JSONObject buffered : replay) applyEvent(buffered);
            } else {
                loaded = false;
                buffer.clear();
                transcript.addError("同步电脑端会话历史失败，正在重试…");
            }
            adapter.notifyDataSetChanged();
            updateUi();
            scrollToBottom(false);
            if (ok) refreshRunning(loadGeneration);
            else startResume();
            return;
        }
        String sid = params.optString("sessionId", "");
        if (!sessionId.equals(sid)) return;
        if (ignoringOlderReplay) return;
        boolean relevant = "session/request_permission".equals(method)
                || "remote/approval_resolved".equals(method)
                || "session/update".equals(method)
                || "error".equals(method);
        if (!relevant) return;
        if (rebuilding) {
            buffer.add(event);
            return;
        }
        boolean stick = nearBottom;
        boolean changed = applyEvent(event);
        if (changed) {
            adapter.notifyDataSetChanged();
            updateUi();
            if (stick) scrollToBottom(false);
        }
    }

    private boolean applyEvent(JSONObject event) {
        String method = event.optString("method", "");
        JSONObject params = event.optJSONObject("params");
        if (params == null) params = new JSONObject();
        if ("session/request_permission".equals(method)) {
            return transcript.addApproval(String.valueOf(event.opt("id")), params);
        }
        if ("remote/approval_resolved".equals(method)) {
            return transcript.resolveApproval(params.optString("approvalId", ""),
                    params.optString("decision", "decline"));
        }
        if ("remote/user_prompt".equals(method)) {
            String text = params.optString("text", "");
            JSONArray attachments = params.optJSONArray("attachments");
            StringBuilder combined = new StringBuilder(text);
            if (attachments != null) {
                for (int i = 0; i < attachments.length(); i++) {
                    JSONObject item = attachments.optJSONObject(i);
                    if (item == null) continue;
                    String name = item.optString("name", "");
                    if (name.isEmpty()) continue;
                    combined.append("\n\n")
                            .append("image".equals(item.optString("kind", "")) ? "[图片] " : "[文件] ")
                            .append(name);
                }
            }
            String message = combined.toString().trim();
            if (message.isEmpty()) return false;
            return transcript.addLocalUserMessage(message);
        }
        if ("error".equals(method)) {
            return transcript.addError(params.optString("message", "服务端错误"));
        }
        if ("session/update".equals(method)) {
            JSONObject update = params.optJSONObject("update");
            if (update == null) return false;
            if ("session_title".equals(update.optString("type", ""))) {
                String nextTitle = update.optString("title", "").trim();
                if (nextTitle.isEmpty() || nextTitle.equals(title)) return false;
                title = nextTitle;
                titleView.setText(title);
                RemoteApp.putTitle(sessionId, title);
                return true;
            }
            return transcript.processUpdate(update);
        }
        return false;
    }

    private void startResume() {
        if (destroyed || !connected || loading || isFinishing() || desktopReplayActive) return;
        final int gen = ++loadGeneration;
        loading = true;
        loaded = false;
        rebuilding = true;
        buffer.clear();
        nearBottom = true;
        transcript.clear();
        adapter.notifyDataSetChanged();
        updateUi();
        client.resume(sessionId, HISTORY_LIMIT, (ok, body, error, status) -> {
            if (destroyed || isFinishing() || gen != loadGeneration) return;
            loading = false;
            if (ok) {
                rebuilding = false;
                loaded = true;
                ArrayList<JSONObject> replay = new ArrayList<>(buffer);
                buffer.clear();
                for (JSONObject event : replay) applyEvent(event);
                adapter.notifyDataSetChanged();
                updateUi();
                scrollToBottom(false);
                refreshRunning(gen);
            } else {
                rebuilding = false;
                loaded = false;
                buffer.clear();
                transcript.addError("恢复会话失败：" + (error == null ? "未知错误" : error));
                adapter.notifyDataSetChanged();
                updateUi();
                scrollToBottom(false);
            }
        });
    }

    private void refreshRunning(int gen) {
        client.listSessions((ok, body, error, status) -> {
            if (destroyed || gen != loadGeneration || !ok || body == null) return;
            JSONArray sessions = body.optJSONArray("sessions");
            if (sessions == null) return;
            for (int i = 0; i < sessions.length(); i++) {
                JSONObject item = sessions.optJSONObject(i);
                if (item == null || !sessionId.equals(item.optString("id", ""))) continue;
                boolean wasRunning = transcript.isRunning();
                transcript.setRunning(item.optBoolean("running", false));
                String candidate = item.optString("title", "").trim();
                if (candidate.isEmpty()) candidate = item.optString("firstPrompt", "").trim();
                if (!candidate.isEmpty() && !candidate.equals(title)) {
                    title = Ui.compact(candidate, 120);
                    titleView.setText(title);
                    RemoteApp.putTitle(sessionId, title);
                }
                if (wasRunning != transcript.isRunning()) {
                    adapter.notifyDataSetChanged();
                    updateUi();
                    scrollToBottom(false);
                }
                break;
            }
        });
    }

    private void sendPrompt() {
        if (sending || !connected || loading) return;
        if (uploadsInFlight > 0) {
            Toast.makeText(this, "附件仍在上传，请稍候", Toast.LENGTH_SHORT).show();
            return;
        }
        String typed = input.getText().toString().trim();
        if (typed.isEmpty() && pendingAttachments.isEmpty()) return;
        final String rawText = typed.isEmpty() ? "请查看我发送的附件。" : typed;
        final ArrayList<PendingAttachment> attachments = new ArrayList<>(pendingAttachments);
        final String displayText = (rawText + attachmentSuffix(attachments)).trim();
        JSONObject body = new JSONObject();
        try {
            body.put("sessionId", sessionId);
            body.put("text", rawText);
            if (!attachments.isEmpty()) {
                JSONArray array = new JSONArray();
                for (PendingAttachment attachment : attachments) {
                    array.put(new JSONObject().put("id", attachment.id));
                }
                body.put("attachments", array);
            }
        } catch (Exception error) {
            Toast.makeText(this, "请求编码失败", Toast.LENGTH_SHORT).show();
            return;
        }
        sending = true;
        updateUi();
        // Reuse the normal JSON request path through a custom JSON body so the
        // attachment list travels in the same atomic prompt as its text.
        client.promptWithAttachments(body, (ok, responseBody, error, status) -> {
            if (destroyed || isFinishing()) return;
            sending = false;
            if (ok) {
                transcript.addLocalUserMessage(displayText);
                transcript.setRunning(true);
                input.setText("");
                pendingAttachments.clear();
                updateAttachmentTray();
                adapter.notifyDataSetChanged();
                updateUi();
                scrollToBottom(true);
            } else {
                Toast.makeText(this, error == null ? "发送失败" : error, Toast.LENGTH_LONG).show();
                updateUi();
            }
        });
    }

    private void openAttachmentPicker() {
        if (!connected || loading) {
            Toast.makeText(this, "连接就绪后再添加附件", Toast.LENGTH_SHORT).show();
            return;
        }
        int slots = MAX_ATTACHMENTS - pendingAttachments.size() - uploadsInFlight;
        if (slots <= 0) {
            Toast.makeText(this, "每条消息最多添加 4 个附件", Toast.LENGTH_SHORT).show();
            return;
        }
        attachmentPicker.launch(new String[]{"*/*"});
    }

    private void handlePickedUris(List<Uri> uris) {
        int slots = MAX_ATTACHMENTS - pendingAttachments.size() - uploadsInFlight;
        if (slots <= 0) {
            Toast.makeText(this, "每条消息最多添加 4 个附件", Toast.LENGTH_SHORT).show();
            return;
        }
        int take = Math.min(slots, uris.size());
        if (uris.size() > take) {
            Toast.makeText(this, "最多添加 4 个附件，已选取前 " + take + " 个", Toast.LENGTH_LONG).show();
        }
        for (int i = 0; i < take; i++) beginAttachmentUpload(uris.get(i));
    }

    private void beginAttachmentUpload(Uri uri) {
        uploadsInFlight++;
        updateUi();
        new Thread(() -> {
            String name = "附件";
            String errorMessage = null;
            try {
                ContentResolver resolver = getContentResolver();
                String[] projection = new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
                long declaredSize = -1;
                try (Cursor cursor = resolver.query(uri, projection, null, null, null)) {
                    if (cursor != null && cursor.moveToFirst()) {
                        int nameColumn = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                        int sizeColumn = cursor.getColumnIndex(OpenableColumns.SIZE);
                        if (nameColumn >= 0) {
                            String queried = cursor.getString(nameColumn);
                            if (queried != null && !queried.trim().isEmpty()) name = queried.trim();
                        }
                        if (sizeColumn >= 0 && !cursor.isNull(sizeColumn)) declaredSize = cursor.getLong(sizeColumn);
                    }
                } catch (Exception ignored) {
                    // Some providers do not expose a cursor; fall back to bytes/MIME.
                }
                if (name.equals("附件")) {
                    String last = uri.getLastPathSegment();
                    if (last != null && !last.isEmpty()) name = last;
                    else name = "attachment";
                }
                String mime = normalizeMime(resolver.getType(uri), name);
                boolean image = isSupportedImage(mime);
                long limit = image ? 10L * 1024L * 1024L : 20L * 1024L * 1024L;
                if (declaredSize > limit) {
                    errorMessage = image ? "图片不能超过 10MB" : "文件不能超过 20MB";
                } else {
                    byte[] data = readBytes(resolver.openInputStream(uri), limit);
                    final String uploadName = name;
                    final String kind = image ? "image" : "file";
                    runOnUiThread(() -> client.uploadAttachment(
                            sessionId, uploadName, mime, kind, data,
                            (ok, body, error, status) -> {
                                if (destroyed || isFinishing()) return;
                                uploadsInFlight = Math.max(0, uploadsInFlight - 1);
                                if (ok && body != null) {
                                    JSONObject upload = body.optJSONObject("upload");
                                    if (upload != null) {
                                        pendingAttachments.add(PendingAttachment.from(upload, uploadName, kind, mime));
                                        updateAttachmentTray();
                                    }
                                } else {
                                    Toast.makeText(this,
                                            error == null ? ("上传「" + uploadName + "」失败") : error,
                                            Toast.LENGTH_LONG).show();
                                }
                                updateUi();
                            }));
                    return;
                }
            } catch (Exception error) {
                errorMessage = error.getMessage() == null ? "读取附件失败" : error.getMessage();
            }
            final String message = errorMessage;
            final String uploadName = name;
            runOnUiThread(() -> {
                if (destroyed || isFinishing()) return;
                uploadsInFlight = Math.max(0, uploadsInFlight - 1);
                Toast.makeText(this, "无法添加「" + uploadName + "」：" + message, Toast.LENGTH_LONG).show();
                updateUi();
            });
        }, "witness-upload-read").start();
    }

    private static byte[] readBytes(InputStream input, long limit) throws Exception {
        if (input == null) throw new IllegalArgumentException("无法读取附件");
        try (InputStream stream = input; ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            long total = 0;
            int read;
            while ((read = stream.read(buffer)) >= 0) {
                total += read;
                if (total > limit) throw new IllegalArgumentException("附件过大");
                output.write(buffer, 0, read);
            }
            return output.toByteArray();
        }
    }

    private static String normalizeMime(String raw, String name) {
        String mime = raw == null ? "" : raw.trim().toLowerCase(Locale.ROOT);
        if (mime.equals("image/jpg")) mime = "image/jpeg";
        if (!mime.isEmpty()) return mime;
        String lower = name == null ? "" : name.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".gif")) return "image/gif";
        if (lower.endsWith(".pdf")) return "application/pdf";
        if (lower.endsWith(".txt") || lower.endsWith(".md")) return "text/plain";
        return "application/octet-stream";
    }

    private static boolean isSupportedImage(String mime) {
        return "image/png".equals(mime) || "image/jpeg".equals(mime)
                || "image/webp".equals(mime) || "image/gif".equals(mime);
    }

    private String attachmentSuffix(List<PendingAttachment> attachments) {
        if (attachments.isEmpty()) return "";
        StringBuilder suffix = new StringBuilder();
        for (PendingAttachment attachment : attachments) {
            suffix.append("\n\n")
                    .append("image".equals(attachment.kind) ? "[图片] " : "[文件] ")
                    .append(attachment.name);
        }
        return suffix.toString();
    }

    private void updateAttachmentTray() {
        if (attachmentList == null || attachmentScroll == null) return;
        attachmentList.removeAllViews();
        if (pendingAttachments.isEmpty()) {
            attachmentScroll.setVisibility(View.GONE);
            return;
        }
        attachmentScroll.setVisibility(View.VISIBLE);
        for (int i = 0; i < pendingAttachments.size(); i++) {
            final PendingAttachment attachment = pendingAttachments.get(i);
            TextView chip = new TextView(this);
            String prefix = "image".equals(attachment.kind) ? "[图片] " : "[文件] ";
            chip.setText(prefix + attachment.name + "  ×");
            chip.setTextSize(12f);
            chip.setTextColor(ContextCompat.getColor(this, R.color.text_secondary));
            chip.setBackgroundResource(R.drawable.bg_attachment_chip);
            chip.setSingleLine(true);
            chip.setEllipsize(TextUtils.TruncateAt.END);
            chip.setMaxWidth(Ui.dp(this, 230));
            chip.setPadding(Ui.dp(this, 11), Ui.dp(this, 7), Ui.dp(this, 11), Ui.dp(this, 7));
            chip.setContentDescription("移除附件 " + attachment.name);
            LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            params.setMarginEnd(Ui.dp(this, 6));
            chip.setLayoutParams(params);
            chip.setOnClickListener(view -> {
                pendingAttachments.remove(attachment);
                updateAttachmentTray();
                updateUi();
            });
            attachmentList.addView(chip);
        }
    }

    private void stopTask() {
        if (stopping || !connected) return;
        stopping = true;
        updateUi();
        client.cancel(sessionId, (ok, body, error, status) -> {
            if (destroyed || isFinishing()) return;
            stopping = false;
            if (!ok) Toast.makeText(this, error == null ? "停止失败" : error, Toast.LENGTH_LONG).show();
            else Toast.makeText(this, "已请求停止", Toast.LENGTH_SHORT).show();
            updateUi();
        });
    }

    private void onApprovalDecision(String approvalId, String decision) {
        if (!connected) return;
        if (!transcript.markApprovalSending(approvalId)) return;
        adapter.notifyDataSetChanged();
        updateUi();
        client.decide(approvalId, decision, (ok, body, error, status) -> {
            if (destroyed || isFinishing()) return;
            if (ok) {
                if (transcript.resolveApproval(approvalId, decision)) {
                    adapter.notifyDataSetChanged();
                    updateUi();
                }
            } else {
                transcript.markApprovalFailed(approvalId,
                        error == null ? "审批失败" : error, status == 409 || status == 410);
                adapter.notifyDataSetChanged();
                updateUi();
                Toast.makeText(this, error == null ? "审批失败" : error, Toast.LENGTH_LONG).show();
            }
        });
    }

    private void loadModels() {
        if (destroyed || !client.hasCredentials()) return;
        client.listModels((ok, body, error, status) -> {
            if (destroyed || isFinishing() || !ok || body == null) return;
            applyModelPayload(body);
        });
    }

    private void applyModelPayload(JSONObject body) {
        JSONArray array = body.optJSONArray("models");
        if (array != null) {
            models.clear();
            for (int i = 0; i < array.length(); i++) {
                ModelChoice choice = ModelChoice.from(array.optJSONObject(i));
                if (choice != null) models.add(choice);
            }
        }
        JSONObject current = body.optJSONObject("current");
        if (current != null) {
            currentModelId = current.optString("modelId", currentModelId);
            currentModelProvider = current.optString("provider", currentModelProvider);
            currentModelLabel = current.optString("label", currentModelLabel);
            currentModelProviderLabel = current.optString("providerLabel", currentModelProviderLabel);
        }
        updateModelUi();
    }

    private void updateModelUi() {
        if (modelNameView == null) return;
        String label = currentModelLabel.isEmpty() ? "选择模型" : currentModelLabel;
        modelNameView.setText(label + "  ▾");
        boolean busy = switchingModel || transcript.isRunning() || sending || loading;
        modelNameView.setAlpha(busy ? 0.65f : 1f);
        modelNameView.setContentDescription("当前模型 " + label + "，点按切换");
    }

    private void showModelPicker() {
        if (!connected || loading) {
            Toast.makeText(this, "连接就绪后再切换模型", Toast.LENGTH_SHORT).show();
            return;
        }
        if (transcript.isRunning() || sending) {
            Toast.makeText(this, "请先停止当前任务，再切换模型", Toast.LENGTH_SHORT).show();
            return;
        }
        if (switchingModel) return;
        if (models.isEmpty()) {
            Toast.makeText(this, "模型列表尚未读取，稍后再试", Toast.LENGTH_SHORT).show();
            loadModels();
            return;
        }
        showProviderPicker();
    }

    /** Step 1 of model switching: pick a provider from a short list. */
    private void showProviderPicker() {
        LinkedHashMap<String, String> providerLabels = new LinkedHashMap<>();
        LinkedHashMap<String, Integer> providerCounts = new LinkedHashMap<>();
        for (ModelChoice choice : models) {
            if (!providerLabels.containsKey(choice.provider)) {
                providerLabels.put(choice.provider, choice.providerLabel);
            }
            Integer count = providerCounts.get(choice.provider);
            providerCounts.put(choice.provider, count == null ? 1 : count + 1);
        }
        ArrayList<String> providerIds = new ArrayList<>(providerLabels.keySet());
        String[] items = new String[providerIds.size()];
        int checked = -1;
        for (int i = 0; i < providerIds.size(); i++) {
            String provider = providerIds.get(i);
            boolean current = provider.equals(currentModelProvider);
            if (current) checked = i;
            items[i] = providerLabels.get(provider)
                    + "（" + providerCounts.get(provider) + " 个模型"
                    + (current ? " · 当前" : "") + "）";
        }
        new AlertDialog.Builder(this)
                .setTitle("选择供应商")
                .setSingleChoiceItems(items, checked, (dialog, which) -> {
                    dialog.dismiss();
                    String provider = providerIds.get(which);
                    showModelListForProvider(provider, providerLabels.get(provider));
                })
                .setNegativeButton("取消", null)
                .show();
    }

    /** Step 2: models of the chosen provider only. */
    private void showModelListForProvider(String provider, String providerLabel) {
        ArrayList<ModelChoice> choices = new ArrayList<>();
        for (ModelChoice choice : models) {
            if (choice.provider.equals(provider)) choices.add(choice);
        }
        if (choices.isEmpty()) return;
        String[] labels = new String[choices.size()];
        int checked = -1;
        for (int i = 0; i < choices.size(); i++) {
            ModelChoice choice = choices.get(i);
            labels[i] = choice.hint.isEmpty()
                    ? choice.label
                    : choice.label + " — " + choice.hint;
            if (choice.id.equals(currentModelId) && choice.provider.equals(currentModelProvider)) {
                checked = i;
            }
        }
        new AlertDialog.Builder(this)
                .setTitle(providerLabel)
                .setSingleChoiceItems(labels, checked, (dialog, which) -> {
                    dialog.dismiss();
                    ModelChoice selected = choices.get(which);
                    if (selected.id.equals(currentModelId) && selected.provider.equals(currentModelProvider)) {
                        return;
                    }
                    switchModel(selected);
                })
                .setNegativeButton("返回", (dialog, which) -> showProviderPicker())
                .show();
    }

    private void switchModel(ModelChoice choice) {
        if (switchingModel) return;
        switchingModel = true;
        updateModelUi();
        client.setModel(choice.provider, choice.id, (ok, body, error, status) -> {
            if (destroyed || isFinishing()) return;
            switchingModel = false;
            if (ok && body != null) {
                applyModelPayload(body);
                if (currentModelLabel.isEmpty()) {
                    currentModelId = choice.id;
                    currentModelProvider = choice.provider;
                    currentModelLabel = choice.label;
                    currentModelProviderLabel = choice.providerLabel;
                }
                updateModelUi();
                Toast.makeText(this, "已切换为 " + choice.label + "，下一轮对话生效", Toast.LENGTH_SHORT).show();
            } else {
                Toast.makeText(this, error == null ? "切换模型失败" : error, Toast.LENGTH_LONG).show();
                updateModelUi();
                loadModels();
            }
        });
    }

    private void updateUi() {
        if (sessionId == null) return;
        boolean canSend = connected && remoteReady && !sending && !loading && uploadsInFlight == 0;
        sendButton.setEnabled(canSend);
        sendButton.setAlpha(canSend ? 1f : 0.45f);
        boolean canAttach = connected && remoteReady && !loading;
        attachButton.setEnabled(canAttach);
        attachButton.setAlpha(canAttach ? 1f : 0.45f);
        boolean running = transcript.isRunning();
        stopButton.setVisibility(running ? View.VISIBLE : View.GONE);
        stopButton.setEnabled(running && connected && !stopping);
        stopButton.setAlpha(connected && !stopping ? 1f : 0.5f);
        if (running) {
            runState.setText(stopping ? "正在停止…" : "运行中");
            runState.setTextColor(ContextCompat.getColor(this, R.color.success));
            runState.setBackgroundResource(R.drawable.bg_pill_running);
        } else {
            runState.setText("就绪");
            runState.setTextColor(ContextCompat.getColor(this, R.color.text_secondary));
            runState.setBackgroundResource(R.drawable.bg_pill_idle);
        }
        String status;
        if (!connected) status = "未连接，正在重连…";
        else if (loading) status = "正在同步会话…";
        else if (!remoteReady) status = "电脑端 Witness 正在重连…";
        else if (running) status = "Witness 正在执行";
        else status = "已连接 · " + (client.getServerName().isEmpty() ? "电脑" : client.getServerName());
        subtitle.setText(status);
        if (!connected) {
            showBanner("连接中断，正在重连…", false);
        } else if (!remoteReady) {
            showBanner("电脑上的 Witness 正在启动或重连…", false);
        } else {
            banner.setVisibility(View.GONE);
        }
        emptyView.setVisibility(loaded && transcript.size() == 0 ? View.VISIBLE : View.GONE);
        updateModelUi();
    }

    private void showBanner(String text, boolean error) {
        banner.setText(text);
        banner.setBackgroundResource(error ? R.drawable.bg_error_notice : R.drawable.bg_banner_warning);
        banner.setTextColor(ContextCompat.getColor(this, error ? R.color.danger : R.color.warning));
        banner.setVisibility(View.VISIBLE);
    }

    private boolean isNearBottom() {
        if (adapter == null || adapter.getItemCount() == 0) return true;
        return layoutManager.findLastVisibleItemPosition() >= adapter.getItemCount() - 2;
    }

    private void scrollToBottom(boolean smooth) {
        nearBottom = true;
        handler.post(() -> {
            int count = adapter.getItemCount();
            if (count == 0) return;
            if (smooth) list.smoothScrollToPosition(count - 1);
            else list.scrollToPosition(count - 1);
        });
    }

    private void goSessions() {
        Intent intent = new Intent(this, SessionsActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        startActivity(intent);
        finish();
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

    private static final class PendingAttachment {
        final String id;
        final String name;
        final String kind;
        final String mime;
        final long size;

        PendingAttachment(String id, String name, String kind, String mime, long size) {
            this.id = id;
            this.name = name;
            this.kind = kind;
            this.mime = mime;
            this.size = size;
        }

        static PendingAttachment from(
                JSONObject upload, String fallbackName, String fallbackKind, String fallbackMime) {
            return new PendingAttachment(
                    upload.optString("id", ""),
                    upload.optString("name", fallbackName),
                    upload.optString("kind", fallbackKind),
                    upload.optString("mime", fallbackMime),
                    upload.optLong("size", 0));
        }
    }
}
