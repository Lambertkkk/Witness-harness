package com.liangyuan.witnessremote;

import android.graphics.Typeface;
import android.text.Html;
import android.text.Spanned;
import android.text.TextUtils;
import android.text.method.LinkMovementMethod;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;
import androidx.recyclerview.widget.RecyclerView;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class MessageAdapter extends RecyclerView.Adapter<RecyclerView.ViewHolder> {
    interface ApprovalCallback {
        void onDecision(String approvalId, String decision);
    }

    private static final Pattern CODE_BLOCK = Pattern.compile("(?s)```[^\\n]*\\n(.*?)```");

    private final Transcript transcript;
    private final ApprovalCallback callback;

    MessageAdapter(Transcript transcript, ApprovalCallback callback) {
        this.transcript = transcript;
        this.callback = callback;
    }

    @Override
    public int getItemViewType(int position) {
        return transcript.items().get(position).kind();
    }

    @Override
    public int getItemCount() {
        return transcript.size();
    }

    @NonNull
    @Override
    public RecyclerView.ViewHolder onCreateViewHolder(@NonNull ViewGroup parent, int viewType) {
        LayoutInflater inflater = LayoutInflater.from(parent.getContext());
        switch (viewType) {
            case Transcript.KIND_USER:
                return new BubbleHolder(inflater.inflate(R.layout.item_message_user, parent, false));
            case Transcript.KIND_ASSISTANT:
                return new BubbleHolder(inflater.inflate(R.layout.item_message_assistant, parent, false));
            case Transcript.KIND_TOOL:
                return new ToolHolder(inflater.inflate(R.layout.item_tool, parent, false));
            case Transcript.KIND_APPROVAL:
                return new ApprovalHolder(inflater.inflate(R.layout.item_approval, parent, false));
            default:
                return new NoticeHolder(inflater.inflate(R.layout.item_notice, parent, false));
        }
    }

    @Override
    public void onBindViewHolder(@NonNull RecyclerView.ViewHolder holder, int position) {
        Transcript.Item item = transcript.items().get(position);
        if (holder instanceof BubbleHolder && item instanceof Transcript.Bubble) {
            ((BubbleHolder) holder).bind((Transcript.Bubble) item);
        } else if (holder instanceof ToolHolder && item instanceof Transcript.ToolItem) {
            ((ToolHolder) holder).bind((Transcript.ToolItem) item);
        } else if (holder instanceof ApprovalHolder && item instanceof Transcript.ApprovalItem) {
            ((ApprovalHolder) holder).bind((Transcript.ApprovalItem) item, callback);
        } else if (holder instanceof NoticeHolder && item instanceof Transcript.NoticeItem) {
            ((NoticeHolder) holder).bind((Transcript.NoticeItem) item);
        }
    }

    private static final class BubbleHolder extends RecyclerView.ViewHolder {
        private final TextView text;

        BubbleHolder(@NonNull View itemView) {
            super(itemView);
            text = itemView.findViewById(R.id.tvMessage);
        }

        void bind(Transcript.Bubble bubble) {
            if (bubble.user) {
                text.setText(bubble.text);
            } else {
                text.setText(renderMarkdown(bubble.text));
            }
            text.setTextColor(ContextCompat.getColor(itemView.getContext(),
                    bubble.user ? android.R.color.white : R.color.text_primary));
            text.setTypeface(Typeface.DEFAULT);
        }
    }

    private final class ToolHolder extends RecyclerView.ViewHolder {
        private final TextView bullet;
        private final TextView name;
        private final TextView state;
        private final TextView args;
        private final TextView summary;

        ToolHolder(@NonNull View itemView) {
            super(itemView);
            bullet = itemView.findViewById(R.id.tvToolBullet);
            name = itemView.findViewById(R.id.tvToolName);
            state = itemView.findViewById(R.id.tvToolState);
            args = itemView.findViewById(R.id.tvToolArgs);
            summary = itemView.findViewById(R.id.tvToolSummary);
            itemView.setOnClickListener(view -> {
                Object tag = view.getTag();
                if (tag instanceof Transcript.ToolItem) {
                    Transcript.ToolItem tool = (Transcript.ToolItem) tag;
                    tool.expanded = !tool.expanded;
                    int position = getBindingAdapterPosition();
                    if (position != RecyclerView.NO_POSITION) {
                        notifyItemChanged(position);
                    }
                }
            });
        }

        void bind(Transcript.ToolItem tool) {
            itemView.setTag(tool);
            name.setText(tool.name);
            String pretty = Ui.prettyArgs(tool.args);
            args.setText(pretty);
            args.setVisibility(pretty.isEmpty() ? View.GONE : View.VISIBLE);
            args.setMaxLines(tool.expanded ? 30 : 2);
            args.setEllipsize(tool.expanded ? null : TextUtils.TruncateAt.END);
            bullet.setText(tool.expanded ? "▾" : "▸");
            if (!tool.finished) {
                state.setText("运行中");
                state.setTextColor(ContextCompat.getColor(itemView.getContext(), R.color.accent));
            } else if (tool.ok) {
                String duration = Ui.formatDuration(tool.durationMs);
                state.setText(duration.isEmpty() ? "完成" : "完成 · " + duration);
                state.setTextColor(ContextCompat.getColor(itemView.getContext(), R.color.success));
            } else {
                String duration = Ui.formatDuration(tool.durationMs);
                state.setText(duration.isEmpty() ? "失败" : "失败 · " + duration);
                state.setTextColor(ContextCompat.getColor(itemView.getContext(), R.color.danger));
            }
            boolean showSummary = tool.expanded && !tool.summary.isEmpty();
            summary.setVisibility(showSummary ? View.VISIBLE : View.GONE);
            if (showSummary) summary.setText(Ui.compact(tool.summary, 5000));
        }
    }

    private static final class ApprovalHolder extends RecyclerView.ViewHolder {
        private final TextView tool;
        private final TextView reason;
        private final View actions;
        private final TextView state;
        private final View allow;
        private final View deny;
        private Transcript.ApprovalItem bound;

        ApprovalHolder(@NonNull View itemView) {
            super(itemView);
            tool = itemView.findViewById(R.id.tvApprovalTool);
            reason = itemView.findViewById(R.id.tvApprovalReason);
            actions = itemView.findViewById(R.id.approvalActions);
            state = itemView.findViewById(R.id.tvApprovalState);
            allow = itemView.findViewById(R.id.btnAllow);
            deny = itemView.findViewById(R.id.btnDeny);
        }

        void bind(Transcript.ApprovalItem item, ApprovalCallback callback) {
            bound = item;
            String prefix = item.danger ? "⚠ " : "";
            tool.setText(prefix + item.toolName);
            tool.setTextColor(ContextCompat.getColor(itemView.getContext(),
                    item.danger ? R.color.danger : R.color.text_secondary));
            reason.setText(item.reason);
            boolean waiting = "waiting".equals(item.state);
            actions.setVisibility(waiting ? View.VISIBLE : View.GONE);
            if (waiting) {
                allow.setOnClickListener(view -> callback.onDecision(item.approvalId, "accept"));
                deny.setOnClickListener(view -> callback.onDecision(item.approvalId, "decline"));
                if (!item.lastError.isEmpty()) {
                    state.setText("未送达：" + item.lastError);
                    state.setTextColor(ContextCompat.getColor(itemView.getContext(), R.color.warning));
                    state.setVisibility(View.VISIBLE);
                } else {
                    state.setVisibility(View.GONE);
                }
            } else {
                state.setText(Transcript.approvalLabel(item.state));
                state.setTextColor(ContextCompat.getColor(itemView.getContext(),
                        "expired".equals(item.state) || "denied".equals(item.state)
                                ? R.color.text_secondary : R.color.success));
                state.setVisibility(View.VISIBLE);
            }
        }
    }

    private static final class NoticeHolder extends RecyclerView.ViewHolder {
        private final TextView text;

        NoticeHolder(@NonNull View itemView) {
            super(itemView);
            text = itemView.findViewById(R.id.tvNotice);
        }

        void bind(Transcript.NoticeItem item) {
            text.setText(item.text);
            if (item.error) {
                text.setTextColor(ContextCompat.getColor(itemView.getContext(), R.color.danger));
                text.setBackgroundResource(R.drawable.bg_error_notice);
            } else {
                text.setTextColor(ContextCompat.getColor(itemView.getContext(), R.color.text_secondary));
                text.setBackgroundResource(R.drawable.bg_notice);
            }
        }
    }

    static CharSequence renderMarkdown(String raw) {
        if (raw == null || raw.isEmpty()) return "";
        String escaped = TextUtils.htmlEncode(raw);
        Matcher matcher = CODE_BLOCK.matcher(escaped);
        List<String> blocks = new ArrayList<>();
        StringBuffer replaced = new StringBuffer();
        while (matcher.find()) {
            blocks.add(matcher.group(1));
            matcher.appendReplacement(replaced, "\u0001B" + (blocks.size() - 1) + "\u0001");
        }
        matcher.appendTail(replaced);
        String text = replaced.toString();
        text = Pattern.compile("`([^`\\n]+)`").matcher(text).replaceAll("<tt>$1</tt>");
        text = Pattern.compile("\\*\\*([^*\\n]+)\\*\\*").matcher(text).replaceAll("<b>$1</b>");
        text = text.replace("\n", "<br>");
        for (int i = 0; i < blocks.size(); i++) {
            String code = blocks.get(i).replace("\n", "<br>");
            text = text.replace("\u0001B" + i + "\u0001", "<br><tt>" + code + "</tt><br>");
        }
        Spanned spanned = Html.fromHtml(text, Html.FROM_HTML_MODE_LEGACY);
        return spanned;
    }
}
