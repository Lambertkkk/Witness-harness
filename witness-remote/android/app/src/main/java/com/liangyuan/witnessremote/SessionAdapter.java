package com.liangyuan.witnessremote;

import android.content.Context;
import android.graphics.Color;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;
import androidx.recyclerview.widget.RecyclerView;

import java.util.ArrayList;
import java.util.List;

final class SessionAdapter extends RecyclerView.Adapter<SessionAdapter.Holder> {
    interface OnSessionClick {
        void onClick(SessionInfo session);
    }

    interface OnSessionLongClick {
        void onLongClick(SessionInfo session);
    }

    private final List<SessionInfo> sessions = new ArrayList<>();
    private final OnSessionClick listener;
    private final OnSessionLongClick longListener;

    SessionAdapter(OnSessionClick listener, OnSessionLongClick longListener) {
        this.listener = listener;
        this.longListener = longListener;
    }

    void setSessions(List<SessionInfo> next) {
        sessions.clear();
        sessions.addAll(next);
        notifyDataSetChanged();
    }

    @NonNull
    @Override
    public Holder onCreateViewHolder(@NonNull ViewGroup parent, int viewType) {
        View view = LayoutInflater.from(parent.getContext()).inflate(R.layout.item_session, parent, false);
        return new Holder(view);
    }

    @Override
    public void onBindViewHolder(@NonNull Holder holder, int position) {
        holder.bind(sessions.get(position), listener, longListener);
    }

    @Override
    public int getItemCount() {
        return sessions.size();
    }

    static final class Holder extends RecyclerView.ViewHolder {
        private final TextView title;
        private final TextView meta;
        private final TextView state;
        private final TextView time;

        Holder(@NonNull View itemView) {
            super(itemView);
            title = itemView.findViewById(R.id.tvTitle);
            meta = itemView.findViewById(R.id.tvMeta);
            state = itemView.findViewById(R.id.tvState);
            time = itemView.findViewById(R.id.tvTime);
        }

        void bind(
                SessionInfo session,
                OnSessionClick listener,
                OnSessionLongClick longListener) {
            Context context = itemView.getContext();
            title.setText(session.title);
            title.setTextColor(ContextCompat.getColor(context,
                    session.archived ? R.color.text_muted : R.color.text_primary));
            String folder = Ui.folderName(session.cwd);
            String metaText = folder.isEmpty() ? "默认工作区" : folder;
            if (session.turnCount > 0) metaText += " · " + session.turnCount + " 轮";
            meta.setText(metaText);
            time.setText(Ui.relativeTime(session.updatedAt));
            if (session.archived) {
                state.setText("已归档");
                state.setTextColor(ContextCompat.getColor(context, R.color.text_muted));
                state.setBackgroundResource(R.drawable.bg_pill_idle);
            } else if (session.running) {
                state.setText("运行中");
                state.setTextColor(ContextCompat.getColor(context, R.color.success));
                state.setBackgroundResource(R.drawable.bg_pill_running);
            } else {
                state.setText("就绪");
                state.setTextColor(ContextCompat.getColor(context, R.color.text_secondary));
                state.setBackgroundResource(R.drawable.bg_pill_idle);
            }
            itemView.setOnClickListener(view -> listener.onClick(session));
            itemView.setOnLongClickListener(view -> {
                longListener.onLongClick(session);
                return true;
            });
        }
    }
}
