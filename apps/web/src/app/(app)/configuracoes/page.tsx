"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Header } from "@/components/Header";
import { MobileNav } from "@/components/MobileNav";
import { ToastContainer, ToastMessage, ToastType } from "@/components/Toast";
import { ConfirmModal } from "@/components/ConfirmModal";
import { DataControlsSection } from "@/components/DataControlsSection";
import { SettingsModelsSection } from "@/components/SettingsModelsSection";
import { SettingsAboutSection } from "@/components/SettingsAboutSection";
import { SettingsProfileSection } from "@/components/SettingsProfileSection";
import { SettingsAutonomySection } from "@/components/SettingsAutonomySection";
import { SettingsNotificationsSection } from "@/components/SettingsNotificationsSection";
import { SettingsConnectorsSection } from "@/components/SettingsConnectorsSection";
import { SettingsMcpGrantsSection } from "@/components/SettingsMcpGrantsSection";
import { SettingsVoiceSection } from "@/components/SettingsVoiceSection";
import { SettingsAppearanceSection } from "@/components/SettingsAppearanceSection";
import { applyFontScale } from "@/components/FontScaleBootstrap";
import { writeAppearancePrefs } from "@/lib/appearance";
import { ConsentCenterShortcut } from "@/components/ConsentCenterShortcut";
import { useModelMode } from "@/hooks/useModelMode";
import {
  Bell,
  BookOpen,
  Check,
  Cpu,
  Link2,
  Palette,
  ShieldCheck,
  User,
  Volume2,
  type LucideIcon,
} from "lucide-react";

type FontScale = "small" | "default" | "large" | "xlarge";
type TabType = "ia" | "aparencia" | "conectores" | "voz" | "perfil" | "notificacoes" | "seguranca" | "sobre";

const VALID_TABS: TabType[] = ["ia", "aparencia", "conectores", "voz", "perfil", "notificacoes", "seguranca", "sobre"];

function resolveInitialTab(): TabType {
  if (typeof window !== "undefined") {
    try {
      const params = new URLSearchParams(window.location.search);
      const tabParam = params.get("tab") as TabType | null;
      if (tabParam && VALID_TABS.includes(tabParam)) {
        localStorage.setItem("plutao_settings_tab", tabParam);
        return tabParam;
      }
      const storedTab = localStorage.getItem("plutao_settings_tab") as TabType | null;
      if (storedTab && VALID_TABS.includes(storedTab)) {
        return storedTab;
      }
    } catch {
      /* ignore */
    }
  }
  return "ia";
}

