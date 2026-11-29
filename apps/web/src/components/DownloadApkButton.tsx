"use client";

import { Capacitor } from "@capacitor/core";
import { Browser } from "@capacitor/browser";
import { Download, Loader2 } from "lucide-react";
import { useState } from "react";

export function DownloadApkButton({ url }: { url: string }) {
  const [opening, setOpening] = useState(false);
  const [opened, setOpened] = useState(false);
  const [error, setError] = useState(false);

  async function openDownload() {
    setOpening(true);
    setOpened(false);
    setError(false);
    try {
      const absoluteUrl = typeof window !== "undefined" ? new URL(url, window.location.origin).toString() : url;
      if (Capacitor.isNativePlatform()) {
        // O Browser abre o fluxo de download fora do WebView remoto, que não finaliza APKs.
        await Browser.open({ url: absoluteUrl, presentationStyle: "popover" });
      } else {
        window.location.assign(url);
      }
      setOpened(true);
    } catch {
      setError(true);
    } finally {
      setOpening(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" onClick={() => void openDownload()} disabled={opening} className="btn btn-primary">
        {opening ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
        {opening ? "Abrindo download…" : "Baixar APK"}
      </button>
      <span className="text-[11px] text-[var(--v2-text-3)]" role="status" aria-live="polite">
        {error ? "Não foi possível abrir. Tente novamente." : opened ? "Download aberto. Confira a notificação do Android." : "Instalação manual e segura"}
      </span>
    </div>
  );
}
