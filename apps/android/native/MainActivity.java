package app.plutao.os;

import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Window;
import android.view.WindowInsetsController;

import com.getcapacitor.BridgeActivity;

/**
 * Shell nativo do Plutão.
 *
 * O WebView continua sendo a fonte da experiência, mas o app se comporta como
 * um aplicativo de sistema: barras na cor da marca, deep links `plutao://app/...`
 * e atalhos de launcher que abrem Chat, Cockpit ou Bots dentro do próprio app.
 */
public class MainActivity extends BridgeActivity {

    private static final String APP_ORIGIN = "https://plutao-os.vercel.app";
    private static final String SURFACE = "#080B09";

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(LocalModelPlugin.class);
        super.onCreate(savedInstanceState);
        configureSystemBars();
        handleDeepLink(getIntent());
    }

    @SuppressWarnings("deprecation")
    private void configureSystemBars() {
        Window window = getWindow();
        window.setStatusBarColor(Color.parseColor(SURFACE));
        window.setNavigationBarColor(Color.parseColor(SURFACE));

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                controller.setSystemBarsAppearance(
                        0,
                        WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                                | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
                );
            }
        } else {
            window.getDecorView().setSystemUiVisibility(0);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleDeepLink(intent);
    }

    private void handleDeepLink(Intent intent) {
        if (intent == null) {
            return;
        }
        Uri data = intent.getData();
        if (data == null || !"plutao".equals(data.getScheme()) || !"app".equals(data.getHost())) {
            return;
        }
        String path = data.getPath();
        if (path == null || path.isEmpty()) {
            path = "/cockpit";
        }
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().loadUrl(APP_ORIGIN + path);
        }
    }
}
