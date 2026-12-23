package com.liangyuan.witnessremote;

import org.json.JSONObject;

final class ModelChoice {
    final String id;
    final String label;
    final String hint;
    final String provider;
    final String providerLabel;

    ModelChoice(String id, String label, String hint, String provider, String providerLabel) {
        this.id = id == null ? "" : id;
        this.label = label == null || label.isEmpty() ? this.id : label;
        this.hint = hint == null ? "" : hint;
        this.provider = provider == null ? "" : provider;
        this.providerLabel = providerLabel == null || providerLabel.isEmpty() ? this.provider : providerLabel;
    }

    static ModelChoice from(JSONObject json) {
        if (json == null) return null;
        String id = json.optString("id", "");
        if (id.isEmpty()) return null;
        return new ModelChoice(
                id,
                json.optString("label", id),
                json.optString("hint", ""),
                json.optString("provider", ""),
                json.optString("providerLabel", ""));
    }

    boolean matches(JSONObject current) {
        return current != null
                && id.equals(current.optString("modelId", ""))
                && provider.equals(current.optString("provider", ""));
    }

    String dialogLabel() {
        StringBuilder text = new StringBuilder(label);
        if (!providerLabel.isEmpty()) text.append(" · ").append(providerLabel);
        if (!hint.isEmpty()) text.append(" — ").append(hint);
        return text.toString();
    }
}
