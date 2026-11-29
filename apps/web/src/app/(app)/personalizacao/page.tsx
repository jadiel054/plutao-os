"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Fingerprint, MessageSquare, Mic, Palette, SlidersHorizontal, Sparkles, Users } from "lucide-react";
import { Header } from "@/components/Header";
import { MobileNav } from "@/components/MobileNav";
import { ToastContainer, ToastMessage, ToastType } from "@/components/Toast";
import { PageHeader } from "@/components/ui";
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
const TAB_ICONS: Record<TabType, typeof Palette> = {
  aparencia: Palette,
  identidade: Fingerprint,
  personas: Users,
  voz: Mic,
  comportamento: SlidersHorizontal,
  chat: MessageSquare,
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
      <div className="min-h-dvh">
        <Header />
        <div className="mx-auto max-w-5xl space-y-4 px-4 py-8">
          <div className="skeleton h-9 w-56" />
          <div className="skeleton h-12 w-full rounded-xl" />
          <div className="skeleton h-64 w-full rounded-2xl" />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-dvh pb-24 text-[var(--text-primary)] sm:pb-8">
      <Header userEmail={userEmail} onNotify={(msg, type) => addToast(msg, type)} />
      <main className="mx-auto w-full max-w-5xl space-y-6 px-4 py-7 sm:px-6 lg:px-8">
        <PageHeader
          eyebrow="Seu agente, do seu jeito"
          icon={<Sparkles size={13} />}
          title="Personalização"
          description="Aparência, identidade e personas do agente, voz, autonomia e preferências do Chat — salvas na sua conta e aplicadas imediatamente."
        />

        <nav
          className="grid grid-cols-3 gap-1.5 rounded-2xl border border-[var(--v2-line)] bg-white/[0.02] p-1.5 sm:grid-cols-6"
          aria-label="Seções de personalização"
        >
          {VALID_TABS.map((tab) => {
            const Icon = TAB_ICONS[tab];
            const active = activeTab === tab;
            return (
              <button
                key={tab}
                type="button"
                onClick={() => handleTabChange(tab)}
                aria-current={active ? "page" : undefined}
                className={`flex flex-col items-center gap-1.5 rounded-xl px-2 py-2.5 text-[11px] font-medium transition-all sm:flex-row sm:justify-center ${
                  active
                    ? "bg-[var(--selo)]/12 text-[#c9ffdf] shadow-[inset_0_0_0_1px_rgba(61,190,130,0.2)]"
                    : "text-[var(--v2-text-3)] hover:bg-white/[0.04] hover:text-[var(--v2-text)]"
                }`}
              >
                <Icon size={15} strokeWidth={1.8} />
                {TAB_LABELS[tab]}
              </button>
            );
          })}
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
