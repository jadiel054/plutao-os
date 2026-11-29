"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Header } from "@/components/Header";
import { MobileNav } from "@/components/MobileNav";
import { ToastContainer, ToastMessage, ToastType } from "@/components/Toast";
import { SettingsVoiceSection } from "@/components/SettingsVoiceSection";
import { AppearancePersonalization } from "@/components/personalization/AppearancePersonalization";
import { IdentityPersonalization } from "@/components/personalization/IdentityPersonalization";
import { PersonasSection } from "@/components/personalization/PersonasSection";
import { BehaviorPersonalization } from "@/components/personalization/BehaviorPersonalization";
import { ChatPreferencesSection } from "@/components/personalization/ChatPreferencesSection";

type TabType = "aparencia" | "identidade" | "personas" | "voz" | "comportamento" | "chat";

const VALID_TABS: TabType[] = ["aparencia", "identidade", "personas", "voz", "comportamento", "chat"];

const TAB_LABELS: Record<TabType, string> = {
  aparencia: "Aparência",
  identidade: "Identidade",
  personas: "Personas",
  voz: "Voz",
  comportamento: "Comportamento",
  chat: "Chat",
};

const TAB_STORAGE_KEY = "plutao_personalizacao_tab";

function resolveInitialTab(): TabType {
  if (typeof window === "undefined") return "aparencia";
  try {
    const params = new URLSearchParams(window.location.search);
    const tabParam = params.get("tab") as TabType | null;
    if (tabParam && VALID_TABS.includes(tabParam)) {
      localStorage.setItem(TAB_STORAGE_KEY, tabParam);
      return tabParam;
    }
    const stored = localStorage.getItem(TAB_STORAGE_KEY) as TabType | null;
    if (stored && VALID_TABS.includes(stored)) return stored;
  } catch {
    /* ignore */
  }
  return "aparencia";
}

/**
 * Personalização — área própria que REUTILIZA os blocos de Configurações
 * (aparência/fonte, perfil, voz, autonomia) em vez de duplicá-los.
 * Tudo é persistido por usuário via /api/user/preferences e /api/agent.
 */
export default function PersonalizationPage() {
  const router = useRouter();
  const [userEmail, setUserEmail] = useState("");
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<TabType>(resolveInitialTab);
  const [identityVersion, setIdentityVersion] = useState(0);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const addToast = useCallback((message: string, type: ToastType = "info", title?: string) => {
    setToasts((prev) => {
      if (prev.some((t) => t.message === message && t.type === type)) return prev;
      return [...prev, { id: crypto.randomUUID(), message, type, title }];
    });
  }, []);
  const dismissToast = useCallback((id: string) => setToasts((prev) => prev.filter((t) => t.id !== id)), []);

  const handleTabChange = useCallback((newTab: TabType) => {
    setActiveTab(newTab);
    if (typeof window !== "undefined") {
      try {
        localStorage.setItem(TAB_STORAGE_KEY, newTab);
      } catch {
        /* ignore */
      }
      const url = new URL(window.location.href);
      url.searchParams.set("tab", newTab);
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const me = await fetch("/api/auth/me", { cache: "no-store" });
        if (!me.ok) {
          router.replace("/login");
          return;
        }
        const data = (await me.json()) as { user?: { email?: string } };
        if (!cancelled) setUserEmail(data.user?.email ?? "");
      } catch {
        addToast("Erro ao carregar dados do usuário", "error");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [router, addToast]);

  if (loading) {
    return (
      <div className="min-h-dvh flex items-center justify-center text-[var(--text-muted)] text-sm font-mono">
        Carregando personalização…
      </div>
    );
  }

  return (
    <div className="min-h-dvh flex flex-col bg-[var(--base)] text-[var(--text-primary)] pb-20 sm:pb-8">
      <Header userEmail={userEmail} onNotify={(msg, type) => addToast(msg, type)} />
      <main className="flex-1 mx-auto max-w-5xl w-full px-4 py-8 space-y-6">
        <div className="border-b border-[var(--border)] pb-4">
          <h1 className="text-2xl font-bold tracking-tight">Personalização</h1>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            Aparência, identidade e personas do agente, voz, autonomia e preferências do Chat — salvas na sua conta.
          </p>
        </div>

        <nav className="grid grid-cols-2 gap-2 border-b border-[var(--border)] pb-3 sm:grid-cols-3 lg:grid-cols-6" aria-label="Seções de personalização">
          {VALID_TABS.map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => handleTabChange(tab)}
              aria-current={activeTab === tab ? "page" : undefined}
              className={`px-3 py-2 rounded-xl text-xs font-medium transition-all cursor-pointer ${
                activeTab === tab
                  ? "bg-[var(--surface)] text-[var(--selo)] border border-[var(--border)] font-semibold"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {TAB_LABELS[tab]}
            </button>
          ))}
        </nav>

        <div className="space-y-6">
          {activeTab === "aparencia" && <AppearancePersonalization onNotify={addToast} />}
          {activeTab === "identidade" && (
            <IdentityPersonalization key={`identity-${identityVersion}`} userEmail={userEmail} onNotify={addToast} />
          )}
          {activeTab === "personas" && (
            <PersonasSection onNotify={addToast} onChanged={() => setIdentityVersion((v) => v + 1)} />
          )}
          {activeTab === "voz" && <SettingsVoiceSection onNotify={addToast} />}
          {activeTab === "comportamento" && <BehaviorPersonalization onNotify={addToast} />}
          {activeTab === "chat" && <ChatPreferencesSection onNotify={addToast} />}
        </div>
      </main>
      <MobileNav />
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
