"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Header } from "@/components/Header";
import { ToastContainer, ToastMessage, ToastType } from "@/components/Toast";
import { BrowserSessionWorkspace } from "@/components/computer/BrowserSessionWorkspace";
import { SecureCredentialCard } from "@/components/SecureCredentialCard";
import { sendComputerInput } from "@/lib/computer/client";
import { assertPublicHttpUrl } from "@/lib/computer/urlGuard";
import { WORKSPACE_STATUS_LABELS } from "@/lib/computer/workspace";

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
    activeKind: string | null;
    preferredKind: string | null;
    configured: boolean;
    missingEnvNames: string[];
    detected: {
      kind: string;
      configured: boolean;
      missingEnvNames: string[];
      invalidEnvNames: string[];
    }[];
    reason: string;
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

type ConversationOption = { id: string; title: string; botId: string | null };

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
  const [refreshing, setRefreshing] = useState(false);
  const [refreshedAt, setRefreshedAt] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const addToast = useCallback((message: string, type: ToastType = "info", title?: string) => {
    setToasts((prev) => {
      if (prev.some((t) => t.message === message && t.type === type)) return prev;
      return [...prev, { id: crypto.randomUUID(), message, type, title }];
    });
  }, []);
  const dismissToast = useCallback((id: string) => setToasts((prev) => prev.filter((t) => t.id !== id)), []);

  const loadWorkspace = useCallback(async (): Promise<boolean> => {
    try {
      const res = await fetch("/api/computer/workspace", { cache: "no-store" });
      if (res.status === 401) {
        router.replace("/login");
        return false;
      }
      const data = (await res.json().catch(() => null)) as Workspace | null;
      if (!data) {
        setWorkspaceError("Não foi possível ler o estado do navegador");
        return false;
      }
      setWorkspace(data);
      setWorkspaceError(null);
      // "atualizado às" acompanha TODA leitura, não só o clique manual.
      setRefreshedAt(new Date().toLocaleTimeString("pt-BR"));
      setActiveConversationId((current) => {
        if (current && data.live.some((s) => s.conversationId === current)) return current;
        // Vindo do card do navegador no chat (?conversa=): abre a sessão
        // daquela conversa, não a primeira da lista.
        const requested =
          typeof window !== "undefined"
            ? new URLSearchParams(window.location.search).get("conversa")
            : null;
        if (requested && !data.live.some((s) => s.conversationId === requested)) {
          // Pedida pelo card e sem sessão viva: dizer, nunca abrir a
          // sessão de outra conversa/bot em silêncio.
          setTargetConversationId(requested);
          return null;
        }
        if (requested && data.live.some((s) => s.conversationId === requested)) {
          // O seletor de contexto acompanha a conversa do card — antes
          // ficava em "Nova conversa Navegador" mesmo com sessão daquela
          // conversa aberta, e o handoff ignorava a seleção.
          setTargetConversationId(requested);
          return requested;
        }
        return data.live[0]?.conversationId ?? null;
      });
      return true;
    } catch {
      setWorkspaceError("Erro de rede ao consultar o estado do navegador");
      return false;
    }
  }, [router]);

  // Botão "Atualizar estado": refresh real com feedback visível — sem isto,
  // estado igual ao anterior parecia botão morto no celular.
  const refreshWorkspace = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const ok = await loadWorkspace();
      const time = new Date().toLocaleTimeString("pt-BR");
      if (ok) {
        setRefreshedAt(time);
        addToast(`Estado atualizado às ${time}`, "success", "Navegador");
      } else {
        addToast("Não foi possível atualizar o estado do navegador", "error", "Navegador");
      }
    } finally {
      setRefreshing(false);
    }
  }, [addToast, loadWorkspace, refreshing]);

  useEffect(() => {
    let cancelled = false;
    // Vindo do "Abrir navegador" (?conversa=): o quadro monta NA HORA,
    // sem esperar auth + lista de conversas + workspace em sequência —
    // antes a tela mostrava Gestão da sessão antes do quadro vivo. Se a
    // sessão pedida não estiver viva, loadWorkspace desfaz e nomeia.
    const requested = new URLSearchParams(window.location.search).get("conversa");
    if (requested) {
      setTargetConversationId(requested);
      setActiveConversationId(requested);
    }
    (async () => {
      try {
        const [me, convRes] = await Promise.all([
          fetch("/api/auth/me", { cache: "no-store" }),
          fetch("/api/conversations", { cache: "no-store" }).catch(() => null),
          loadWorkspace(),
        ]);
        if (!me.ok) {
          router.replace("/login");
          return;
        }
        const meData = (await me.json()) as { user?: { email?: string } };
        if (!cancelled) setUserEmail(meData.user?.email ?? "");
        if (convRes?.ok) {
          const convData = (await convRes.json()) as { conversations?: Array<{ id: string; title: string; botId?: string | null }> };
          if (!cancelled) {
            setConversations(
              (convData.conversations ?? []).slice(0, 50).map((c) => ({ id: c.id, title: c.title, botId: c.botId ?? null }))
            );
          }
        }
      } catch {
        addToast("Erro ao carregar o navegador", "error");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    // Lista de sessões/controle acompanha sozinha (antes atrasava até
    // clicar "Atualizar estado" — painel dizia offline com sessão pronta).
    const poll = window.setInterval(() => void loadWorkspace(), 5_000);
    return () => {
      cancelled = true;
      window.clearInterval(poll);
    };
  }, [router, addToast, loadWorkspace]);

  const openSession = useCallback(async () => {
    setOpening(true);
    try {
      // Sessão já viva nesta conversa: abrir = mostrar a tela ao vivo e
      // assumir o controle nela. Reservar outra era a armadilha que
      // recusava (limite) e o takeover nunca acontecia.
      if (
        targetConversationId &&
        workspace?.live.some((session) => session.conversationId === targetConversationId)
      ) {
        setActiveConversationId(targetConversationId);
        const control = await fetch(
          `/api/computer/${encodeURIComponent(targetConversationId)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "takeover", botId: conversations.find((c) => c.id === targetConversationId)?.botId ?? undefined }),
          }
        );
        addToast(
          control.ok
            ? "Você assumiu o navegador ao vivo — toque, digite e role direto no site"
            : "Sessão viva em foco, mas o controle não foi confirmado",
          control.ok ? "success" : "warning",
          "Navegador"
        );
        await loadWorkspace();
        return;
      }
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
        setConversations((prev) => [{ id: conversationId, title: "Navegador", botId: null }, ...prev]);
        setTargetConversationId(conversationId);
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
        body: JSON.stringify({ action: "takeover", botId: conversations.find((c) => c.id === conversationId)?.botId ?? undefined }),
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
  }, [addToast, conversations, initialUrl, loadWorkspace, targetConversationId, workspace]);

  if (loading && !activeConversationId) {
    return (
      <div className="min-h-dvh flex items-center justify-center text-[var(--text-muted)] text-sm font-mono">
        Carregando navegador…
      </div>
    );
  }

  const provider = workspace?.provider;
  // Sem workspace carregado ainda não é "bloqueado": é carregando. Dizer
  // bloqueado/Gestão antes do quadro era o sintoma do "Abrir navegador".
  const blocked =
    workspace !== null &&
    (!provider?.configured || workspace?.persistence?.available === false);
  const quota = workspace?.quota;
  const quotaPct =
    quota && quota.unitsUsed !== null && quota.unitsBudget > 0
      ? Math.min(100, Math.round((quota.unitsUsed / quota.unitsBudget) * 100))
      : null;

  return (
    <div className="min-h-dvh flex flex-col bg-[var(--base)] text-[var(--text-primary)] pb-20 sm:pb-8">
      <Header userEmail={userEmail} onNotify={(msg, type) => addToast(msg, type)} />
      <main className="flex-1 mx-auto max-w-5xl w-full px-4 py-8 space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border)] pb-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Navegador</h1>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              Navegador hospedado real, com quadro da tela atualizado a cada 2 segundos. A sessão pertence a uma conversa.
            </p>
          </div>
          <div className="flex flex-col items-end gap-1">
            <button
              type="button"
              onClick={() => void refreshWorkspace()}
              disabled={refreshing}
              aria-busy={refreshing}
              className="min-h-11 rounded-xl border border-[var(--border)] px-4 py-2 text-xs text-[var(--text-secondary)] disabled:opacity-60"
            >
              {refreshing ? "Atualizando…" : "Atualizar estado"}
            </button>
            {refreshedAt ? (
              <span className="text-[11px] text-[var(--text-muted)]">
                atualizado às {refreshedAt}
              </span>
            ) : null}
          </div>
        </div>

        {workspaceError ? (
          <p className="rounded-xl border border-red-500/40 bg-red-500/5 px-4 py-3 text-xs text-red-400">
            {workspaceError}
          </p>
        ) : null}

        {!blocked && activeConversationId ? (
          <>
            <BrowserSessionWorkspace
              key={activeConversationId}
              conversationId={activeConversationId}
              botId={conversations.find((c) => c.id === activeConversationId)?.botId ?? null}
              selectedContextId={targetConversationId || null}
              onNotify={addToast}
              onClosed={() => void loadWorkspace()}
            />
            <SecureCredentialCard conversationId={activeConversationId} preferredBotId={conversations.find((c) => c.id === activeConversationId)?.botId ?? null} />
          </>
        ) : null}

        {!blocked && !activeConversationId && workspace && !loading ? (
          <p className="rounded-xl border border-amber-500/40 bg-amber-500/5 px-4 py-3 text-xs text-amber-200">
            Nenhuma sessão viva para esta conversa agora. Abra uma abaixo ou peça ao bot no
            chat — quando ele abrir o site, a tela ao vivo aparece aqui e na conversa.
          </p>
        ) : null}

        {workspace === null ? null : blocked ? (
          <section className="space-y-4 rounded-2xl border border-amber-500/40 bg-amber-500/5 p-6">
            <div>
              <h2 className="text-base font-semibold text-amber-300">Navegador bloqueado</h2>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                {workspace?.persistence?.available === false
                  ? workspace.persistence.message
                  : provider?.message ??
                    (workspace
                      ? "O provedor de navegador não está configurado no servidor."
                      : "Não foi possível consultar o estado do navegador — nada foi aberto.")}
              </p>
            </div>
            {provider ? (
              <div className="space-y-3">
                <p className="text-xs text-[var(--text-secondary)]">
                  <strong>Isto não é um campo para digitar.</strong> A chave do navegador
                  hospedado nunca é colada nesta tela — ela mora só no servidor. O Plutão
                  detecta automaticamente qual provedor está executável; abaixo, o que o
                  servidor enxerga de cada um:
                </p>
                <ul className="space-y-2">
                  {provider.detected.map((detected) => (
                    <li
                      key={detected.kind}
                      className="flex min-w-0 items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-xs text-[var(--text-secondary)]"
                    >
                      <span
                        aria-hidden
                        className={`h-2 w-2 shrink-0 rounded-full ${detected.configured ? "bg-[var(--success)]" : "bg-[var(--warning)]"}`}
                      />
                      <span className="min-w-0 flex-1 break-words">
                        <span className="font-medium text-[var(--text-primary)]">Navegador hospedado</span>
                        {" — "}
                        {detected.configured
                          ? "pronto para usar"
                          : detected.invalidEnvNames.length > 0
                            ? "configuração presente, mas em formato inválido no servidor"
                            : "configuração ainda não feita no servidor"}
                      </span>
                      <span
                        className={`shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium ${
                          detected.configured
                            ? "border-[var(--success)]/40 text-[var(--success)]"
                            : "border-[var(--border-strong)] text-[var(--text-muted)]"
                        }`}
                      >
                        {detected.configured ? "Ativo" : "Indisponível"}
                      </span>
                    </li>
                  ))}
                </ul>
                <ol className="list-decimal space-y-1 pl-5 text-xs text-[var(--text-secondary)]">
                  <li>
                    Caminho recomendado: conta gratuita no serviço de navegador
                    hospedado e a chave dele guardada nas configurações do servidor
                    (nunca nesta tela, nunca no chat).
                  </li>
                  <li>
                    Não precisa escolher nada aqui: o Plutão detecta sozinho o que
                    estiver pronto no servidor.
                  </li>
                  <li>
                    Depois de configurar no servidor, publique de novo para a
                    configuração valer em produção.
                  </li>
                </ol>
                <p className="text-xs text-[var(--text-muted)]">
                  As rodadas do Bot Loja (coleta 9h/14h/19h) rodam no GitHub Actions e{" "}
                  <strong>não precisam de chave nenhuma</strong> — esta configuração é só
                  para o navegador hospedado interativo. Nunca mande a chave no chat.
                </p>
              </div>
            ) : null}
            <div className="space-y-1 text-[11px] text-[var(--text-muted)]">
              <p>
                Navegador hospedado: {provider?.activeKind ? "pronto" : "ainda não configurado"}
              </p>
              {provider?.limits.notes.filter((note) => !/[A-Z][A-Z0-9_]{3,}/.test(note)).map((note) => (
                <p key={note}>· {note}</p>
              ))}
              <p>Depois da configuração no servidor e da nova publicação, esta tela passa a operar sozinha.</p>
              <p className="font-semibold text-[var(--text-secondary)]">
                Nenhuma sessão foi aberta e nada aqui é simulado.
              </p>
            </div>
          </section>
        ) : (
          <section className="space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6">
            <div className="border-b border-[var(--border)] pb-3">
              <h2 className="text-base font-semibold">
                {activeConversationId ? "Gestão da sessão" : "Abrir sessão"}
              </h2>
              <p className="mt-1 text-xs text-[var(--text-muted)]">
                Limite de{" "}
                {provider ? Math.round(provider.limits.maxSessionMs / 60000) : "—"} min por conexão ·{" "}
                {provider?.limits.maxConcurrentSessions ?? "—"} sessão simultânea.
              </p>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="space-y-1">
                <span className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                  Conversa (contexto da sessão)
                </span>
                <select
                  value={targetConversationId}
                  onChange={(e) => setTargetConversationId(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-sm"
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
                  className="w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-sm outline-none focus:border-[var(--selo)]"
                  placeholder="https://exemplo.com"
                />
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={opening}
                onClick={() => void openSession()}
                className="min-h-11 rounded-xl bg-[var(--selo)] px-4 py-2 text-xs font-semibold text-[var(--base)] disabled:opacity-50 cursor-pointer"
              >
                {opening ? "Abrindo…" : "Abrir navegador"}
              </button>
              {quotaPct !== null ? (
                <span className="text-[10px] font-mono text-[var(--text-muted)]">
                  uso do mês: {quotaPct}%
                </span>
              ) : null}
              {workspace?.persist.degraded ? (
                <span className="text-[10px] font-mono text-amber-400/90">
                  sincronização do estado reduzida no momento
                </span>
              ) : null}
            </div>
          </section>
        )}

        {workspace === null ? null : (
        <section className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6">
          <div className="border-b border-[var(--border)] pb-3">
            <h2 className="text-base font-semibold">Sessões</h2>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              Sessões abertas agora e o histórico recente.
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
                      {WORKSPACE_STATUS_LABELS[session.status] ?? session.status}
                    </p>
                    <p className="text-[11px] text-[var(--text-muted)]">
                      controle {session.controller === "human" ? "com você" : "com o agente"} · desde{" "}
                      {formatWhen(session.createdAt)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveConversationId(session.conversationId);
                      setTargetConversationId(session.conversationId);
                    }}
                    className="min-h-11 rounded-lg border border-[var(--border)] px-4 py-2 text-xs text-[var(--text-secondary)] cursor-pointer"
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
                    <span>{WORKSPACE_STATUS_LABELS[session.status] ?? session.status}</span>
                    <span>
                      {formatWhen(session.createdAt)} → {formatWhen(session.closedAt)}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </section>
        )}
      </main>
      
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
