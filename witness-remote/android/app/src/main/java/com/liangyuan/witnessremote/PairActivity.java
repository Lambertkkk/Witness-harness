package com.liangyuan.witnessremote;

import android.content.Intent;
import android.os.Bundle;
import android.os.Build;
import android.view.View;
import android.view.inputmethod.InputMethodManager;
import android.widget.EditText;
import android.widget.TextView;
import android.widget.Toast;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AppCompatActivity;

public final class PairActivity extends AppCompatActivity {
    static final String EXTRA_FORCE_PAIR = "force_pair";
    static final String EXTRA_NOTICE = "pair_notice";

    private EditText urlInput;
    private EditText codeInput;
    private TextView errorView;
    private View connectButton;
    private View scanButton;
    private RemoteClient client;
    private ActivityResultLauncher<Intent> scanner;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_pair);
        Ui.edgeToEdge(this, findViewById(R.id.root));
        client = RemoteClient.init(this);
        urlInput = findViewById(R.id.etUrl);
        codeInput = findViewById(R.id.etCode);
        errorView = findViewById(R.id.tvError);
        connectButton = findViewById(R.id.btnConnect);
        scanButton = findViewById(R.id.btnScan);

        boolean forcePair = getIntent().getBooleanExtra(EXTRA_FORCE_PAIR, false);
        if (forcePair) {
            client.clearCredentials();
            String notice = getIntent().getStringExtra(EXTRA_NOTICE);
            if (notice != null && !notice.isEmpty()) showError(notice);
        } else if (client.hasCredentials()) {
            openSessions();
            return;
        }

        scanner = registerForActivityResult(
                new ActivityResultContracts.StartActivityForResult(),
                result -> {
                    if (result.getResultCode() == RESULT_OK && result.getData() != null) {
                        fillFromPayload(result.getData().getStringExtra(QrScanActivity.EXTRA_RESULT));
                    }
                });

        scanButton.setOnClickListener(view -> scanner.launch(new Intent(this, QrScanActivity.class)));
        connectButton.setOnClickListener(view -> connect());
        handlePairIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handlePairIntent(intent);
    }

    private void handlePairIntent(Intent intent) {
        if (intent == null) return;
        if (intent.getData() != null) {
            fillFromPayload(intent.getData().toString());
        }
        String link = intent.getStringExtra(Intent.EXTRA_TEXT);
        if (link != null && Ui.parsePairPayload(link) != null) fillFromPayload(link);
    }

    private void fillFromPayload(String raw) {
        Ui.PairData data = Ui.parsePairPayload(raw);
        if (data == null) {
            showError("这个二维码不是 Witness Remote 配对码。");
            return;
        }
        String normalized = Ui.normalizeBaseUrl(data.url);
        if (normalized.isEmpty()) {
            showError("二维码里的服务器地址无效。");
            return;
        }
        urlInput.setText(normalized);
        codeInput.setText(data.code);
        errorView.setVisibility(View.GONE);
    }

    private void connect() {
        String code = codeInput.getText().toString().trim();
        Ui.PairData pasted = Ui.parsePairPayload(code);
        if (pasted != null) {
            fillFromPayload(code);
            code = pasted.code;
        }
        String baseUrl = Ui.normalizeBaseUrl(urlInput.getText().toString());
        if (baseUrl.isEmpty()) {
            showError("请填写电脑上显示的 HTTPS 公网地址。");
            return;
        }
        if (code.isEmpty()) {
            showError("请扫描二维码，或填写配对码。");
            return;
        }
        hideKeyboard();
        errorView.setVisibility(View.GONE);
        setBusy(true);
        String deviceName = (Build.MANUFACTURER + " " + Build.MODEL).trim();
        client.pair(baseUrl, code, deviceName, (ok, body, error, status) -> {
            if (isFinishing() || isDestroyed()) return;
            setBusy(false);
            if (ok) {
                Toast.makeText(this, "配对成功", Toast.LENGTH_SHORT).show();
                openSessions();
            } else {
                showError(error == null ? "配对失败" : error);
            }
        });
    }

    private void setBusy(boolean busy) {
        connectButton.setEnabled(!busy);
        scanButton.setEnabled(!busy);
        ((TextView) connectButton).setText(busy ? "正在连接…" : "连接");
        connectButton.setAlpha(busy ? 0.6f : 1f);
        if (!busy && client.hasCredentials()) RemoteConnectionService.start(this);
    }

    private void showError(String message) {
        errorView.setText(message);
        errorView.setVisibility(View.VISIBLE);
    }

    private void hideKeyboard() {
        View focus = getCurrentFocus();
        if (focus == null) return;
        InputMethodManager manager = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
        if (manager != null) manager.hideSoftInputFromWindow(focus.getWindowToken(), 0);
    }

    private void openSessions() {
        Intent intent = new Intent(this, SessionsActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
        startActivity(intent);
        finish();
    }
}
