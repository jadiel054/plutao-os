package app.plutao.os;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.media.projection.MediaProjectionManager;
import android.os.Build;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "ScreenSharePlugin")
public class ScreenSharePlugin extends Plugin {
    private BroadcastReceiver receiver;
    private boolean registered = false;

    @Override
    public void load() {
        super.load();
        IntentFilter filter = new IntentFilter(getContext().getPackageName() + ".PLUTAO_SCREEN_FRAME");
        receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                String dataUrl = intent.getStringExtra("dataUrl");
                if (dataUrl == null) {
                    notifyListeners("screenShareEnded", new JSObject());
                    return;
                }
                JSObject event = new JSObject();
                event.put("dataUrl", dataUrl);
                notifyListeners("screenFrame", event);
            }
        };
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                getContext().registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                getContext().registerReceiver(receiver, filter);
            }
            registered = true;
        } catch (Exception error) {
            android.util.Log.e("PlutaoScreenShare", "Could not register frame receiver", error);
        }
    }

    @PluginMethod
    public void startCapture(PluginCall call) {
        MediaProjectionManager manager = (MediaProjectionManager) getContext().getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        if (manager == null) {
            call.reject("MediaProjection indisponível neste dispositivo.");
            return;
        }
        startActivityForResult(call, manager.createScreenCaptureIntent(), "handleProjectionPermission");
    }

    @ActivityCallback
    private void handleProjectionPermission(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("Compartilhamento de tela cancelado ou negado no diálogo do Android.");
            return;
        }
        Intent service = new Intent(getContext(), ScreenCaptureService.class);
        service.setAction(ScreenCaptureService.ACTION_START);
        service.putExtra(ScreenCaptureService.EXTRA_RESULT_CODE, result.getResultCode());
        service.putExtra(ScreenCaptureService.EXTRA_RESULT_DATA, result.getData());
        try {
            if (Build.VERSION.SDK_INT >= 26) getContext().startForegroundService(service);
            else getContext().startService(service);
            call.resolve(new JSObject().put("started", true));
        } catch (Exception error) {
            call.reject("Falha ao iniciar o serviço de captura protegido.", error);
        }
    }

    @PluginMethod
    public void stopCapture(PluginCall call) {
        getContext().stopService(new Intent(getContext(), ScreenCaptureService.class));
        call.resolve(new JSObject().put("stopped", true));
    }

    @Override
    protected void handleOnDestroy() {
        if (registered && receiver != null) {
            try { getContext().unregisterReceiver(receiver); } catch (Exception ignored) {}
        }
        registered = false;
        receiver = null;
        super.handleOnDestroy();
    }
}
