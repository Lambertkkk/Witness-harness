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
    private static final Pattern INLINE_CODE = Pattern.compile("`([^`\\n]+)`");
    private static final Pattern HEADING = Pattern.compile("^\\s{0,3}(#{1,6})\\s+(.*)$");
    private static final Pattern HR = Pattern.compile("^\\s*(-{3,}|\\*{3,}|_{3,})\\s*$");
    private static final Pattern QUOTE = Pattern.compile("^\\s*>\\s?(.*)$");
    private static final Pattern UL_ITEM = Pattern.compile("^\\s*[-*+]\\s+(.*)$");
    private static final Pattern TASK_ITEM = Pattern.compile("^\\s*[-*+]\\s+\\[( |x|X)\\]\\s+(.*)$");
    private static final Pattern OL_ITEM = Pattern.compile("^\\s*\\d+[.)]\\s+(.*)$");
    private static final Pattern TABLE_SEPARATOR = Pattern.compile("^\\s*\\|?[\\s:|-]+\\|?\\s*$");
    private static final Pattern MD_LINK = Pattern.compile("\\[([^\\]]+)\\]\\((https?://[^)\\s]+)\\)");
    private static final Pattern AUTO_LINK = Pattern.compile("&lt;(https?://[^\\s]+?)&gt;");
    private static final Pattern STRIKE = Pattern.compile("~~([^~]+)~~");
    private static final Pattern BOLD = Pattern.compile("\\*\\*([^*]+)\\*\\*");
    private static final Pattern BOLD_UNDERSCORE = Pattern.compile("(?<![\\w])__([^_]+)__(?![\\w])");
    private static final Pattern ITALIC = Pattern.compile("\\*([^*]+)\\*");
    private static final Pattern ITALIC_UNDERSCORE = Pattern.compile("(?<![\\w])_([^_]+)_(?![\\w])");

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
            case Transcript.KIND_REASONING:
                return new ReasoningHolder(inflater.inflate(R.layout.item_reasoning, parent, false));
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
        } else if (holder instanceof ReasoningHolder && item instanceof Transcript.ReasoningItem) {
            ((ReasoningHolder) holder).bind((Transcript.ReasoningItem) item);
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
                text.setMovementMethod(null);
                text.setText(bubble.text);
            } else {
                text.setMovementMethod(LinkMovementMethod.getInstance());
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
                    tool.userToggled = true;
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
            args.setVisibility(tool.expanded && !pretty.isEmpty() ? View.VISIBLE : View.GONE);
            args.setMaxLines(30);
            args.setEllipsize(TextUtils.TruncateAt.END);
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

    private final class ReasoningHolder extends RecyclerView.ViewHolder {
        private final TextView bullet;
        private final TextView title;
        private final TextView state;
        private final TextView body;

        ReasoningHolder(@NonNull View itemView) {
            super(itemView);
            bullet = itemView.findViewById(R.id.tvReasoningBullet);
            title = itemView.findViewById(R.id.tvReasoningTitle);
            state = itemView.findViewById(R.id.tvReasoningState);
            body = itemView.findViewById(R.id.tvReasoningBody);
            itemView.setOnClickListener(view -> {
                Object tag = view.getTag();
                if (tag instanceof Transcript.ReasoningItem) {
                    Transcript.ReasoningItem reasoning = (Transcript.ReasoningItem) tag;
                    reasoning.expanded = !reasoning.expanded;
                    reasoning.userToggled = true;
                    int position = getBindingAdapterPosition();
                    if (position != RecyclerView.NO_POSITION) {
                        notifyItemChanged(position);
                    }
                }
            });
        }

        void bind(Transcript.ReasoningItem reasoning) {
            itemView.setTag(reasoning);
            title.setText("思考过程");
            bullet.setText(reasoning.expanded ? "▾" : "▸");
            if (!reasoning.finished) {
                state.setText("思考中…");
                state.setTextColor(ContextCompat.getColor(itemView.getContext(), R.color.accent));
            } else {
                state.setText(reasoning.text.length() + " 字");
                state.setTextColor(ContextCompat.getColor(itemView.getContext(), R.color.text_muted));
            }
            body.setVisibility(reasoning.expanded ? View.VISIBLE : View.GONE);
            if (reasoning.expanded) {
                body.setText(renderMarkdown(reasoning.text));
            }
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

        // Pull fenced code blocks and inline code into placeholders
        // first, so no other rule rewrites inside code (e.g. ** in a
        // snippet must stay literal).
        List<String> codeSpans = new ArrayList<>();
        Matcher blockMatcher = CODE_BLOCK.matcher(escaped);
        StringBuffer stage = new StringBuffer();
        while (blockMatcher.find()) {
            codeSpans.add(blockMatcher.group(1));
            blockMatcher.appendReplacement(stage, "\u0001B" + (codeSpans.size() - 1) + "\u0001");
        }
        blockMatcher.appendTail(stage);
        Matcher inlineMatcher = INLINE_CODE.matcher(stage.toString());
        StringBuffer staged = new StringBuffer();
        while (inlineMatcher.find()) {
            codeSpans.add(inlineMatcher.group(1));
            inlineMatcher.appendReplacement(staged, "\u0001B" + (codeSpans.size() - 1) + "\u0001");
        }
        inlineMatcher.appendTail(staged);

        StringBuilder html = new StringBuilder();
        String listTag = null;
        boolean inQuote = false;
        boolean inTable = false;
        for (String rawLine : staged.toString().split("\n", -1)) {
            String line = rawLine;
            int end = line.length();
            while (end > 0 && Character.isWhitespace(line.charAt(end - 1))) end--;
            line = line.substring(0, end);
            String trimmed = line.trim();
            Matcher m;

            if (trimmed.isEmpty()) {
                if (listTag != null) { html.append("</").append(listTag).append('>'); listTag = null; }
                if (inQuote) { html.append("</blockquote>"); inQuote = false; }
                inTable = false;
                html.append("<br>");
                continue;
            }

            boolean tableRow = trimmed.contains("|")
                    && (trimmed.startsWith("|") || inTable || TABLE_SEPARATOR.matcher(line).matches());
            if (tableRow) {
                if (listTag != null) { html.append("</").append(listTag).append('>'); listTag = null; }
                if (inQuote) { html.append("</blockquote>"); inQuote = false; }
                if (TABLE_SEPARATOR.matcher(line).matches()) {
                    inTable = true;
                    continue;
                }
                boolean header = !inTable;
                inTable = true;
                String body = trimmed;
                if (body.startsWith("|")) body = body.substring(1);
                if (body.endsWith("|")) body = body.substring(0, body.length() - 1);
                StringBuilder row = new StringBuilder();
                String[] cells = body.split("\\|", -1);
                for (int i = 0; i < cells.length; i++) {
                    if (i > 0) row.append(" · ");
                    row.append(inlineMarkdown(cells[i].trim()));
                }
                if (header) html.append("<b>").append(row).append("</b><br>");
                else html.append(row).append("<br>");
                continue;
            }
            inTable = false;

            if ((m = HEADING.matcher(line)).find()) {
                if (listTag != null) { html.append("</").append(listTag).append('>'); listTag = null; }
                if (inQuote) { html.append("</blockquote>"); inQuote = false; }
                int level = Math.min(m.group(1).length(), 6);
                html.append("<h").append(level).append('>')
                        .append(inlineMarkdown(m.group(2).trim()))
                        .append("</h").append(level).append('>');
                continue;
            }
            if (HR.matcher(line).matches()) {
                if (listTag != null) { html.append("</").append(listTag).append('>'); listTag = null; }
                if (inQuote) { html.append("</blockquote>"); inQuote = false; }
                html.append("<hr>");
                continue;
            }
            if ((m = QUOTE.matcher(line)).find()) {
                if (listTag != null) { html.append("</").append(listTag).append('>'); listTag = null; }
                if (!inQuote) { html.append("<blockquote>"); inQuote = true; }
                html.append(inlineMarkdown(m.group(1))).append("<br>");
                continue;
            }
            if (inQuote) { html.append("</blockquote>"); inQuote = false; }

            String wantList = null;
            String item = null;
            Matcher task = TASK_ITEM.matcher(line);
            Matcher ul = UL_ITEM.matcher(line);
            Matcher ol = OL_ITEM.matcher(line);
            if (task.find()) {
                wantList = "ul";
                item = ("x".equalsIgnoreCase(task.group(1)) ? "☑ " : "☐ ") + task.group(2);
            } else if (ul.find()) {
                wantList = "ul";
                item = ul.group(1);
            } else if (ol.find()) {
                wantList = "ol";
                item = ol.group(1);
            }
            if (wantList != null) {
                if (listTag == null) {
                    html.append('<').append(wantList).append('>');
                    listTag = wantList;
                } else if (!listTag.equals(wantList)) {
                    html.append("</").append(listTag).append('>')
                            .append('<').append(wantList).append('>');
                    listTag = wantList;
                }
                html.append("<li>").append(inlineMarkdown(item)).append("</li>");
                continue;
            }
            if (listTag != null) { html.append("</").append(listTag).append('>'); listTag = null; }
            html.append(inlineMarkdown(line)).append("<br>");
        }
        if (listTag != null) html.append("</").append(listTag).append('>');
        if (inQuote) html.append("</blockquote>");
        String text = html.toString();
        for (int i = 0; i < codeSpans.size(); i++) {
            String code = codeSpans.get(i).replace("\n", "<br>");
            text = text.replace("\u0001B" + i + "\u0001", "<tt>" + code + "</tt>");
        }
        while (text.startsWith("<br>")) text = text.substring(4);
        while (text.endsWith("<br>")) text = text.substring(0, text.length() - 4);
        Spanned spanned = Html.fromHtml(text, Html.FROM_HTML_MODE_LEGACY);
        return spanned;
    }

    private static String inlineMarkdown(String s) {
        String out = MD_LINK.matcher(s).replaceAll("<a href=\"$2\">$1</a>");
        out = AUTO_LINK.matcher(out).replaceAll("<a href=\"$1\">$1</a>");
        out = STRIKE.matcher(out).replaceAll("<strike>$1</strike>");
        out = BOLD.matcher(out).replaceAll("<b>$1</b>");
        out = BOLD_UNDERSCORE.matcher(out).replaceAll("<b>$1</b>");
        out = ITALIC.matcher(out).replaceAll("<i>$1</i>");
        out = ITALIC_UNDERSCORE.matcher(out).replaceAll("<i>$1</i>");
        return out;
    }
}
