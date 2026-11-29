"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

type ListenerHandle = { remove?: () => void | Promise<void> };

type NativeBridge = {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  Plugins?: {
    App?: {
      addListener: (event: string, cb: (payload: { url?: string }) => void) => Promise<ListenerHandle>;
      exitApp?: () => void;
      minimizeApp?: () => void;
    };
    StatusBar?: {
      setStyle?: (opts: { style: string }) => Promise<void>;
      setBackgroundColor?: (opts: { color: string }) => Promise<void>;
      setOverlaysWebView?: (opts: { overlay: boolean }) => Promise<void>;
    };
  };
};

/**
 * Ponte opcional com o shell Capacitor. No navegador é um no-op absoluto;
 * no APK ajusta barras do sistema, trata o botão voltar (histórico antes de
 * sair) e abre deep links `plutao://app/...` dentro do WebView.
 */
export function NativeShell() {
  const router = useRouter();

  useEffect(() => {
    const cap = (window as unknown as { Capacitor?: NativeBridge }).Capacitor;
    if (!cap?.isNativePlatform?.()) return;

    document.documentElement.dataset.native = "true";
    const handles: ListenerHandle[] = [];
    let disposed = false;

    const statusBar = cap.Plugins?.StatusBar;
    void statusBar?.setOverlaysWebView?.({ overlay: false });
    void statusBar?.setBackgroundColor?.({ color: "#080B09" });
    void statusBar?.setStyle?.({ style: "DARK" });

    const app = cap.Plugins?.App;
    if (app) {
      void app
        .addListener("backButton", () => {
          const atRoot = window.location.pathname === "/cockpit" || window.location.pathname === "/";
          if (atRoot || window.history.length <= 1) {
            app.exitApp?.();
            return;
          }
          router.back();
        })
        .then((handle) => {
          if (disposed) void handle.remove?.();
          else handles.push(handle);
        });

      void app
        .addListener("appUrlOpen", (payload) => {
          const url = payload?.url;
          if (!url?.startsWith("plutao://app")) return;
          const path = url.replace("plutao://app", "") || "/cockpit";
          if (path.startsWith("/")) router.push(path);
        })
        .then((handle) => {
          if (disposed) void handle.remove?.();
          else handles.push(handle);
        });
    }

    return () => {
      disposed = true;
      handles.forEach((handle) => void handle.remove?.());
    };
  }, [router]);

  return null;
}
