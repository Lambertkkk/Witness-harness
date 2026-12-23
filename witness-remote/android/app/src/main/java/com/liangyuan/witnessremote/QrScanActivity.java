package com.liangyuan.witnessremote;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.Image;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.widget.TextView;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.camera.core.CameraSelector;
import androidx.camera.core.ImageAnalysis;
import androidx.camera.core.ImageProxy;
import androidx.camera.core.Preview;
import androidx.camera.lifecycle.ProcessCameraProvider;
import androidx.camera.view.PreviewView;
import androidx.core.content.ContextCompat;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.MultiFormatReader;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.common.HybridBinarizer;

import java.nio.ByteBuffer;
import java.util.Collections;
import java.util.EnumMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class QrScanActivity extends AppCompatActivity {
    static final String EXTRA_RESULT = "qr_result";

    private PreviewView previewView;
    private TextView hint;
    private ExecutorService cameraExecutor;
    private MultiFormatReader reader;
    private ProcessCameraProvider cameraProvider;
    private boolean found = false;
    private final Handler main = new Handler(Looper.getMainLooper());
    private ActivityResultLauncher<String> cameraPermission;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_qr_scan);
        Ui.edgeToEdge(this, findViewById(R.id.root));
        previewView = findViewById(R.id.preview);
        hint = findViewById(R.id.tvScanHint);
        findViewById(R.id.btnScanBack).setOnClickListener(view -> finish());
        cameraExecutor = Executors.newSingleThreadExecutor();
        reader = new MultiFormatReader();
        Map<DecodeHintType, Object> hints = new EnumMap<>(DecodeHintType.class);
        hints.put(DecodeHintType.TRY_HARDER, Boolean.TRUE);
        hints.put(DecodeHintType.POSSIBLE_FORMATS, Collections.singletonList(BarcodeFormat.QR_CODE));
        hints.put(DecodeHintType.CHARACTER_SET, "UTF-8");
        reader.setHints(hints);

        cameraPermission = registerForActivityResult(
                new ActivityResultContracts.RequestPermission(),
                granted -> {
                    if (granted) startCamera();
                    else hint.setText("需要相机权限才能扫码\n也可以返回后手动填写配对信息");
                });
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
                == PackageManager.PERMISSION_GRANTED) {
            startCamera();
        } else {
            cameraPermission.launch(Manifest.permission.CAMERA);
        }
    }

    private void startCamera() {
        ProcessCameraProvider.getInstance(this).addListener(() -> {
            if (isFinishing() || isDestroyed()) return;
            try {
                cameraProvider = ProcessCameraProvider.getInstance(this).get();
                Preview preview = new Preview.Builder().build();
                preview.setSurfaceProvider(previewView.getSurfaceProvider());
                ImageAnalysis analysis = new ImageAnalysis.Builder()
                        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                        .build();
                analysis.setAnalyzer(cameraExecutor, this::analyze);
                cameraProvider.unbindAll();
                cameraProvider.bindToLifecycle(
                        this, CameraSelector.DEFAULT_BACK_CAMERA, preview, analysis);
            } catch (Exception error) {
                hint.setText("无法打开相机\n" + (error.getMessage() == null ? "" : error.getMessage()));
            }
        }, ContextCompat.getMainExecutor(this));
    }

    private void analyze(ImageProxy image) {
        if (found) {
            image.close();
            return;
        }
        try {
            int width = image.getWidth();
            int height = image.getHeight();
            byte[] gray = planeToGray(image.getPlanes()[0], width, height);
            int rotation = image.getImageInfo().getRotationDegrees();
            if (rotation == 90) {
                gray = rotate90(gray, width, height);
                int swap = width;
                width = height;
                height = swap;
            } else if (rotation == 270) {
                gray = rotate270(gray, width, height);
                int swap = width;
                width = height;
                height = swap;
            } else if (rotation == 180) {
                gray = rotate180(gray, width, height);
            }
            PlanarYUVLuminanceSource source =
                    new PlanarYUVLuminanceSource(gray, width, height, 0, 0, width, height, false);
            BinaryBitmap bitmap = new BinaryBitmap(new HybridBinarizer(source));
            String text = reader.decodeWithState(bitmap).getText();
            if (text != null && !text.isEmpty() && Ui.parsePairPayload(text) != null) {
                found = true;
                main.post(() -> {
                    if (isFinishing() || isDestroyed()) return;
                    setResult(RESULT_OK, new Intent().putExtra(EXTRA_RESULT, text));
                    finish();
                });
            }
        } catch (Exception ignored) {
            // No QR in this frame yet.
        } finally {
            image.close();
        }
    }

    private static byte[] planeToGray(ImageProxy.PlaneProxy plane, int width, int height) {
        ByteBuffer buffer = plane.getBuffer();
        buffer.rewind();
        int remaining = buffer.remaining();
        byte[] raw = new byte[remaining];
        buffer.get(raw);
        int rowStride = plane.getRowStride();
        int pixelStride = plane.getPixelStride();
        byte[] gray = new byte[width * height];
        for (int y = 0; y < height; y++) {
            int row = y * rowStride;
            for (int x = 0; x < width; x++) {
                int index = row + x * pixelStride;
                if (index < remaining) gray[y * width + x] = raw[index];
            }
        }
        return gray;
    }

    private static byte[] rotate90(byte[] source, int width, int height) {
        byte[] output = new byte[width * height];
        for (int y = 0; y < height; y++) {
            for (int x = 0; x < width; x++) {
                int nx = height - 1 - y;
                int ny = x;
                output[ny * height + nx] = source[y * width + x];
            }
        }
        return output;
    }

    private static byte[] rotate270(byte[] source, int width, int height) {
        byte[] output = new byte[width * height];
        for (int y = 0; y < height; y++) {
            for (int x = 0; x < width; x++) {
                int nx = y;
                int ny = width - 1 - x;
                output[ny * height + nx] = source[y * width + x];
            }
        }
        return output;
    }

    private static byte[] rotate180(byte[] source, int width, int height) {
        byte[] output = new byte[width * height];
        for (int y = 0; y < height; y++) {
            for (int x = 0; x < width; x++) {
                int nx = width - 1 - x;
                int ny = height - 1 - y;
                output[ny * width + nx] = source[y * width + x];
            }
        }
        return output;
    }

    @Override
    protected void onDestroy() {
        if (cameraProvider != null) cameraProvider.unbindAll();
        if (cameraExecutor != null) cameraExecutor.shutdownNow();
        super.onDestroy();
    }
}