export default function SettingsPage() {
  const router = useRouter();
  const [userEmail, setUserEmail] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [activeTab, setActiveTab] = useState<TabType>(resolveInitialTab);

  const handleTabChange = useCallback((newTab: TabType) => {
    setActiveTab(newTab);
    if (typeof window !== "undefined") {
      try {
        localStorage.setItem("plutao_settings_tab", newTab);
      } catch {
        /* ignore */
      }
      const url = new URL(window.location.href);
      url.searchParams.set("tab", newTab);
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
  }, []);
  const [isClearModalOpen, setIsClearModalOpen] = useState(false);
  const [isDeleteAccountModalOpen, setIsDeleteAccountModalOpen] = useState(false);
  const [agentName, setAgentName] = useState("Nix");
  const [agentIdentity, setAgentIdentity] = useState("operador do Plutão OS, assistente pessoal do usuário");
  const [agentPersonality, setAgentPersonality] = useState("Prestativo, eficiente e focado em evidências");

  // Notificações por Categoria + Toques
  const [notifyMissions, setNotifyMissions] = useState(true);
  const [notifyTasks, setNotifyTasks] = useState(true);
  const [notifyAlerts, setNotifyAlerts] = useState(true);
  const [notifySounds, setNotifySounds] = useState(true);

  const [soundGlobal, setSoundGlobal] = useState("plutao_chime");
  const [soundMissions, setSoundMissions] = useState("mission_complete");
  const [soundTasks, setSoundTasks] = useState("task_nudge");
  const [soundAlerts, setSoundAlerts] = useState("alert_critical");

  const [themeMode, setThemeMode] = useState<"dark" | "light" | "system">("dark");
  const [densityMode, setDensityMode] = useState<"comfortable" | "compact">("comfortable");
  const [language, setLanguage] = useState<"pt-BR" | "en-US">("pt-BR");
  const [fontScale, setFontScaleState] = useState<FontScale>("default");
  const { mode } = useModelMode();
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const addToast = useCallback((message: string, type: ToastType = "info", title?: string) => {
    setToasts((prev) => {
      if (prev.some((t) => t.message === message && t.type === type)) {
        return prev;
      }
      return [...prev, { id: crypto.randomUUID(), message, type, title }];
    });
  }, []);
  const dismissToast = useCallback((id: string) => setToasts((prev) => prev.filter((t) => t.id !== id)), []);
  const setFontScale = useCallback((value: FontScale) => {
    setFontScaleState(value);
    applyFontScale(value);
    // Persiste MESCLANDO (preserva tema/densidade/idioma), aplica na hora e
    // notifica a mesma aba — sem exigir reload.
    writeAppearancePrefs({ fontScale: value });
  }, []);

  const loadData = useCallback(async () => {
    try {
      const me = await fetch("/api/auth/me", { cache: "no-store" });
      if (!me.ok) {
        router.replace("/login");
        return;
      }
      const meData = await me.json();
      setUserEmail(meData.user?.email ?? "");

      const a = await fetch("/api/agent", { cache: "no-store" });
      if (a.ok) {
        const d = await a.json();
        if (d.agent) {
          if (d.agent.name) setAgentName(d.agent.name);
          if (d.agent.identity) setAgentIdentity(d.agent.identity);
          if (d.agent.personality) setAgentPersonality(d.agent.personality);
        }
      }

      // Buscar preferências do usuário server-side
      const prefsRes = await fetch("/api/user/preferences", { cache: "no-store" });
      let loadedServerPrefs = false;
      if (prefsRes.ok) {
        const prefsData = await prefsRes.json();
        const notif = prefsData.preferences?.notifications;
        if (notif && typeof notif === "object") {
          if (typeof notif.notifyMissions === "boolean") setNotifyMissions(notif.notifyMissions);
          if (typeof notif.notifyTasks === "boolean") setNotifyTasks(notif.notifyTasks);
          if (typeof notif.notifyAlerts === "boolean") setNotifyAlerts(notif.notifyAlerts);
          if (typeof notif.notifySounds === "boolean") setNotifySounds(notif.notifySounds);

          if (notif.soundGlobal) setSoundGlobal(notif.soundGlobal);
          if (notif.soundMissions) setSoundMissions(notif.soundMissions);
          if (notif.soundTasks) setSoundTasks(notif.soundTasks);
          if (notif.soundAlerts) setSoundAlerts(notif.soundAlerts);

          loadedServerPrefs = true;

          // Atualizar cache local
          if (typeof window !== "undefined") {
            localStorage.setItem(
              "plutao_pref_notifications",
              JSON.stringify({
                notifyMissions: notif.notifyMissions ?? true,
                notifyTasks: notif.notifyTasks ?? true,
                notifyAlerts: notif.notifyAlerts ?? true,
                notifySounds: notif.notifySounds ?? true,
                soundGlobal: notif.soundGlobal || "plutao_chime",
                soundMissions: notif.soundMissions || "mission_complete",
                soundTasks: notif.soundTasks || "task_nudge",
                soundAlerts: notif.soundAlerts || "alert_critical",
              })
            );
          }
        }
        const appearance = prefsData.preferences?.appearance;
        if (appearance?.fontScale === "small" || appearance?.fontScale === "default" || appearance?.fontScale === "large" || appearance?.fontScale === "xlarge") {
          setFontScale(appearance.fontScale);
        }
      }

      // Fallback para cache local se server-side não retornou preferências de notificação
      if (!loadedServerPrefs && typeof window !== "undefined") {
        try {
          const sn = localStorage.getItem("plutao_pref_notifications");
          if (sn) {
            const p = JSON.parse(sn);
            if (typeof p.notifyMissions === "boolean") setNotifyMissions(p.notifyMissions);
            else if (typeof p.missions === "boolean") setNotifyMissions(p.missions);

            if (typeof p.notifyTasks === "boolean") setNotifyTasks(p.notifyTasks);
            else if (typeof p.tasks === "boolean") setNotifyTasks(p.tasks);

            if (typeof p.notifyAlerts === "boolean") setNotifyAlerts(p.notifyAlerts);
            else if (typeof p.alerts === "boolean") setNotifyAlerts(p.alerts);

            if (typeof p.notifySounds === "boolean") setNotifySounds(p.notifySounds);
            else if (typeof p.sounds === "boolean") setNotifySounds(p.sounds);

            if (p.soundGlobal) setSoundGlobal(p.soundGlobal);
            if (p.soundMissions) setSoundMissions(p.soundMissions);
            if (p.soundTasks) setSoundTasks(p.soundTasks);
            if (p.soundAlerts) setSoundAlerts(p.soundAlerts);
            if (p.fontScale === "small" || p.fontScale === "default" || p.fontScale === "large" || p.fontScale === "xlarge") setFontScale(p.fontScale);
          }
        } catch {
          /* ignore */
        }
      }

      if (typeof window !== "undefined") {
        try {
          const sa = localStorage.getItem("plutao_pref_appearance");
          if (sa) {
            const p = JSON.parse(sa);
            if (p.theme) setThemeMode(p.theme);
            if (p.density) setDensityMode(p.density);
            if (p.language) setLanguage(p.language);
          }
          const params = new URLSearchParams(window.location.search);
          const tab = params.get("tab") as TabType | null;
          if (tab && VALID_TABS.includes(tab)) {
            setActiveTab(tab);
          }
        } catch {
          /* ignore */
        }
      }
    } catch {
      addToast("Erro ao carregar dados do usuário", "error");
    } finally {
      setLoading(false);
    }
  }, [router, addToast, setFontScale]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSaveAll = async () => {
    setSaving(true);
    try {
      const resAgent = await fetch("/api/agent", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: agentName, identity: agentIdentity, personality: agentPersonality }),
      });
      if (!resAgent.ok) {
        addToast("Erro ao salvar configurações do agente", "error");
        return;
      }

      const notifPayload = {
        notifyMissions,
        notifyTasks,
        notifyAlerts,
        notifySounds,
        soundGlobal,
        soundMissions,
        soundTasks,
        soundAlerts,
      };
      const appearancePayload = { fontScale };

      // Persistir preferências de notificação server-side
      await fetch("/api/user/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notifications: notifPayload, appearance: appearancePayload }),
      });

      // Persistir no cache local
      if (typeof window !== "undefined") {
        localStorage.setItem("plutao_pref_notifications", JSON.stringify(notifPayload));
      }
      // Aparência: escrita canônica MESCLANDO, aplicando imediatamente (mesma aba)
      // e notificando via CustomEvent — tema/densidade/idioma valem sem reload.
      writeAppearancePrefs({ theme: themeMode, density: densityMode, language, fontScale });
      addToast("Configurações salvas com sucesso!", "success", "Salvo");
    } catch {
      addToast("Erro ao salvar algumas configurações", "error");
    } finally {
      setSaving(false);
    }
  };

  const handleExportData = () => {
    try {
      const exportObject = {
        userEmail,
        agent: { name: agentName, identity: agentIdentity, personality: agentPersonality },
        notifications: {
          notifyMissions,
          notifyTasks,
          notifyAlerts,
          notifySounds,
          soundGlobal,
          soundMissions,
          soundTasks,
          soundAlerts,
        },
        appearance: { themeMode, densityMode, language, fontScale },
        mode,
        exportedAt: new Date().toISOString(),
      };
      const blob = new Blob([JSON.stringify(exportObject, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `plutao_user_data_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      addToast("Dados exportados com sucesso!", "success");
    } catch {
      addToast("Erro ao exportar dados", "error");
    }
  };

  const handleClearData = () => {
    if (typeof window !== "undefined") {
      localStorage.removeItem(`plutao_chat_${userEmail}`);
      localStorage.removeItem("plutao_pref_notifications");
      localStorage.removeItem("plutao_pref_appearance");
      localStorage.removeItem("plutao_pref_privacy");
    }
    setIsClearModalOpen(false);
    addToast("Cache e dados locais foram limpos", "warning");
  };

  if (loading) {
    return (
      <div className="min-h-dvh flex items-center justify-center text-[var(--text-muted)] text-sm font-mono">
        Carregando configurações…
      </div>
    );
  }

  const tabs: { id: TabType; label: string; icon: LucideIcon }[] = [
    { id: "ia", label: "Modelos", icon: Cpu },
    { id: "aparencia", label: "Aparência", icon: Palette },
    { id: "conectores", label: "Conectores", icon: Link2 },
    { id: "voz", label: "Voz", icon: Volume2 },
    { id: "perfil", label: "Conta", icon: User },
    { id: "notificacoes", label: "Notificações", icon: Bell },
    { id: "seguranca", label: "Privacidade", icon: ShieldCheck },
    { id: "sobre", label: "Sobre", icon: BookOpen },
  ];

  return (
    <div className="min-h-dvh pb-24 text-[var(--text-primary)] sm:pb-8">
      <Header userEmail={userEmail} onNotify={(msg, type) => addToast(msg, type)} />
      <main className="mx-auto w-full max-w-5xl space-y-6 px-4 py-7 sm:px-6 lg:px-8">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
          <div>
            <p className="eyebrow text-[var(--selo)]">Sistema</p>
            <h1 className="headline mt-2 text-[28px] sm:text-[34px]">Configurações</h1>
            <p className="mt-2 max-w-xl text-[13px] leading-relaxed text-[var(--v2-text-2)]">
              Modelos, conectores, voz, conta, autonomia e controle de dados — tudo em um só lugar.
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveAll()}
            className="btn btn-primary self-start sm:self-auto"
          >
            {saving ? <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current/30 border-t-current" /> : <Check size={15} />}
            {saving ? "Salvando…" : "Salvar alterações"}
          </button>
        </div>
        <div className="grid grid-cols-2 gap-1.5 rounded-2xl border border-[var(--v2-line)] bg-white/[0.02] p-1.5 sm:grid-cols-4 lg:grid-cols-8">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => handleTabChange(t.id)}
              className={`flex cursor-pointer items-center justify-center gap-2 rounded-xl px-2 py-2.5 text-[12px] font-medium transition-all ${
                activeTab === t.id
                  ? "bg-white/[0.07] text-[var(--text-primary)] shadow-[0_1px_0_rgba(255,255,255,0.06)_inset]"
                  : "text-[var(--v2-text-3)] hover:bg-white/[0.03] hover:text-[var(--text-primary)]"
              }`}
            >
              <t.icon size={14} className={activeTab === t.id ? "text-[var(--selo)]" : ""} />
              {t.label}
            </button>
          ))}
        </div>
        <div className="space-y-6">
          {activeTab === "ia" && <SettingsModelsSection onNotify={addToast} />}
          {activeTab === "aparencia" && <SettingsAppearanceSection fontScale={fontScale} setFontScale={setFontScale} />}
          {activeTab === "conectores" && <SettingsConnectorsSection onNotify={addToast} />}
          {activeTab === "voz" && <SettingsVoiceSection onNotify={addToast} />}
          {activeTab === "perfil" && (
            <>
              <SettingsProfileSection
                userEmail={userEmail}
                agentName={agentName}
                agentIdentity={agentIdentity}
                agentPersonality={agentPersonality}
                setAgentName={setAgentName}
                setAgentIdentity={setAgentIdentity}
                setAgentPersonality={setAgentPersonality}
              />
              <SettingsAutonomySection onNotify={addToast} />
            </>
          )}
          {activeTab === "notificacoes" && (
            <SettingsNotificationsSection
              notifyMissions={notifyMissions}
              notifyTasks={notifyTasks}
              notifyAlerts={notifyAlerts}
              notifySounds={notifySounds}
              soundGlobal={soundGlobal}
              soundMissions={soundMissions}
              soundTasks={soundTasks}
              soundAlerts={soundAlerts}
              setNotifyMissions={setNotifyMissions}
              setNotifyTasks={setNotifyTasks}
              setNotifyAlerts={setNotifyAlerts}
              setNotifySounds={setNotifySounds}
              setSoundGlobal={setSoundGlobal}
              setSoundMissions={setSoundMissions}
              setSoundTasks={setSoundTasks}
              setSoundAlerts={setSoundAlerts}
            />
          )}
          {activeTab === "seguranca" && (
            <>
              <ConsentCenterShortcut />
              <SettingsMcpGrantsSection onNotify={addToast} />
              <DataControlsSection
                userEmail={userEmail}
                onExport={handleExportData}
                onNotify={addToast}
                onOpenClearLocal={() => setIsClearModalOpen(true)}
                onOpenDeleteAccount={() => setIsDeleteAccountModalOpen(true)}
              />
            </>
          )}
          {activeTab === "sobre" && <SettingsAboutSection />}
        </div>
      </main>
      <MobileNav />
      <ConfirmModal
        isOpen={isClearModalOpen}
        title="Limpar cache e preferências?"
        message="Remove histórico de chat e preferências neste navegador. Missões e arquivos no servidor não são apagados."
        confirmLabel="Sim, limpar"
        cancelLabel="Cancelar"
        isDanger={true}
        onConfirm={handleClearData}
        onCancel={() => setIsClearModalOpen(false)}
      />
      <ConfirmModal
        isOpen={isDeleteAccountModalOpen}
        title="Excluir conta?"
        message="Limpa dados locais e encerra a sessão. Exclusão completa no servidor virá em versão futura."
        confirmLabel="Sair e limpar este dispositivo"
        cancelLabel="Cancelar"
        isDanger={true}
        onConfirm={async () => {
          setIsDeleteAccountModalOpen(false);
          handleClearData();
          try {
            await fetch("/api/auth/logout", { method: "POST" });
          } catch {
            /* ignore */
          }
          window.location.href = "/login";
        }}
        onCancel={() => setIsDeleteAccountModalOpen(false)}
      />
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
