package com.liangyuan.witnessremote;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

final class Transcript {
    static final int KIND_USER = 0;
    static final int KIND_ASSISTANT = 1;
    static final int KIND_TOOL = 2;
    static final int KIND_APPROVAL = 3;
    static final int KIND_NOTICE = 4;
    static final int KIND_REASONING = 5;

    private static final Pattern DANGER = Pattern.compile(
            "rm |rmdir|del |git reset|git clean|drop |truncate",
            Pattern.CASE_INSENSITIVE);

    abstract static class Item {
        abstract int kind();
    }

    static final class Bubble extends Item {
        final boolean user;
        String text;

        Bubble(boolean user, String text) {
            this.user = user;
            this.text = text == null ? "" : text;
        }

        @Override
        int kind() {
            return user ? KIND_USER : KIND_ASSISTANT;
        }
    }

    static final class ReasoningItem extends Item {
        String text = "";
        boolean finished;
        boolean expanded;
        boolean userToggled;

        @Override
        int kind() {
            return KIND_REASONING;
        }
    }

    static final class ToolItem extends Item {
        final String callId;
        final String name;
        String args;
        String summary = "";
        boolean finished;
        boolean ok;
        long durationMs;
        boolean expanded = true;
        boolean userToggled;

        ToolItem(String callId, String name, String args) {
            this.callId = callId == null ? "" : callId;
            this.name = name == null || name.isEmpty() ? "tool" : name;
            this.args = args == null ? "" : args;
        }

        @Override
        int kind() {
            return KIND_TOOL;
        }
    }

    static final class ApprovalItem extends Item {
        final String approvalId;
        final String callId;
        final String toolName;
        final String reason;
        final boolean danger;
        String state = "waiting";
        String lastError = "";

        ApprovalItem(String approvalId, String callId, String toolName, String reason) {
            this.approvalId = approvalId;
            this.callId = callId == null ? "" : callId;
            this.toolName = toolName == null || toolName.isEmpty() ? "tool" : toolName;
            this.reason = reason == null ? "" : reason;
            this.danger = DANGER.matcher(this.reason).find();
        }

        @Override
        int kind() {
            return KIND_APPROVAL;
        }
    }

    static final class NoticeItem extends Item {
        final String text;
        final boolean error;

        NoticeItem(String text, boolean error) {
            this.text = text == null ? "" : text;
            this.error = error;
        }

        @Override
        int kind() {
            return KIND_NOTICE;
        }
    }

    private final List<Item> items = new ArrayList<>();
    private final Map<String, ToolItem> tools = new HashMap<>();
    private final Map<String, ApprovalItem> approvals = new LinkedHashMap<>();
    private Bubble activeAssistant;
    private ReasoningItem activeReasoning;
    private boolean running;

    List<Item> items() {
        return items;
    }

    int size() {
        return items.size();
    }

    boolean isRunning() {
        return running;
    }

    void setRunning(boolean value) {
        running = value;
        if (!value) {
            activeAssistant = null;
            finishReasoning();
        }
    }

    void clear() {
        items.clear();
        tools.clear();
        approvals.clear();
        activeAssistant = null;
        activeReasoning = null;
        running = false;
    }

    boolean addLocalUserMessage(String text) {
        if (text == null || text.trim().isEmpty()) return false;
        activeAssistant = null;
        finishReasoning();
        items.add(new Bubble(true, text));
        return true;
    }

    boolean addError(String message) {
        activeAssistant = null;
        finishReasoning();
        items.add(new NoticeItem(message == null || message.isEmpty() ? "发生未知错误" : message, true));
        running = false;
        return true;
    }

    boolean addNotice(String message) {
        if (message == null || message.trim().isEmpty()) return false;
        items.add(new NoticeItem(message, false));
        return true;
    }

    private void finishReasoning() {
        if (activeReasoning == null) return;
        activeReasoning.finished = true;
        if (!activeReasoning.userToggled) activeReasoning.expanded = false;
        activeReasoning = null;
    }

