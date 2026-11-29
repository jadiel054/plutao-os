"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Header } from "@/components/Header";
import { MobileNav } from "@/components/MobileNav";
import { ToastContainer, ToastMessage, ToastType } from "@/components/Toast";
import { BrowserSessionWorkspace } from "@/components/computer/BrowserSessionWorkspace";
import { sendComputerInput } from "@/lib/computer/client";
import { assertPublicHttpUrl } from "@/lib/computer/urlGuard";
import { WORKSPACE_STATUS_LABELS } from "@/lib/computer/workspace";
import { Globe, MonitorPlay, RefreshCw, ShieldAlert } from "lucide-react";
import { Button, PageHeader } from "@/components/ui";

type SessionSummary = {
  id: string;
  conversationId: string;
  status: string;
  provider: string;
  controller: "agent" | "human";
  createdAt: number;
  lastSeenAt: number;
  leaseExpiresAt: number;
  unitsUsed: number;
  error: string | null;
  closedAt: number | null;
};

type Workspace = {
  provider: {
    kind: string;
    configured: boolean;
    missingEnvNames: string[];
    message: string | null;
    limits: {
      maxSessionMs: number;
      maxConcurrentSessions: number;
      monthlyBudgetUnits: number;
      notes: string[];
    };
  };
  persist: { mode: "memory" | "neon"; degraded: boolean };
  quota: { unitsUsed: number | null; unitsBudget: number };
  live: SessionSummary[];
  recent: SessionSummary[];
  persistence?: { available: boolean; message: string };
};

type ConversationOption = { id: string; title: string };

const DEDICATED = "";

function formatWhen(ms: number | null | undefined): string {
  if (!ms) return "—";
  try {
    return new Date(ms).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
  } catch {
    return "—";
  }
}

/**
 * /navegador — workspace do Navegador (Chromium remoto do Computador).
 *
 * Honestidade acima de tudo: sem provedor configurado a página mostra um
 * estado BLOQUEADO com a variável de ambiente que falta — nunca uma tela
 * simulada. A sessão é sempre real e pertence a uma conversa (contrato das
 * APIs existentes de computer sessions).
 */
