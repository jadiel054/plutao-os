"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Header } from "@/components/Header";
import { ToastContainer, ToastMessage, ToastType } from "@/components/Toast";
import { ConfirmModal } from "@/components/ConfirmModal";
import { ConfirmDialog, SkeletonList } from "@/components/ui/foundation";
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
import { readAppearancePrefs, writeAppearancePrefs } from "@/lib/appearance";
import { DEFAULT_PALETTE, isPaletteId, type PaletteId } from "@/lib/preferences/palettes";
import { ConsentCenterShortcut } from "@/components/ConsentCenterShortcut";
import { useModelMode } from "@/hooks/useModelMode";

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
  const [userName, setUserName] = useState<string | null>(null);
  const [userAvatarUrl, setUserAvatarUrl] = useState<string | null>(null);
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
  const [deletingAccount, setDeletingAccount] = useState(false);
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
  const [palette, setPaletteState] = useState<PaletteId>(DEFAULT_PALETTE);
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
  const setPalette = useCallback((value: PaletteId) => {
    setPaletteState(value);
    // Prévia ao vivo: aplica os tokens na hora e persiste mesclando.
    writeAppearancePrefs({ palette: value });
  }, []);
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
      setUserName(meData.user?.name ?? null);
      setUserAvatarUrl(meData.user?.avatarUrl ?? null);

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
        if (isPaletteId(appearance?.palette)) {
          setPalette(appearance.palette);
        } else {
          const local = readAppearancePrefs();
          if (isPaletteId(local.palette)) setPaletteState(local.palette);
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
  }, [router, addToast, setFontScale, setPalette]);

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
      const appearancePayload = { fontScale, palette };

      // Persistir preferências server-side — sem falso sucesso (fatia 7).
      const resPrefs = await fetch("/api/user/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notifications: notifPayload, appearance: appearancePayload }),
      });
      if (!resPrefs.ok) {
        addToast("Agente salvo, mas as preferências falharam no servidor — tente de novo", "error");
        return;
      }

      // Persistir no cache local
      if (typeof window !== "undefined") {
        localStorage.setItem("plutao_pref_notifications", JSON.stringify(notifPayload));
      }
      // Aparência: escrita canônica MESCLANDO, aplicando imediatamente (mesma aba)
      // e notificando via CustomEvent — tema/densidade/idioma valem sem reload.
      writeAppearancePrefs({ theme: themeMode, density: densityMode, language, fontScale, palette });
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

  const handleDeleteAccount = async () => {
    setDeletingAccount(true);
    try {
      const res = await fetch("/api/auth/account", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: "EXCLUIR" }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        addToast(d.error || "Não foi possível excluir a conta — nada foi apagado", "error");
        setDeletingAccount(false);
        return;
      }
      handleClearData();
      window.location.href = "/login";
    } catch {
      addToast("Falha de rede ao excluir a conta — nada foi apagado", "error");
      setDeletingAccount(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-dvh bg-[var(--base)] px-4 py-8">
        <div className="mx-auto w-full max-w-5xl space-y-4">
          <p className="text-sm text-[var(--text-muted)]">Carregando configurações…</p>
          <SkeletonList rows={4} />
        </div>
      </div>
    );
  }

  const tabs: { id: TabType; label: string }[] = [
    { id: "ia", label: "Modelos" },
    { id: "aparencia", label: "Aparência" },
    { id: "conectores", label: "Conectores" },
    { id: "voz", label: "Voz" },
    { id: "perfil", label: "Perfil" },
    { id: "notificacoes", label: "Notificações" },
    { id: "seguranca", label: "Privacidade" },
    { id: "sobre", label: "Sobre" },
  ];

  return (
    <div className="min-h-dvh flex flex-col bg-[var(--base)] text-[var(--text-primary)] pb-20 sm:pb-8">
      <Header userEmail={userEmail} onNotify={(msg, type) => addToast(msg, type)} />
      <main className="flex-1 mx-auto max-w-5xl w-full px-4 py-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[var(--border)] pb-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Painel de Configurações</h1>
            <p className="text-sm text-[var(--text-muted)]">Modelos, conectores, voz, perfil, autonomia e dados</p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveAll()}
            className="self-start sm:self-auto min-h-11 px-5 rounded-xl bg-[var(--selo)] text-[var(--base)] text-sm font-semibold hover:bg-[var(--nucleo)] transition-all disabled:opacity-50 cursor-pointer flex items-center gap-2"
          >
            {saving ? (
              <>
                <span className="w-3.5 h-3.5 rounded-full border-2 border-[var(--base)]/30 border-t-[var(--base)] animate-spin" />
                Salvando…
              </>
            ) : (
              <>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
                  <polyline points="17 21 17 13 7 13 7 21" />
                  <polyline points="7 3 7 8 15 8" />
                </svg>
                Salvar alterações
              </>
            )}
          </button>
        </div>
        <div className="-mx-4 flex gap-2 overflow-x-auto border-b border-[var(--border)] px-4 pb-3 [scrollbar-width:none]">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => handleTabChange(t.id)}
              className={`min-h-11 shrink-0 whitespace-nowrap px-4 rounded-xl text-sm font-medium transition-all cursor-pointer ${
                activeTab === t.id
                  ? "bg-[var(--surface)] text-[var(--selo)] border border-[var(--border)] font-semibold"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div key={activeTab} className="plutao-stagger-in space-y-6">
          {activeTab === "ia" && <SettingsModelsSection onNotify={addToast} />}
          {activeTab === "aparencia" && <SettingsAppearanceSection fontScale={fontScale} setFontScale={setFontScale} palette={palette} setPalette={setPalette} />}
          {activeTab === "conectores" && <SettingsConnectorsSection />}
          {activeTab === "voz" && <SettingsVoiceSection onNotify={addToast} />}
          {activeTab === "perfil" && (
            <>
              <SettingsProfileSection
                userEmail={userEmail}
                userName={userName}
                avatarUrl={userAvatarUrl}
                onIdentityChange={({ name, avatarUrl }) => {
                  setUserName(name);
                  setUserAvatarUrl(avatarUrl);
                }}
                onNotify={addToast}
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
      <ConfirmDialog
        open={isDeleteAccountModalOpen}
        title="Excluir sua conta de verdade?"
        detail={{
          does: "Apaga sua conta e, em cascata, conversas, missões, bots e memórias, conectores e credenciais, servidores MCP, cofre e mandatos do Bot Loja, sessões e preferências. A sessão neste dispositivo é encerrada.",
          doesNot:
            "Não apaga registros de auditoria e faturamento anonimizados (ficam sem vínculo com você), nem cancela assinatura no Stripe (passo separado), nem apaga contas externas conectadas, publicações já feitas ou backups até expirarem.",
          target: userEmail || undefined,
          reversible: false,
          requestedBy: "Você, em Configurações → Privacidade",
        }}
        confirmLabel="Excluir minha conta"
        busy={deletingAccount}
        onCancel={() => setIsDeleteAccountModalOpen(false)}
        onConfirm={() => void handleDeleteAccount()}
      />
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
