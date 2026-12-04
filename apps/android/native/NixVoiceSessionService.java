package app.plutao.os;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;

/**
 * Servico foreground da sessao de voz da Nix.
 *
 * Mantem o processo do Plutao vivo enquanto a escuta continua esta ativa
 * (o WebView sozinho nao garante isso em segundo plano) e cumpre a exigencia
 * do Android de indicacao VISIVEL ao usuario: notificacao persistente no canal
 * de baixa importancia, sem som, removida quando a sessao termina.
 */
public class NixVoiceSessionService extends Service {
    public static final String ACTION_START = "app.plutao.os.action.START_VOICE_SESSION";
    public static final String ACTION_STOP = "app.plutao.os.action.STOP_VOICE_SESSION";
    private static final String CHANNEL_ID = "nix_voice_session";
    private static final int NOTIFICATION_ID = 7183;

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopForegroundAndSelf();
            return START_NOT_STICKY;
        }
        if (intent == null || !ACTION_START.equals(intent.getAction())) {
            stopForegroundAndSelf();
            return START_NOT_STICKY;
        }
        try {
            Notification notification = buildNotification();
            if (Build.VERSION.SDK_INT >= 30) {
                startForeground(
                    NOTIFICATION_ID,
                    notification,
                    android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                );
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } catch (Exception error) {
            android.util.Log.e("PlutaoVoice", "Foreground voice session failed to start", error);
            stopForegroundAndSelf();
            return START_NOT_STICKY;
        }
        return START_NOT_STICKY;
    }

    private Notification buildNotification() {
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
            ? new Notification.Builder(this, CHANNEL_ID)
            : new Notification.Builder(this);
        android.app.PendingIntent contentIntent = contentIntent();
        if (contentIntent != null) builder.setContentIntent(contentIntent);
        return builder
            .setSmallIcon(getApplicationInfo().icon)
            .setContentTitle("Nix esta ouvindo")
            .setContentText("Sessao de voz ativa em segundo plano. Toque para voltar ao Plutao.")
            .setCategory(Notification.CATEGORY_SERVICE)
            .setOngoing(true)
            .build();
    }

    private android.app.PendingIntent contentIntent() {
        try {
            Intent launch = getPackageManager().getLaunchIntentForPackage(getPackageName());
            if (launch == null) return null;
            launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
            int flags = Build.VERSION.SDK_INT >= 23
                ? android.app.PendingIntent.FLAG_UPDATE_CURRENT | android.app.PendingIntent.FLAG_IMMUTABLE
                : android.app.PendingIntent.FLAG_UPDATE_CURRENT;
            return android.app.PendingIntent.getActivity(this, 0, launch, flags);
        } catch (Exception error) {
            return null;
        }
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) manager.createNotificationChannel(new NotificationChannel(
                CHANNEL_ID,
                "Sessao de voz da Nix",
                NotificationManager.IMPORTANCE_LOW
            ));
        }
    }

    private void stopForegroundAndSelf() {
        try {
            if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE);
            else stopForeground(true);
        } catch (Exception ignored) {}
        stopSelf();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