export default function NavigatorPage() {
  const router = useRouter();
  const [userEmail, setUserEmail] = useState("");
  const [loading, setLoading] = useState(true);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [conversations, setConversations] = useState<ConversationOption[]>([]);
  const [targetConversationId, setTargetConversationId] = useState<string>(DEDICATED);
  const [initialUrl, setInitialUrl] = useState("https://");
  const [opening, setOpening] = useState(false);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const addToast = useCallback((message: string, type: ToastType = "info", title?: string) => {
    setToasts((prev) => {
      if (prev.some((t) => t.message === message && t.type === type)) return prev;
      return [...prev, { id: crypto.randomUUID(), message, type, title }];
    });
  }, []);
  const dismissToast = useCallback((id: string) => setToasts((prev) => prev.filter((t) => t.id !== id)), []);

  const loadWorkspace = useCallback(async () => {
    try {
      const res = await fetch("/api/computer/workspace", { cache: "no-store" });
      if (res.status === 401) {
        router.replace("/login");
        return;
      }
      const data = (await res.json().catch(() => null)) as Workspace | null;
      if (!data) {
        setWorkspaceError("Não foi possível ler o estado do navegador");
        return;
      }
      setWorkspace(data);
      setWorkspaceError(null);
      setActiveConversationId((current) => {
        if (current && data.live.some((s) => s.conversationId === current)) return current;
        return data.live[0]?.conversationId ?? null;
      });
    } catch {
      setWorkspaceError("Erro de rede ao consultar o estado do navegador");
    }
  }, [router]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const me = await fetch("/api/auth/me", { cache: "no-store" });
        if (!me.ok) {
          router.replace("/login");
          return;
        }
        const meData = (await me.json()) as { user?: { email?: string } };
        if (!cancelled) setUserEmail(meData.user?.email ?? "");
        const convRes = await fetch("/api/conversations", { cache: "no-store" });
        if (convRes.ok) {
          const convData = (await convRes.json()) as { conversations?: Array<{ id: string; title: string }> };
          if (!cancelled) {
            setConversations(
              (convData.conversations ?? []).slice(0, 50).map((c) => ({ id: c.id, title: c.title }))
            );
          }
        }
        await loadWorkspace();
      } catch {
        addToast("Erro ao carregar o navegador", "error");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [router, addToast, loadWorkspace]);

  const openSession = useCallback(async () => {
    setOpening(true);
    try {
      let conversationId = targetConversationId;
      if (!conversationId) {
        const convRes = await fetch("/api/conversations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: `Navegador — ${new Date().toLocaleDateString("pt-BR")}` }),
        });
        const convData = (await convRes.json().catch(() => ({}))) as {
          conversation?: { id?: string };
          error?: string;
        };
        if (!convRes.ok || !convData.conversation?.id) {
          addToast(convData.error ?? "Não foi possível criar a conversa do navegador", "error", "Navegador");
          return;
        }
        conversationId = convData.conversation.id;
        setConversations((prev) => [{ id: conversationId, title: "Navegador" }, ...prev]);
      }

      const res = await fetch(`/api/computer/${encodeURIComponent(conversationId)}/session`, {
        method: "POST",
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!res.ok) {
        addToast(data.message ?? data.error ?? "O provedor recusou a sessão", "error", "Navegador");
        return;
      }

      // Controle humano = agente pausado; é o que permite navegar pela URL inicial.
      const control = await fetch(`/api/computer/${encodeURIComponent(conversationId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "takeover" }),
      });
      if (!control.ok) {
        addToast(
          "Sessão aberta, mas o controle humano não foi confirmado — a URL inicial não foi enviada",
          "warning",
          "Navegador"
        );
      } else {
        // Sem controle humano confirmado, o input é recusado pelo servidor:
        // não envia nada e não finge que navegou.
        const rawUrl = initialUrl.trim();
        if (rawUrl && rawUrl !== "https://" && rawUrl !== "http://") {
          const guard = assertPublicHttpUrl(rawUrl);
          if (!guard.ok) {
            addToast(`URL inicial ignorada: ${guard.reason}`, "warning", "Navegador");
          } else {
            const navigated = await sendComputerInput(conversationId, { kind: "navigate", url: guard.url });
            if (!navigated) addToast("Navegação inicial não confirmada pelo servidor", "warning", "Navegador");
          }
        }
      }

      setActiveConversationId(conversationId);
      addToast("Sessão do navegador aberta", "success", "Navegador");
      await loadWorkspace();
    } catch {
      addToast("Erro de rede ao abrir a sessão", "error");
    } finally {
      setOpening(false);
    }
  }, [addToast, initialUrl, loadWorkspace, targetConversationId]);

  if (loading) {
    return (
      <div className="min-h-dvh flex items-center justify-center text-[var(--text-muted)] text-sm font-mono">
        Carregando navegador…
      </div>
    );
  }

  const provider = workspace?.provider;
  const blocked = !provider?.configured || workspace?.persistence?.available === false;
  const quota = workspace?.quota;
  const quotaPct =
    quota && quota.unitsUsed !== null && quota.unitsBudget > 0
      ? Math.min(100, Math.round((quota.unitsUsed / quota.unitsBudget) * 100))
      : null;

  return (
    <div className="min-h-dvh pb-24 text-[var(--text-primary)] sm:pb-8">
      <Header userEmail={userEmail} onNotify={(msg, type) => addToast(msg, type)} />
      <main className="mx-auto w-full max-w-6xl space-y-6 px-4 py-7 sm:px-6 lg:px-8">
        <PageHeader
          eyebrow="Computador"
          icon={<Globe size={13} />}
          title="Navegador"
          description="Chromium remoto real, tela ao vivo e evidências por frame. A sessão pertence a uma conversa e pode ser conduzida por você ou pelo Nix."
          actions={
            <Button variant="secondary" size="sm" onClick={() => void loadWorkspace()} icon={<RefreshCw size={14} />}>
              Atualizar estado
            </Button>
          }
        />

        {workspaceError ? (
          <p className="rounded-xl border border-red-500/40 bg-red-500/5 px-4 py-3 text-xs text-red-400">
            {workspaceError}
          </p>
        ) : null}

        {blocked ? (
          <section className="panel space-y-4 border-amber-500/30 bg-amber-500/[0.04] p-5 sm:p-6">
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-amber-500/25 bg-amber-500/10 text-amber-300">
                <ShieldAlert size={16} />
              </span>
              <div>
              <h2 className="text-[15px] font-semibold text-amber-200">Navegador bloqueado</h2>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                {workspace?.persistence?.available === false
                  ? workspace.persistence.message
                  : provider?.message ??
                    (workspace
                      ? "O provedor de navegador não está configurado no servidor."
                      : "Não foi possível consultar o estado do navegador — nada foi aberto.")}
              </p>
              </div>
            </div>
            {provider && provider.missingEnvNames.length > 0 ? (
              <div className="space-y-2">
                <p className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                  O que falta configurar (somente nomes — valores nunca saem do servidor)
                </p>
                <ul className="flex flex-wrap gap-2">
                  {provider.missingEnvNames.map((name) => (
                    <li
                      key={name}
                      className="rounded-lg border border-[var(--border)] bg-[var(--base)] px-2.5 py-1 font-mono text-[11px] text-[var(--text-primary)]"
                    >
                      {name}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <div className="space-y-1 text-[11px] text-[var(--text-muted)]">
              <p>
                Provedor selecionado: <span className="font-mono">{provider?.kind ?? "—"}</span>
              </p>
              {provider?.limits.notes.map((note) => (
                <p key={note}>· {note}</p>
              ))}
              <p>Depois de configurar a variável no servidor e reiniciar o deploy, esta tela passa a operar.</p>
              <p className="font-semibold text-[var(--text-secondary)]">
                Nenhuma sessão foi aberta e nada aqui é simulado.
              </p>
            </div>
          </section>
        ) : (
          <section className="panel space-y-4 p-5 sm:p-6">
            <div className="flex items-start gap-3 border-b border-[var(--v2-line)] pb-4">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--v2-line)] bg-white/[0.03] text-[var(--selo)]">
                <MonitorPlay size={16} />
              </span>
              <div>
              <h2 className="text-[15px] font-semibold">Abrir sessão</h2>
              <p className="mt-1 text-xs text-[var(--text-muted)]">
                Provedor <span className="font-mono">{provider?.kind}</span> · limite de{" "}
                {provider ? Math.round(provider.limits.maxSessionMs / 60000) : "—"} min por conexão ·{" "}
                {provider?.limits.maxConcurrentSessions ?? "—"} sessão simultânea por instalação.
              </p>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="space-y-1">
                <span className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                  Conversa (contexto da sessão)
                </span>
                <select
                  value={targetConversationId}
                  onChange={(e) => setTargetConversationId(e.target.value)}
                  className="field w-full"
                >
                  <option value={DEDICATED}>Nova conversa “Navegador”</option>
                  {conversations.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title.length > 60 ? `${c.title.slice(0, 57)}…` : c.title}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">URL inicial (opcional)</span>
                <input
                  type="url"
                  value={initialUrl}
                  onChange={(e) => setInitialUrl(e.target.value)}
                  className="field w-full"
                  placeholder="https://exemplo.com"
                />
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={opening}
                onClick={() => void openSession()}
                className="btn btn-primary"
              >
                {opening ? "Abrindo…" : "Abrir navegador"}
              </button>
              {quotaPct !== null ? (
                <span className="text-[10px] font-mono text-[var(--text-muted)]">
                  cota do mês: {quota?.unitsUsed}/{quota?.unitsBudget} units ({quotaPct}%)
                </span>
              ) : null}
              {workspace?.persist.degraded ? (
                <span className="text-[10px] font-mono text-amber-400/90">
                  control plane degradado (memória) — sem garantia entre instâncias
                </span>
              ) : null}
            </div>
          </section>
        )}

        {activeConversationId && !blocked ? (
          <BrowserSessionWorkspace
            key={activeConversationId}
            conversationId={activeConversationId}
            onNotify={addToast}
            onClosed={() => void loadWorkspace()}
          />
        ) : null}

        <section className="panel space-y-3 p-5 sm:p-6">
          <div className="border-b border-[var(--v2-line)] pb-3">
            <h2 className="text-[15px] font-semibold">Sessões</h2>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              Sessões vivas deste usuário e o histórico recente do control plane.
            </p>
          </div>
          {workspace && workspace.live.length > 0 ? (
            <ul className="space-y-2">
              {workspace.live.map((session) => (
                <li
                  key={session.id}
                  className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 ${
                    session.conversationId === activeConversationId
                      ? "border-[var(--selo)]/60 bg-[var(--selo)]/5"
                      : "border-[var(--border)]"
                  }`}
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-[var(--text-primary)]">
                      {WORKSPACE_STATUS_LABELS[session.status] ?? session.status} ·{" "}
                      <span className="font-mono text-[11px] text-[var(--text-muted)]">{session.provider}</span>
                    </p>
                    <p className="text-[11px] font-mono text-[var(--text-muted)]">
                      conversa {session.conversationId.slice(0, 8)}… · controle {session.controller} · units{" "}
                      {session.unitsUsed} · desde {formatWhen(session.createdAt)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveConversationId(session.conversationId)}
                    className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--text-secondary)]"
                  >
                    {session.conversationId === activeConversationId ? "Em foco" : "Abrir workspace"}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-[var(--text-muted)]">Nenhuma sessão viva.</p>
          )}

          {workspace && workspace.recent.length > 0 ? (
            <details className="pt-2">
              <summary className="cursor-pointer text-xs text-[var(--text-secondary)]">
                Histórico recente ({workspace.recent.length})
              </summary>
              <ul className="mt-2 space-y-1">
                {workspace.recent.map((session) => (
                  <li key={session.id} className="flex flex-wrap justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                    <span className="font-mono">
                      {WORKSPACE_STATUS_LABELS[session.status] ?? session.status} · {session.provider} · units{" "}
                      {session.unitsUsed}
                    </span>
                    <span>
                      {formatWhen(session.createdAt)} → {formatWhen(session.closedAt)}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </section>
      </main>
      <MobileNav />
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