    boolean processUpdate(JSONObject update) {
        if (update == null) return false;
        String type = update.optString("type", "");
        switch (type) {
            case "agent_start":
                running = true;
                activeAssistant = null;
                finishReasoning();
                return true;
            case "turn_start":
                running = true;
                activeAssistant = null;
                finishReasoning();
                return true;
            case "user_message": {
                String text = update.optString("text", "");
                JSONArray images = update.optJSONArray("images");
                if (images != null && images.length() > 0) {
                    text = text + (text.isEmpty() ? "" : "\n") + "[图片 × " + images.length() + "]";
                }
                if (text.trim().isEmpty()) return false;
                activeAssistant = null;
                finishReasoning();
                items.add(new Bubble(true, text));
                return true;
            }
            case "text_delta": {
                String delta = update.optString("delta", "");
                if (delta.isEmpty()) return false;
                finishReasoning();
                if (activeAssistant == null) {
                    activeAssistant = new Bubble(false, "");
                    items.add(activeAssistant);
                }
                activeAssistant.text += delta;
                return true;
            }
            case "text_final": {
                String text = update.optString("text", "");
                if (text.isEmpty()) return false;
                finishReasoning();
                if (activeAssistant == null) {
                    activeAssistant = new Bubble(false, text);
                    items.add(activeAssistant);
                } else {
                    activeAssistant.text = text;
                }
                activeAssistant = null;
                return true;
            }
            case "reasoning_delta": {
                String delta = update.optString("delta", "");
                if (delta.isEmpty()) return false;
                if (activeReasoning == null) {
                    activeReasoning = new ReasoningItem();
                    items.add(activeReasoning);
                }
                activeReasoning.text += delta;
                return true;
            }
            case "reasoning_final": {
                String text = update.optString("text", "");
                if (activeReasoning == null) {
                    if (text.trim().isEmpty()) return false;
                    activeReasoning = new ReasoningItem();
                    items.add(activeReasoning);
                }
                if (!text.isEmpty()) activeReasoning.text = text;
                finishReasoning();
                return true;
            }
            case "tool_start": {
                activeAssistant = null;
                finishReasoning();
                String callId = update.optString("callId", "");
                ToolItem tool = new ToolItem(callId, update.optString("name", "tool"),
                        update.optString("args", ""));
                tools.put(callId, tool);
                items.add(tool);
                running = true;
                return true;
            }
            case "tool_end": {
                String callId = update.optString("callId", "");
                ToolItem tool = tools.get(callId);
                if (tool == null) {
                    tool = new ToolItem(callId, update.optString("name", "tool"), "");
                    tools.put(callId, tool);
                    items.add(tool);
                }
                tool.finished = true;
                tool.ok = update.optBoolean("ok", false);
                if (!tool.userToggled) tool.expanded = false;
                String summary = update.optString("summary", "");
                if (!summary.isEmpty()) tool.summary = summary;
                tool.durationMs = update.optLong("durationMs", 0);
                return true;
            }
            case "approval_timeout": {
                String approvalId = update.optString("approvalId", "");
                ApprovalItem approval = approvals.get(approvalId);
                if (approval == null) return false;
                if ("waiting".equals(approval.state) || "sending".equals(approval.state)) {
                    approval.state = "expired";
                    return true;
                }
                return false;
            }
            case "failure":
            case "error": {
                String message = update.optString("message", update.optString("text", "未知错误"));
                return addError(message);
            }
            case "notice": {
                String message = update.optString("message", "");
                return addNotice(message);
            }
            case "retry": {
                int attempt = update.optInt("attempt", 0);
                int max = update.optInt("maxRetries", 0);
                if (attempt > 0 && max > 0) {
                    double delay = update.optDouble("delayMs", 0) / 1000.0;
                    return addNotice(String.format(java.util.Locale.ROOT,
                            "请求失败，正在重试 %d/%d（%.1fs 后）", attempt, max, delay));
                }
                return false;
            }
            case "truncated":
                return addError("输出被截断，可以让 Witness 分段输出。");
            case "files_created": {
                JSONArray paths = update.optJSONArray("paths");
                if (paths == null || paths.length() == 0) return false;
                StringBuilder builder = new StringBuilder("生成文件：");
                int shown = Math.min(paths.length(), 4);
                for (int i = 0; i < shown; i++) {
                    if (i > 0) builder.append("、");
                    String path = paths.optString(i, "");
                    int slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
                    builder.append(slash >= 0 ? path.substring(slash + 1) : path);
                }
                if (paths.length() > shown) builder.append(" 等 ").append(paths.length()).append(" 个");
                return addNotice(builder.toString());
            }
            case "agent_end": {
                running = false;
                activeAssistant = null;
                finishReasoning();
                String reason = update.optString("reason", "completed");
                if ("aborted".equals(reason) || "cancelled".equals(reason)) {
                    items.add(new NoticeItem("已停止", false));
                }
                return true;
            }
            default:
                return false;
        }
    }

    boolean addApproval(String approvalId, JSONObject params) {
        if (approvalId == null || approvalId.isEmpty() || approvals.containsKey(approvalId)) return false;
        ApprovalItem approval = new ApprovalItem(
                approvalId,
                params == null ? "" : params.optString("callId", ""),
                params == null ? "tool" : params.optString("name", "tool"),
                params == null ? "" : params.optString("reason", ""));
        approvals.put(approvalId, approval);
        items.add(approval);
        return true;
    }

    boolean markApprovalSending(String approvalId) {
        ApprovalItem approval = approvals.get(approvalId);
        if (approval == null || !"waiting".equals(approval.state)) return false;
        approval.state = "sending";
        approval.lastError = "";
        return true;
    }

    boolean markApprovalFailed(String approvalId, String error, boolean expired) {
        ApprovalItem approval = approvals.get(approvalId);
        if (approval == null) return false;
        approval.state = expired ? "expired" : "waiting";
        approval.lastError = error == null ? "" : error;
        return true;
    }

    boolean resolveApproval(String approvalId, String decision) {
        ApprovalItem approval = approvals.get(approvalId);
        if (approval == null) return false;
        if ("allowed".equals(approval.state) || "denied".equals(approval.state)
                || "expired".equals(approval.state) || "cancelled".equals(approval.state)) {
            return false;
        }
        approval.state = stateForDecision(decision);
        approval.lastError = "";
        return true;
    }

    static String stateForDecision(String decision) {
        if ("accept".equals(decision) || "accept_session".equals(decision)) return "allowed";
        if ("cancel".equals(decision)) return "cancelled";
        return "denied";
    }

    static String approvalLabel(String state) {
        switch (state) {
            case "allowed":
                return "已允许一次";
            case "denied":
                return "已拒绝";
            case "expired":
                return "审批已失效";
            case "cancelled":
                return "已取消运行";
            case "sending":
                return "正在确认…";
            default:
                return "等待确认";
        }
    }

    static JSONObject findSessionEventObject(JSONObject event) {
        JSONObject params = event.optJSONObject("params");
        return params == null ? new JSONObject() : params;
    }
}
