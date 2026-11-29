"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Header } from "@/components/Header";
import { MobileNav } from "@/components/MobileNav";
import { ToastContainer, type ToastMessage, type ToastType } from "@/components/Toast";
import { ConnectorsExperience } from "@/components/connectors/ConnectorsExperience";

/**
 * /conectores — experiência dedicada de Conectores.
 *
 * Consome apenas endpoints existentes (`/api/connectors`, authorize,
 * connect-token e disconnect). O estado exibido vem do servidor já sanitizado;
 * nenhuma credencial é lida ou renderizada no cliente.
 */
export default function ConnectorsPage() {
  const router = useRouter();
  const [userEmail, setUserEmail] = useState("");
  const [authChecked, setAuthChecked] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const addToast = useCallback((message: string, type: ToastType = "info") => {
    setToasts((prev) => {
      if (prev.some((t) => t.message === message && t.type === type)) return prev;
      return [...prev, { id: crypto.randomUUID(), message, type }];
    });
  }, []);

  const dismissToast = useCallback(
    (id: string) => setToasts((prev) => prev.filter((t) => t.id !== id)),
    []
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/auth/me", { cache: "no-store" });
        if (!res.ok) {
          router.replace("/login");
          return;
        }
        const data = await res.json().catch(() => ({}));
        if (!cancelled) setUserEmail(data?.user?.email ?? "");
      } catch {
        router.replace("/login");
      } finally {
        if (!cancelled) setAuthChecked(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [router]);

  return (
    <div className="min-h-dvh flex flex-col bg-[var(--base)] text-[var(--text-primary)] pb-20 sm:pb-8">
      <Header userEmail={userEmail} onNotify={addToast} />
      <main className="flex-1 mx-auto max-w-6xl w-full px-4 py-8">
        {authChecked ? (
          <ConnectorsExperience onNotify={addToast} />
        ) : (
          <p className="text-xs font-mono text-[var(--text-muted)]">Verificando sessão…</p>
        )}
      </main>
      <MobileNav />
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
