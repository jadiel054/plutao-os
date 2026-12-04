package app.plutao.os;

import android.content.Intent;
import android.os.Build;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Ponte Capacitor para o servico foreground da sessao de voz da Nix.
 * O JavaScript chama start/stop ao conectar/encerrar a sessao Live; o servico
 * mantem o processo vivo e exibe a notificacao persistente exigida.
 */
@CapacitorPlugin(name = "NixVoicePlugin")
public class NixVoicePlugin extends Plugin {

    @PluginMethod
    public void startVoiceSession(PluginCall call) {
        try {
            Intent service = new Intent(getContext(), NixVoiceSessionService.class);
            service.setAction(NixVoiceSessionService.ACTION_START);
            if (Build.VERSION.SDK_INT >= 26) {
                getContext().startForegroundService(service);
            } else {
                getContext().startService(service);
            }
            call.resolve(new JSObject().put("started", true));
        } catch (Exception error) {
            call.reject("Falha ao iniciar a sessao de voz em segundo plano.", error);
        }
    }

    @PluginMethod
    public void stopVoiceSession(PluginCall call) {
        try {
            Intent service = new Intent(getContext(), NixVoiceSessionService.class);
            service.setAction(NixVoiceSessionService.ACTION_STOP);
            getContext().startService(service);
            call.resolve(new JSObject().put("stopped", true));
        } catch (Exception error) {
            call.reject("Falha ao encerrar a sessao de voz em segundo plano.", error);
        }
    }
}
