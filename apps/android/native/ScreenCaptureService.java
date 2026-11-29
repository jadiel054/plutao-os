package app.plutao.os;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.PixelFormat;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.view.WindowManager;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;

public class ScreenCaptureService extends Service {
    public static final String ACTION_START = "app.plutao.os.action.START_SCREEN_CAPTURE";
    public static final String EXTRA_RESULT_CODE = "resultCode";
    public static final String EXTRA_RESULT_DATA = "resultData";
    private static final String CHANNEL_ID = "nix_live_screen_share";
    private static final int NOTIFICATION_ID = 7182;
    private static final int MAX_CAPTURE_WIDTH = 480;
    private static final int MAX_CAPTURE_HEIGHT = 960;
    private static final int MAX_IMAGES = 2;
    private static final long FRAME_INTERVAL_MS = 2500L;

    private MediaProjection projection;
    private VirtualDisplay virtualDisplay;
    private ImageReader imageReader;
    private HandlerThread captureThread;
    private Handler captureHandler;
    private long lastFrameAt;
    private final MediaProjection.Callback projectionCallback = new MediaProjection.Callback() {
        @Override public void onStop() {
            broadcastEnded();
            stopCaptureResources();
            stopSelf();
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || !ACTION_START.equals(intent.getAction())) {
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        int resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, 0);
        Intent resultData = intent.getParcelableExtra(EXTRA_RESULT_DATA);
        if (resultData == null) {
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        if (projection != null) return START_NOT_STICKY;
        try {
            Notification notification = buildNotification();
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NOTIFICATION_ID, notification, android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
            beginProjection(resultCode, resultData);
        } catch (Exception error) {
            android.util.Log.e("PlutaoScreenShare", "MediaProjection could not start", error);
            broadcastEnded();
            stopCaptureResources();
            stopSelf(startId);
        }
        return START_NOT_STICKY;
    }

    private void beginProjection(int resultCode, Intent resultData) {
        MediaProjectionManager manager = (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        if (manager == null) throw new IllegalStateException("MediaProjection service unavailable");
        projection = manager.getMediaProjection(resultCode, resultData);
        if (projection == null) throw new IllegalStateException("MediaProjection permission was not granted");
        projection.registerCallback(projectionCallback, new Handler(getMainLooper()));

        DisplayMetrics metrics = new DisplayMetrics();
        WindowManager windowManager = (WindowManager) getSystemService(Context.WINDOW_SERVICE);
        if (windowManager == null) throw new IllegalStateException("Window metrics unavailable");
        windowManager.getDefaultDisplay().getRealMetrics(metrics);
        int sourceWidth = Math.max(1, metrics.widthPixels);
        int sourceHeight = Math.max(1, metrics.heightPixels);
        float scale = Math.min(1f, Math.min(
            MAX_CAPTURE_WIDTH / (float) sourceWidth,
            MAX_CAPTURE_HEIGHT / (float) sourceHeight
        ));
        int width = Math.max(1, Math.round(sourceWidth * scale));
        int height = Math.max(1, Math.round(sourceHeight * scale));
        int density = Math.max(1, metrics.densityDpi);

        captureThread = new HandlerThread("PlutaoScreenCapture");
        captureThread.start();
        captureHandler = new Handler(captureThread.getLooper());
        imageReader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, MAX_IMAGES);
        imageReader.setOnImageAvailableListener(this::onImageAvailable, captureHandler);
        virtualDisplay = projection.createVirtualDisplay(
            "Plutao Nix Live",
            width,
            height,
            density,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            imageReader.getSurface(),
            null,
            captureHandler
        );
        if (virtualDisplay == null) throw new IllegalStateException("Virtual display creation failed");
    }

    private void onImageAvailable(ImageReader reader) {
        Image image = null;
        Bitmap bitmap = null;
        try {
            image = reader.acquireLatestImage();
            if (image == null) return;
            long now = System.currentTimeMillis();
            if (now - lastFrameAt < FRAME_INTERVAL_MS) return;
            lastFrameAt = now;
            bitmap = bitmapFromImage(image);
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 40, bytes)) return;
            String dataUrl = "data:image/jpeg;base64," + Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP);
            Intent broadcast = new Intent(getPackageName() + ".PLUTAO_SCREEN_FRAME");
            broadcast.setPackage(getPackageName());
            broadcast.putExtra("dataUrl", dataUrl);
            sendBroadcast(broadcast);
        } catch (Exception error) {
            android.util.Log.w("PlutaoScreenShare", "Frame skipped", error);
        } finally {
            if (bitmap != null && !bitmap.isRecycled()) bitmap.recycle();
            if (image != null) image.close();
        }
    }

    /** The virtual display is already capped, so this copy is bounded to at most 480×960. */
    private Bitmap bitmapFromImage(Image image) {
        Image.Plane plane = image.getPlanes()[0];
        int width = image.getWidth();
        int height = image.getHeight();
        int pixelStride = plane.getPixelStride();
        int rowStride = plane.getRowStride();
        int rowBytes = width * pixelStride;
        if (pixelStride != 4 || rowStride < rowBytes) {
            throw new IllegalStateException("Unexpected MediaProjection image stride");
        }
        byte[] packedPixels = new byte[rowBytes * height];
        ByteBuffer source = plane.getBuffer();
        for (int row = 0; row < height; row++) {
            source.position(row * rowStride);
            source.get(packedPixels, row * rowBytes, rowBytes);
        }
        Bitmap bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
        try {
            bitmap.copyPixelsFromBuffer(ByteBuffer.wrap(packedPixels));
            return bitmap;
        } catch (RuntimeException error) {
            bitmap.recycle();
            throw error;
        }
    }

    private Notification buildNotification() {
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
            ? new Notification.Builder(this, CHANNEL_ID)
            : new Notification.Builder(this);
        return builder
            .setSmallIcon(getApplicationInfo().icon)
            .setContentTitle("Tela compartilhada com a Nix")
            .setContentText("O Plutão está enviando quadros da tela até você encerrar a sessão.")
            .setCategory(Notification.CATEGORY_SERVICE)
            .setOngoing(true)
            .build();
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) manager.createNotificationChannel(new NotificationChannel(
                CHANNEL_ID, "Compartilhamento de tela Nix Live", NotificationManager.IMPORTANCE_LOW
            ));
        }
    }

    private void broadcastEnded() {
        Intent broadcast = new Intent(getPackageName() + ".PLUTAO_SCREEN_FRAME");
        broadcast.setPackage(getPackageName());
        sendBroadcast(broadcast);
    }

    private void stopCaptureResources() {
        ImageReader reader = imageReader;
        imageReader = null;
        if (reader != null) {
            try { reader.setOnImageAvailableListener(null, null); } catch (Exception ignored) {}
            try { reader.close(); } catch (Exception ignored) {}
        }
        VirtualDisplay display = virtualDisplay;
        virtualDisplay = null;
        if (display != null) {
            try { display.release(); } catch (Exception ignored) {}
        }
        MediaProjection activeProjection = projection;
        projection = null;
        if (activeProjection != null) {
            try { activeProjection.unregisterCallback(projectionCallback); } catch (Exception ignored) {}
            try { activeProjection.stop(); } catch (Exception ignored) {}
        }
        HandlerThread thread = captureThread;
        captureThread = null;
        captureHandler = null;
        if (thread != null) {
            try { thread.quitSafely(); } catch (Exception ignored) {}
        }
        try {
            if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE); else stopForeground(true);
        } catch (Exception ignored) {}
    }

    @Override
    public void onDestroy() {
        stopCaptureResources();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
