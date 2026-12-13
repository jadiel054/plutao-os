"use client";

/**
 * Painel do Bot Loja (/bots/loja) — acompanhar E operar as rodadas.
 *
 * Lê o histórico persistido no Neon (`store_runs`, migration 0048) via
 * GET /api/bots/store/runs: rodada mais recente, top 5, roteiros completos
 * e histórico filtrável. Ações (não é só leitura):
 *  - rodar rodada manual (disparo imediato com token configurado, ou
 *    pedido na fila consumido pelo worker na próxima execução);
 *  - status por produto: aprovar/descartar na fila de execução, link de
 *    afiliado (individual ou em lote assistido: copiar URLs aprovadas,
 *    colar no gerador do ML com a etiqueta da rodada, colar os links de
 *    volta e distribuir), vídeo postado, roteiro usado — PATCH autenticado;
 *  - copiar roteiro e legenda pronta (#publi + preço datado).
 * Estados honestos: migration não aplicada, erro de leitura e histórico
 * vazio aparecem como são — nenhum dado inventado.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Header } from "@/components/Header";
import { MobileNav } from "@/components/MobileNav";
import { ToastContainer, type ToastMessage, type ToastType } from "@/components/Toast";
import { ApprovalsInbox } from "@/components/bots/store/ApprovalsInbox";
import { ChatTab } from "@/components/bots/store/ChatTab";
import { ComputerTab } from "@/components/bots/store/ComputerTab";
import { ConversionTab } from "@/components/bots/store/ConversionTab";
import { VaultTab } from "@/components/bots/store/VaultTab";
import {
  parseStorePublicationsBody,
  type StorePublicationsPayload,
} from "@/lib/bots/storePublicationView";
import {
  parseBotMandateBody,
  type BotMandatePayload,
} from "@/lib/bots/botMandateView";
import {
  EMPTY_STORE_RUN_ITEM_STATUS,
  approvedBatchEntries,
  distributeBatchLinks,
  filterStoreRuns,
  isReadyToAnnounce,
  parseStoreRunsBody,
  parseStoreRunsErrorBody,
  storeRunItemKey,
  storeRunSlotLabel,
  storeRunTag,
  type StoreRunFilter,
  type StoreRunItemStatus,
  type StoreRunRecord,
  type StoreRunSlotId,
  type StoreRunsClientError,
  type StoreRunsPayload,
} from "@/lib/bots/storeRunHistoryView";
import {
  STORE_VIDEO_STATE_LABELS,
  parseStoreVideosBody,
  storeVideoCandidates,
  type StoreVideoRecord,
  type StoreVideoState,
  type StoreVideosPayload,
} from "@/lib/bots/storeVideoView";

const SLOT_BUTTONS: Array<{ id: StoreRunSlotId; label: string }> = [
  { id: "triage", label: "Triagem" },
  { id: "ranking", label: "Ranking + roteiros" },
  { id: "closing", label: "Fechamento" },
];

type StoreTab = "fila" | "computador" | "chat" | "cofre" | "conversao";

const TAB_BUTTONS: Array<{ id: StoreTab; label: string }> = [
  { id: "fila", label: "Fila" },
  { id: "computador", label: "Computador" },
  { id: "chat", label: "Chat" },
  { id: "cofre", label: "Cofre" },
  { id: "conversao", label: "Conversão" },
];

function formatPrice(price: number): string {
  return price.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function formatWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatAge(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "";
  const m = Math.floor(ms / 60_000);
  if (m < 1) return "agora";
  if (m < 60) return `há ${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `há ${h}h ${m % 60}m`;
  return `há ${Math.floor(h / 24)}d`;
}

export default function BotLojaPanelPage() {
  const router = useRouter();
  const [userEmail, setUserEmail] = useState("");
  const [payload, setPayload] = useState<StoreRunsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<StoreRunsClientError | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filter, setFilter] = useState<StoreRunFilter>({
    slot: "all",
    status: "all",
    query: "",
    period: "all",
  });
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [linkDrafts, setLinkDrafts] = useState<Record<string, string>>({});
  const [batchDrafts, setBatchDrafts] = useState<Record<string, string>>({});
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [activeTab, setActiveTab] = useState<StoreTab>("fila");
  const [videosPayload, setVideosPayload] = useState<StoreVideosPayload | null>(null);
  const [publicationsPayload, setPublicationsPayload] =
    useState<StorePublicationsPayload | null>(null);
  const [mandatePayload, setMandatePayload] = useState<BotMandatePayload | null>(null);

  const addToast = useCallback((message: string, type: ToastType = "info", title?: string) => {
    setToasts((prev) => [...prev, { id: crypto.randomUUID(), message, type, title }]);
  }, []);
  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/bots/store/runs?limit=50", { cache: "no-store" });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        if (res.status === 401) {
          router.replace("/login");
          return;
        }
        setLoadError(parseStoreRunsErrorBody(res.status, body));
        return;
      }
      const parsed = parseStoreRunsBody(body);
      if (!parsed) {
        setLoadError({
          code: "UNEXPECTED",
          message: "Resposta inesperada do servidor ao ler as rodadas.",
          retryable: true,
          reference: null,
        });
        return;
      }
      setLoadError(null);
      setPayload(parsed);
      // Vídeos (F3): leitura best-effort junto das rodadas.
      try {
        const videosRes = await fetch("/api/bots/store/videos", { cache: "no-store" });
        if (videosRes.ok) {
          const videosBody = await videosRes.json().catch(() => null);
          setVideosPayload(parseStoreVideosBody(videosBody));
        }
      } catch {
        /* painel de rodadas não depende dos vídeos */
      }
      // Publicações + mandato (F4): evidência e prontidão, best-effort.
      try {
        const [publicationsRes, mandateRes] = await Promise.all([
          fetch("/api/bots/store/publications", { cache: "no-store" }),
          fetch("/api/bots/store/mandate", { cache: "no-store" }),
        ]);
        if (publicationsRes.ok) {
          setPublicationsPayload(
            parseStorePublicationsBody(await publicationsRes.json().catch(() => null))
          );
        }
        if (mandateRes.ok) {
          setMandatePayload(parseBotMandateBody(await mandateRes.json().catch(() => null)));
        }
      } catch {
        /* fila não depende da publicação */
      }
      setSelectedId((current) =>
        current && parsed.runs.some((run) => run.id === current)
          ? current
          : (parsed.runs[0]?.id ?? null)
      );
    } catch {
      setLoadError({
        code: "NETWORK_ERROR",
        message: "Sem resposta do servidor ao ler as rodadas.",
        retryable: true,
        reference: null,
      });
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    void (async () => {
      try {
        const me = await fetch("/api/auth/me", { cache: "no-store" });
        if (me.ok) {
          const meData = await me.json();
          setUserEmail(meData.user?.email ?? "");
        }
      } catch {
        /* o GET das rodadas decide o login */
      }
    })();
    void refresh();
    const id = setInterval(() => void refresh(), 30_000);
    return () => clearInterval(id);
  }, [refresh]);

  const filteredRuns = useMemo(
    () => (payload ? filterStoreRuns(payload.runs, filter) : []),
    [payload, filter]
  );
  const selectedRun: StoreRunRecord | null = useMemo(() => {
    if (!payload) return null;
    return payload.runs.find((run) => run.id === selectedId) ?? payload.runs[0] ?? null;
  }, [payload, selectedId]);

  const requestRun = useCallback(
    async (slot: StoreRunSlotId) => {
      setBusyAction(`request:${slot}`);
      try {
        const res = await fetch("/api/bots/store/requests", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ slot }),
        });
        const body = await res.json().catch(() => null);
        if (!res.ok) {
          const error = parseStoreRunsErrorBody(res.status, body);
          addToast(error.message, "error");
          return;
        }
        if (body?.mode === "dispatched") {
          addToast(
            `Rodada de ${storeRunSlotLabel(slot)} disparada — aparece no histórico em alguns minutos.`,
            "success"
          );
        } else {
          addToast(
            `Pedido registrado: ${storeRunSlotLabel(slot)} roda logo após a próxima rodada do worker (9h/14h/19h).`,
            "success"
          );
        }
        await refresh();
      } catch {
        addToast("Erro de rede ao pedir a rodada.", "error");
      } finally {
        setBusyAction(null);
      }
    },
    [addToast, refresh]
  );

  const patchItemStatus = useCallback(
    async (
      run: StoreRunRecord,
      key: string,
      patch: Partial<StoreRunItemStatus>,
      opts?: { silent?: boolean }
    ): Promise<boolean> => {
      // Otimista: aplica já, reverte se o servidor recusar.
      setPayload((current) => {
        if (!current) return current;
        return {
          ...current,
          runs: current.runs.map((candidate) => {
            if (candidate.id !== run.id) return candidate;
            const status = {
              ...(candidate.itemStatus[key] ?? EMPTY_STORE_RUN_ITEM_STATUS),
              ...patch,
            };
            return { ...candidate, itemStatus: { ...candidate.itemStatus, [key]: status } };
          }),
        };
      });
      try {
        const res = await fetch(`/api/bots/store/runs/${run.id}/items`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key, patch }),
        });
        const body = await res.json().catch(() => null);
        if (!res.ok) {
          const error = parseStoreRunsErrorBody(res.status, body);
          addToast(error.message, "error");
          await refresh();
          return false;
        }
        if (patch.affiliateLink !== undefined && !opts?.silent) {
          addToast("Link de afiliado salvo.", "success");
        }
        return true;
      } catch {
        addToast("Erro de rede ao salvar o status.", "error");
        await refresh();
        return false;
      }
    },
    [addToast, refresh]
  );

  const requestVideo = useCallback(
    async (run: StoreRunRecord, key: string) => {
      setBusyAction(`video:${run.id}:${key}`);
      try {
        const res = await fetch("/api/bots/store/videos", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ runId: run.id, itemKey: key }),
        });
        const body = await res.json().catch(() => null);
        if (!res.ok) {
          addToast(body?.message ?? "Não consegui pedir o vídeo.", "error");
          return;
        }
        addToast(
          "Vídeo na fila — o bot gera na próxima execução do worker (rodadas 9h/14h/19h ou rodada manual).",
          "success"
        );
        await refresh();
      } catch {
        addToast("Erro de rede ao pedir o vídeo.", "error");
      } finally {
        setBusyAction(null);
      }
    },
    [addToast, refresh]
  );

  const transitionVideo = useCallback(
    async (video: StoreVideoRecord, state: StoreVideoState) => {
      setBusyAction(`video-state:${video.id}`);
      try {
        const res = await fetch(`/api/bots/store/videos/${video.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ state }),
        });
        const body = await res.json().catch(() => null);
        if (!res.ok) {
          addToast(body?.message ?? "Não consegui atualizar o vídeo.", "error");
          return;
        }
        await refresh();
      } catch {
        addToast("Erro de rede ao atualizar o vídeo.", "error");
      } finally {
        setBusyAction(null);
      }
    },
    [addToast, refresh]
  );

  /**
   * Publicar Reel aprovado no Instagram (F4): mandato + cofre + Write
   * Gate no servidor. Recusa vem com o motivo (sem token, sem
   * declaração, teto do dia) — o toast mostra como resolver.
   */
  const publishVideo = useCallback(
    async (video: StoreVideoRecord) => {
      setBusyAction(`publish:${video.id}`);
      try {
        const res = await fetch(`/api/bots/store/videos/${video.id}/publish`, {
          method: "POST",
        });
        const body = await res.json().catch(() => null);
        if (!res.ok) {
          addToast(body?.message ?? "Não consegui publicar agora.", "error");
          await refresh();
          return;
        }
        addToast(body?.message ?? "Reel publicado no Instagram.", "success");
        await refresh();
      } catch {
        addToast("Erro de rede ao publicar — confira o estado antes de tentar de novo.", "error");
      } finally {
        setBusyAction(null);
      }
    },
    [addToast, refresh]
  );

  /**
   * Publicar Short aprovado no YouTube (F5): mandato + cofre + Write
   * Gate no servidor. Recusa vem com o motivo (sem credencial, sem
   * declaração, teto do dia) — o toast mostra como resolver.
   */
  const publishYoutube = useCallback(
    async (video: StoreVideoRecord) => {
      setBusyAction(`publish-youtube:${video.id}`);
      try {
        const res = await fetch(`/api/bots/store/videos/${video.id}/publish-youtube`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        });
        const body = await res.json().catch(() => null);
        if (!res.ok) {
          addToast(body?.message ?? "Não consegui publicar agora.", "error");
          await refresh();
          return;
        }
        addToast(body?.message ?? "Short publicado no YouTube.", "success");
        await refresh();
      } catch {
        addToast("Erro de rede ao publicar — confira o estado antes de tentar de novo.", "error");
      } finally {
        setBusyAction(null);
      }
    },
    [addToast, refresh]
  );

  const copyText = useCallback(
    async (text: string, successMessage: string) => {
      try {
        await navigator.clipboard.writeText(text);
        addToast(successMessage, "success");
      } catch {
        addToast("Não consegui copiar — selecione o texto manualmente.", "error");
      }
    },
    [addToast]
  );

  /**
   * Link em lote assistido (F1): os links colados do gerador do ML são
   * distribuídos entre os aprovados, por ordem, com validação de
   * quantidade/https antes de salvar qualquer um.
   */
  const distributeLinks = useCallback(
    async (run: StoreRunRecord) => {
      const pasted = batchDrafts[run.id] ?? "";
      const result = distributeBatchLinks(run, pasted);
      if (!result.ok) {
        addToast(result.error, "error");
        return;
      }
      setBusyAction(`batch:${run.id}`);
      let saved = 0;
      for (const update of result.updates) {
        const ok = await patchItemStatus(
          run,
          update.key,
          { affiliateLink: update.affiliateLink, tag: update.tag },
          { silent: true }
        );
        if (ok) saved += 1;
      }
      setBusyAction(null);
      if (saved === result.updates.length) {
        setBatchDrafts((current) => ({ ...current, [run.id]: "" }));
        addToast(
          `${saved} link(s) distribuído(s) — produtos aprovados com link estão prontos para anunciar.`,
          "success"
        );
      } else {
        addToast(
          `Só ${saved} de ${result.updates.length} link(s) salvaram — confira os produtos e tente de novo.`,
          "error"
        );
        await refresh();
      }
    },
    [addToast, batchDrafts, patchItemStatus, refresh]
  );

  const copyScript = useCallback(
    async (script: string) => {
      try {
        await navigator.clipboard.writeText(script);
        addToast("Roteiro copiado.", "success");
      } catch {
        addToast("Não consegui copiar — selecione o texto manualmente.", "error");
      }
    },
    [addToast]
  );

  if (loading && !payload) {
    return (
      <div className="min-h-dvh flex items-center justify-center text-[var(--text-muted)] text-sm font-mono">
        Carregando painel do Bot Loja…
      </div>
    );
  }

  const latest = payload?.runs[0] ?? null;

  return (
    <div className="min-h-dvh flex flex-col bg-[var(--base)] text-[var(--text-primary)] pb-20 sm:pb-8">
      <Header userEmail={userEmail} onNotify={(msg, type) => addToast(msg, type)} />
      <main className="flex-1 mx-auto max-w-4xl w-full px-4 py-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[var(--border)] pb-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Bot Loja</h1>
            <p className="text-xs text-[var(--text-muted)]">
              Rodadas de afiliado do Mercado Livre — acompanhar e operar
              {latest ? ` · última rodada ${formatAge(latest.createdAt)}` : ""}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void refresh()}
            className="px-3 py-1.5 rounded-xl border border-[var(--border)] text-xs font-medium cursor-pointer hover:border-[var(--selo)]/50 self-start sm:self-auto"
          >
            Atualizar
          </button>
        </div>

        <ApprovalsInbox />

        <nav
          aria-label="Abas do espaço do Bot Loja"
          className="flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {TAB_BUTTONS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              aria-pressed={activeTab === tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`min-h-12 shrink-0 whitespace-nowrap rounded-2xl border px-4 py-3 text-sm font-semibold cursor-pointer transition-colors sm:flex-1 ${
                activeTab === tab.id
                  ? "border-[var(--selo)] bg-[var(--selo)] text-[var(--base)]"
                  : "border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)] hover:border-[var(--selo)]/50 hover:text-[var(--text-primary)]"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </nav>

        {activeTab === "computador" && <ComputerTab />}
        {activeTab === "chat" && <ChatTab onOpenTab={setActiveTab} />}
        {activeTab === "cofre" && <VaultTab />}
        {activeTab === "conversao" && <ConversionTab />}

        {activeTab === "fila" && (
          <>
        {loadError && (
          <div className="rounded-2xl border border-red-500/40 bg-red-500/5 p-4 space-y-2">
            <p className="text-sm font-semibold text-red-200">{loadError.message}</p>
            <p className="text-[11px] font-mono text-[var(--text-muted)]">
              código: {loadError.code}
              {loadError.reference ? ` · ref: ${loadError.reference}` : ""}
            </p>
            <button
              type="button"
              onClick={() => void refresh()}
              className="rounded-lg border border-red-500/40 px-3 py-1 text-xs text-red-200 cursor-pointer"
            >
              Nova tentativa
            </button>
          </div>
        )}

        {payload && !payload.tableExists && !payload.readError && (
          <section className="rounded-2xl border border-amber-500/40 bg-amber-500/5 p-5 space-y-2">
            <h2 className="text-sm font-semibold text-amber-200">Painel ainda não ativado</h2>
            <p className="text-xs text-[var(--text-muted)] leading-relaxed">
              A tabela do histórico (migration 0048) ainda não foi aplicada no Neon. As rodadas
              seguem rodando nos horários (9h/14h/19h) e o resultado continua no artefato do
              GitHub Actions — assim que a migration for aplicada, cada rodada passa a aparecer
              aqui com top 5 e roteiros.
            </p>
          </section>
        )}

        {payload?.readError && (
          <section className="rounded-2xl border border-red-500/40 bg-red-500/5 p-5 space-y-2">
            <h2 className="text-sm font-semibold text-red-200">Erro ao ler o histórico</h2>
            <p className="text-xs text-[var(--text-muted)]">
              O banco não respondeu à leitura das rodadas. Tente atualizar em instantes.
            </p>
          </section>
        )}

        {payload?.tableExists && (
          <>
            <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-3">
              <div className="text-xs font-mono font-semibold text-[var(--text-muted)]">
                RODAR AGORA
              </div>
              <div className="flex flex-wrap gap-2">
                {SLOT_BUTTONS.map((slot) => (
                  <button
                    key={slot.id}
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void requestRun(slot.id)}
                    className="px-3 py-2 rounded-xl border border-[var(--selo)]/50 bg-[var(--selo)]/10 text-xs font-semibold text-[var(--selo)] hover:bg-[var(--selo)]/20 cursor-pointer disabled:opacity-50"
                  >
                    {busyAction === `request:${slot.id}` ? "Pedindo…" : `▶ ${slot.label}`}
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                {payload.dispatchConfigured
                  ? "Disparo imediato configurado: a rodada começa agora no worker e aparece no histórico em alguns minutos."
                  : "Sem token de disparo configurado: o pedido fica na fila e o worker roda o slot logo após a próxima rodada (9h/14h/19h). Para disparo imediato, configure PLUTAO_STORE_DISPATCH_TOKEN no ambiente do app."}
              </p>
              {payload.pendingRequests.length > 0 && (
                <ul className="space-y-1">
                  {payload.pendingRequests.map((request) => (
                    <li
                      key={request.id}
                      className="text-[11px] font-mono text-amber-300"
                    >
                      ⏳ {storeRunSlotLabel(request.slot)} na fila desde{" "}
                      {formatWhen(request.createdAt)}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {payload.runs.length === 0 ? (
              <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
                <p className="text-sm text-[var(--text-muted)]">
                  Nenhuma rodada registrada ainda. A próxima rodada (9h, 14h ou 19h) aparece aqui
                  com o top 5 e os roteiros — ou peça uma agora nos botões acima.
                </p>
              </section>
            ) : (
              <>
                <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-3">
                  <div className="text-xs font-mono font-semibold text-[var(--text-muted)]">
                    HISTÓRICO
                  </div>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="search"
                      value={filter.query}
                      onChange={(e) => setFilter({ ...filter, query: e.target.value })}
                      placeholder="Buscar produto…"
                      aria-label="Buscar produto no histórico"
                      className="flex-1 rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-sm placeholder:text-[var(--text-muted)] focus:border-[var(--selo)]/60 focus:outline-none"
                    />
                    <select
                      value={filter.slot}
                      onChange={(e) =>
                        setFilter({ ...filter, slot: e.target.value as StoreRunFilter["slot"] })
                      }
                      aria-label="Filtrar por rodada"
                      className="rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-sm"
                    >
                      <option value="all">Todas as rodadas</option>
                      <option value="triage">Triagem (9h)</option>
                      <option value="ranking">Ranking (14h)</option>
                      <option value="closing">Fechamento (19h)</option>
                    </select>
                    <select
                      value={filter.status}
                      onChange={(e) =>
                        setFilter({
                          ...filter,
                          status: e.target.value as StoreRunFilter["status"],
                        })
                      }
                      aria-label="Filtrar por resultado"
                      className="rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-sm"
                    >
                      <option value="all">OK e falhas</option>
                      <option value="ok">Só OK</option>
                      <option value="failed">Só falhas</option>
                    </select>
                    <select
                      value={filter.period}
                      onChange={(e) =>
                        setFilter({
                          ...filter,
                          period: e.target.value as StoreRunFilter["period"],
                        })
                      }
                      aria-label="Filtrar por período"
                      className="rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-sm"
                    >
                      <option value="all">Todo o período</option>
                      <option value="today">Hoje</option>
                      <option value="7d">Últimos 7 dias</option>
                      <option value="30d">Últimos 30 dias</option>
                    </select>
                  </div>
                  {filteredRuns.length === 0 ? (
                    <p className="text-xs text-[var(--text-muted)]">
                      Nenhuma rodada casa com esse filtro.
                    </p>
                  ) : (
                    <ul className="space-y-2">
                      {filteredRuns.map((run) => (
                        <li key={run.id}>
                          <button
                            type="button"
                            onClick={() => setSelectedId(run.id)}
                            className={`w-full text-left rounded-xl border p-3 cursor-pointer transition-colors ${
                              selectedRun?.id === run.id
                                ? "border-[var(--selo)]/60 bg-[var(--selo)]/10"
                                : "border-[var(--border)] bg-[var(--base)] hover:border-[var(--selo)]/40"
                            }`}
                          >
                            <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                              <span className="font-semibold">
                                {storeRunSlotLabel(run.slot)}
                              </span>
                              <span className="font-mono text-[var(--text-muted)]">
                                {formatWhen(run.createdAt)}
                              </span>
                              <span
                                className={
                                  run.ok ? "text-emerald-400 font-semibold" : "text-red-400 font-semibold"
                                }
                              >
                                {run.ok ? "OK" : "Falhou"}
                              </span>
                              <span className="font-mono text-[var(--text-muted)]">
                                coletados {run.collected} · top {run.ranked.length} · roteiros{" "}
                                {run.scripts.length}
                              </span>
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                {selectedRun && (
                  <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <h2 className="text-base font-bold">{storeRunSlotLabel(selectedRun.slot)}</h2>
                      <span className="text-xs font-mono text-[var(--text-muted)]">
                        {formatWhen(selectedRun.createdAt)} ({formatAge(selectedRun.createdAt)})
                      </span>
                      <span
                        className={
                          selectedRun.ok
                            ? "text-xs text-emerald-400 font-semibold"
                            : "text-xs text-red-400 font-semibold"
                        }
                      >
                        {selectedRun.ok ? "OK" : "Falhou"}
                      </span>
                    </div>

                    {!selectedRun.ok && selectedRun.error && (
                      <div className="rounded-xl border border-red-500/40 bg-red-500/5 p-3">
                        <p className="text-xs font-mono text-red-200 break-words">
                          {selectedRun.error}
                        </p>
                      </div>
                    )}

                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] font-mono text-[var(--text-muted)]">
                      <span>coletados: {selectedRun.collected}</span>
                      <span>chamadas ao modelo: {selectedRun.callsMade}</span>
                      {Object.entries(selectedRun.tokensUsed).map(([model, used]) => (
                        <span key={model}>
                          {model}: {used.toLocaleString("pt-BR")} tokens
                        </span>
                      ))}
                      {selectedRun.fellBack && <span className="text-amber-300">fallback 20B</span>}
                      {selectedRun.budgetExhausted && (
                        <span className="text-amber-300">orçamento esgotado</span>
                      )}
                      {selectedRun.browserSession && (
                        <span>
                          sessão do navegador:{" "}
                          {selectedRun.browserSession.restored ? "restaurada" : "nova"} /{" "}
                          {selectedRun.browserSession.persisted ? "salva" : "não salva"}
                        </span>
                      )}
                    </div>

                    {selectedRun.note && (
                      <p className="text-xs text-[var(--text-muted)] leading-relaxed whitespace-pre-wrap">
                        {selectedRun.note}
                      </p>
                    )}

                    {selectedRun.scriptFailures.length > 0 && (
                      <div className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-3">
                        <p className="text-xs text-amber-200">
                          Sem roteiro nesta rodada: {selectedRun.scriptFailures.join(" · ")}
                        </p>
                      </div>
                    )}

                    {selectedRun.ranked.length > 0 && (
                      <div className="space-y-3">
                        <h3 className="text-sm font-semibold">
                          {selectedRun.slot === "triage" ? "Top da triagem" : "Top 5"} (
                          {selectedRun.ranked.length})
                        </h3>
                        {(() => {
                          const batch = approvedBatchEntries(selectedRun);
                          const approvedCount = selectedRun.ranked.filter((item) => {
                            const status =
                              selectedRun.itemStatus[storeRunItemKey(item)] ??
                              EMPTY_STORE_RUN_ITEM_STATUS;
                            return status.executionState === "approved";
                          }).length;
                          const readyCount = selectedRun.ranked.filter((item) => {
                            const status =
                              selectedRun.itemStatus[storeRunItemKey(item)] ??
                              EMPTY_STORE_RUN_ITEM_STATUS;
                            return isReadyToAnnounce(status);
                          }).length;
                          return (
                            <div className="rounded-xl border border-[var(--selo)]/40 bg-[var(--selo)]/5 p-4 space-y-3">
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                                <h4 className="text-xs font-mono font-semibold">
                                  LOTE DE LINKS DE AFILIADO
                                </h4>
                                <span className="text-[11px] font-mono text-[var(--text-muted)]">
                                  etiqueta: {storeRunTag(selectedRun)}
                                </span>
                                <span className="text-[11px] font-mono text-[var(--text-muted)]">
                                  {approvedCount} aprovado(s) · {readyCount} pronto(s) para
                                  anunciar
                                </span>
                              </div>
                              <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                                Aprove os produtos abaixo, copie as URLs do lote, cole no gerador
                                de links do Mercado Livre usando a etiqueta acima, e cole os
                                links gerados de volta aqui — um por linha, na mesma ordem. O
                                painel distribui cada link para o seu produto.
                              </p>
                              {approvedCount > batch.length && (
                                <p className="text-[11px] text-amber-300">
                                  {approvedCount - batch.length} aprovado(s) sem URL não entram
                                  no lote (coleta sem link).
                                </p>
                              )}
                              <div className="flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  disabled={batch.length === 0}
                                  onClick={() =>
                                    void copyText(
                                      batch.map((entry) => entry.url).join("\n"),
                                      `${batch.length} URL(s) do lote copiada(s).`
                                    )
                                  }
                                  className="px-3 py-2 rounded-lg border border-[var(--selo)]/50 bg-[var(--selo)]/10 text-xs font-semibold text-[var(--selo)] cursor-pointer disabled:opacity-40"
                                >
                                  Copiar URLs do lote ({batch.length})
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void copyText(storeRunTag(selectedRun), "Etiqueta copiada.")
                                  }
                                  className="px-3 py-2 rounded-lg border border-[var(--border)] text-xs font-medium cursor-pointer"
                                >
                                  Copiar etiqueta
                                </button>
                              </div>
                              <textarea
                                value={batchDrafts[selectedRun.id] ?? ""}
                                onChange={(e) =>
                                  setBatchDrafts((current) => ({
                                    ...current,
                                    [selectedRun.id]: e.target.value,
                                  }))
                                }
                                rows={Math.max(3, batch.length)}
                                placeholder={
                                  batch.length > 0
                                    ? `Cole aqui os ${batch.length} links gerados, um por linha, na ordem das URLs copiadas…`
                                    : "Aprove ao menos um produto para montar o lote…"
                                }
                                aria-label="Links de afiliado gerados no portal do ML"
                                className="w-full rounded-lg border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-xs font-mono placeholder:text-[var(--text-muted)] focus:border-[var(--selo)]/60 focus:outline-none"
                              />
                              <button
                                type="button"
                                disabled={
                                  batch.length === 0 ||
                                  busyAction !== null ||
                                  !(batchDrafts[selectedRun.id] ?? "").trim()
                                }
                                onClick={() => void distributeLinks(selectedRun)}
                                className="px-3 py-2 rounded-lg border border-emerald-500/60 bg-emerald-500/10 text-xs font-semibold text-emerald-300 cursor-pointer disabled:opacity-40"
                              >
                                {busyAction === `batch:${selectedRun.id}`
                                  ? "Distribuindo…"
                                  : "Distribuir links para os produtos"}
                              </button>
                            </div>
                          );
                        })()}
                        <ol className="space-y-3">
                          {selectedRun.ranked.map((item, index) => {
                            const key = storeRunItemKey(item);
                            const status =
                              selectedRun.itemStatus[key] ?? EMPTY_STORE_RUN_ITEM_STATUS;
                            const draft = linkDrafts[`${selectedRun.id}:${key}`];
                            const linkValue = draft ?? status.affiliateLink;
                            const script = selectedRun.scripts.find(
                              (candidate) => candidate.product === item.title
                            );
                            const video = videosPayload?.videos.find(
                              (candidate) =>
                                candidate.runId === selectedRun.id &&
                                candidate.itemKey === key
                            );
                            const videoCandidate = storeVideoCandidates(selectedRun).find(
                              (candidate) => candidate.itemKey === key
                            );
                            return (
                              <li
                                key={`${key}-${index}`}
                                className="rounded-xl border border-[var(--border)] bg-[var(--base)] p-4 space-y-3"
                              >
                                <div className="flex items-start gap-3">
                                  {item.imageUrl && (
                                    // Foto do anúncio (mlstatic): img simples, sem
                                    // otimizador — domínio externo do ML.
                                    // eslint-disable-next-line @next/next/no-img-element
                                    <img
                                      src={item.imageUrl}
                                      alt=""
                                      loading="lazy"
                                      referrerPolicy="no-referrer"
                                      className="h-16 w-16 shrink-0 rounded-lg border border-[var(--border)] object-cover bg-[var(--surface)]"
                                    />
                                  )}
                                  <div className="min-w-0 flex-1">
                                    <p className="text-sm font-medium leading-snug">
                                      {index + 1}.{" "}
                                      {item.url ? (
                                        <a
                                          href={item.url}
                                          target="_blank"
                                          rel="noreferrer"
                                          className="underline decoration-[var(--selo)]/50 underline-offset-2 hover:text-[var(--selo)]"
                                        >
                                          {item.title}
                                        </a>
                                      ) : (
                                        item.title
                                      )}
                                    </p>
                                    <p className="text-[11px] font-mono text-[var(--text-muted)] mt-1">
                                      {formatPrice(item.price)}
                                      {item.previousPrice !== undefined && (
                                        <>
                                          {" "}
                                          <span className="line-through">
                                            {formatPrice(item.previousPrice)}
                                          </span>
                                        </>
                                      )}
                                      {item.discountPercent !== undefined && (
                                        <span className="text-emerald-400">
                                          {" "}
                                          -{item.discountPercent}%
                                        </span>
                                      )}
                                      {item.installments && (
                                        <>
                                          {" "}
                                          · {item.installments.count}x{" "}
                                          {formatPrice(item.installments.amount)}
                                          {item.installments.interestFree ? " sem juros" : ""}
                                        </>
                                      )}
                                      {item.sold !== undefined ? ` · ${item.sold} vendidos` : ""}
                                      {item.rating !== undefined ? ` · nota ${item.rating}` : ""}{" "}
                                      · score {item.score}
                                    </p>
                                    {item.sellerName && (
                                      <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                                        {item.sellerName}
                                        {item.sellerOfficialStore ? " · loja oficial" : ""}
                                      </p>
                                    )}
                                    {item.reasons.length > 0 && (
                                      <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                                        {item.reasons.join(" · ")}
                                      </p>
                                    )}
                                    {status.tag && (
                                      <p className="text-[11px] font-mono text-[var(--text-muted)] mt-0.5">
                                        etiqueta: {status.tag}
                                      </p>
                                    )}
                                  </div>
                                  {isReadyToAnnounce(status) ? (
                                    <span className="shrink-0 text-[10px] font-mono font-semibold text-emerald-300 border border-emerald-500/60 bg-emerald-500/10 rounded-lg px-2 py-1">
                                      PRONTO PARA ANUNCIAR
                                    </span>
                                  ) : status.executionState === "approved" ? (
                                    <span className="shrink-0 text-[10px] font-mono font-semibold text-[var(--selo)] border border-[var(--selo)]/50 rounded-lg px-2 py-1">
                                      APROVADO
                                    </span>
                                  ) : status.executionState === "rejected" ? (
                                    <span className="shrink-0 text-[10px] font-mono font-semibold text-red-300 border border-red-500/50 rounded-lg px-2 py-1">
                                      DESCARTADO
                                    </span>
                                  ) : null}
                                </div>

                                <div className="flex flex-wrap gap-2">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void patchItemStatus(selectedRun, key, {
                                        executionState:
                                          status.executionState === "approved"
                                            ? "pending"
                                            : "approved",
                                        chosen: status.executionState !== "approved",
                                      })
                                    }
                                    className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer ${
                                      status.executionState === "approved"
                                        ? "border-[var(--selo)]/60 bg-[var(--selo)]/15 text-[var(--selo)]"
                                        : "border-[var(--border)] text-[var(--text-muted)]"
                                    }`}
                                  >
                                    {status.executionState === "approved"
                                      ? "✓ Aprovado"
                                      : "Aprovar"}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void patchItemStatus(selectedRun, key, {
                                        executionState:
                                          status.executionState === "rejected"
                                            ? "pending"
                                            : "rejected",
                                        chosen: false,
                                      })
                                    }
                                    className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer ${
                                      status.executionState === "rejected"
                                        ? "border-red-500/60 bg-red-500/10 text-red-300"
                                        : "border-[var(--border)] text-[var(--text-muted)]"
                                    }`}
                                  >
                                    {status.executionState === "rejected"
                                      ? "✓ Descartado"
                                      : "Descartar"}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void patchItemStatus(selectedRun, key, {
                                        videoPosted: !status.videoPosted,
                                      })
                                    }
                                    className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer ${
                                      status.videoPosted
                                        ? "border-emerald-500/60 bg-emerald-500/10 text-emerald-300"
                                        : "border-[var(--border)] text-[var(--text-muted)]"
                                    }`}
                                  >
                                    {status.videoPosted ? "✓ Vídeo postado" : "Vídeo postado"}
                                  </button>
                                  {script && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void patchItemStatus(selectedRun, key, {
                                          scriptUsed: !status.scriptUsed,
                                        })
                                      }
                                      className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer ${
                                        status.scriptUsed
                                          ? "border-emerald-500/60 bg-emerald-500/10 text-emerald-300"
                                          : "border-[var(--border)] text-[var(--text-muted)]"
                                      }`}
                                    >
                                      {status.scriptUsed ? "✓ Roteiro usado" : "Roteiro usado"}
                                    </button>
                                  )}
                                </div>

                                <div className="flex flex-col sm:flex-row gap-2">
                                  <input
                                    type="url"
                                    value={linkValue}
                                    onChange={(e) =>
                                      setLinkDrafts((current) => ({
                                        ...current,
                                        [`${selectedRun.id}:${key}`]: e.target.value,
                                      }))
                                    }
                                    placeholder="Colar link de afiliado do portal do ML…"
                                    aria-label={`Link de afiliado de ${item.title}`}
                                    className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs placeholder:text-[var(--text-muted)] focus:border-[var(--selo)]/60 focus:outline-none"
                                  />
                                  <button
                                    type="button"
                                    disabled={linkValue.trim() === status.affiliateLink}
                                    onClick={() =>
                                      void patchItemStatus(selectedRun, key, {
                                        affiliateLink: linkValue.trim(),
                                      })
                                    }
                                    className="px-3 py-2 rounded-lg border border-[var(--selo)]/50 bg-[var(--selo)]/10 text-xs font-semibold text-[var(--selo)] cursor-pointer disabled:opacity-40"
                                  >
                                    Salvar link
                                  </button>
                                  {status.affiliateLink && (
                                    <a
                                      href={status.affiliateLink}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="px-3 py-2 rounded-lg border border-[var(--border)] text-xs font-medium text-center"
                                    >
                                      Abrir link
                                    </a>
                                  )}
                                </div>

                                <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2">
                                  <p className="text-[11px] font-mono font-semibold text-[var(--text-muted)]">
                                    VÍDEO (FORMATO PROVADOR · MOTOR TEMPLATE)
                                  </p>
                                  {videosPayload && !videosPayload.tableExists ? (
                                    <p className="text-[11px] text-amber-300">
                                      Vídeos ainda não ativados (migration 0050 aguardando
                                      aplicação).
                                    </p>
                                  ) : video ? (
                                    <>
                                      <p className="text-xs">
                                        {STORE_VIDEO_STATE_LABELS[video.state]}
                                        {video.durationSec
                                          ? ` · ${video.durationSec}s`
                                          : ""}
                                        {video.voice ? ` · voz ${video.voice}` : ""}
                                      </p>
                                      {video.state === "failed" && video.error && (
                                        <p className="text-[11px] text-red-300">{video.error}</p>
                                      )}
                                      {video.videoUrl && (
                                        <video
                                          src={video.videoUrl}
                                          controls
                                          playsInline
                                          preload="metadata"
                                          className="w-full max-w-[280px] rounded-lg border border-[var(--border)]"
                                        />
                                      )}
                                      <div className="flex flex-wrap gap-2">
                                        {video.videoUrl && (
                                          <a
                                            href={video.videoUrl}
                                            download
                                            className="px-3 py-1.5 rounded-lg border border-[var(--border)] text-xs font-medium"
                                          >
                                            Baixar MP4
                                          </a>
                                        )}
                                        {video.state === "generated" && (
                                          <>
                                            <button
                                              type="button"
                                              disabled={busyAction === `video-state:${video.id}`}
                                              onClick={() =>
                                                void transitionVideo(video, "approved")
                                              }
                                              className="px-3 py-1.5 rounded-lg border border-emerald-500/60 bg-emerald-500/10 text-xs font-semibold text-emerald-300 cursor-pointer disabled:opacity-40"
                                            >
                                              Aprovar vídeo
                                            </button>
                                            <button
                                              type="button"
                                              disabled={busyAction === `video-state:${video.id}`}
                                              onClick={() =>
                                                void transitionVideo(video, "rejected")
                                              }
                                              className="px-3 py-1.5 rounded-lg border border-red-500/50 text-xs font-medium text-red-300 cursor-pointer disabled:opacity-40"
                                            >
                                              Descartar vídeo
                                            </button>
                                          </>
                                        )}
                                        {(video.state === "failed" ||
                                          video.state === "rejected") && (
                                          <button
                                            type="button"
                                            disabled={busyAction === `video:${selectedRun.id}:${key}`}
                                            onClick={() => void requestVideo(selectedRun, key)}
                                            className="px-3 py-1.5 rounded-lg border border-[var(--selo)]/50 bg-[var(--selo)]/10 text-xs font-semibold text-[var(--selo)] cursor-pointer disabled:opacity-40"
                                          >
                                            Gerar de novo
                                          </button>
                                        )}
                                      </div>
                                      {video.state === "approved" && (
                                        <div className="rounded-lg border border-[var(--border)] p-2 space-y-2">
                                          <p className="text-[11px] font-mono font-semibold text-[var(--text-muted)]">
                                            PUBLICAÇÃO INSTAGRAM
                                          </p>
                                          {(() => {
                                            const publication =
                                              publicationsPayload?.publications.find(
                                                (entry) =>
                                                  entry.videoId === video.id &&
                                                  entry.channel === "instagram"
                                              ) ?? null;
                                            if (publication?.state === "published") {
                                              return (
                                                <p className="text-xs text-emerald-300">
                                                  ✓ Publicado
                                                  {publication.publishedAt
                                                    ? ` em ${formatWhen(publication.publishedAt)}`
                                                    : ""}
                                                  {publication.permalink ? (
                                                    <>
                                                      {" · "}
                                                      <a
                                                        href={publication.permalink}
                                                        target="_blank"
                                                        rel="noreferrer"
                                                        className="underline"
                                                      >
                                                        Ver Reel
                                                      </a>
                                                    </>
                                                  ) : (
                                                    ""
                                                  )}
                                                </p>
                                              );
                                            }
                                            const missing: string[] = [];
                                            if (publicationsPayload && !publicationsPayload.tableExists) {
                                              missing.push("publicação ainda não ativada (migration 0051)");
                                            } else {
                                              if (!mandatePayload?.hasInstagramCredential)
                                                missing.push("token do Meta no cofre");
                                              if (!mandatePayload?.mandate)
                                                missing.push("mandato de publicação");
                                              else if (
                                                !mandatePayload.mandate.constraints.declaredAccount
                                              )
                                                missing.push("conta declarada no ML");
                                              else if (
                                                mandatePayload.publishedToday >=
                                                mandatePayload.mandate.constraints.maxPerDay
                                              )
                                                missing.push("teto do dia atingido");
                                            }
                                            return (
                                              <>
                                                {publication?.state === "publishing" && (
                                                  <p className="text-xs text-amber-300">
                                                    Instagram processando — clique Publicar de novo
                                                    para concluir (não duplica).
                                                  </p>
                                                )}
                                                {publication?.state === "failed" &&
                                                  publication.error && (
                                                    <p className="text-xs text-red-300">
                                                      Última tentativa falhou: {publication.error}
                                                    </p>
                                                  )}
                                                {missing.length > 0 ? (
                                                  <p className="text-xs text-[var(--text-muted)]">
                                                    Falta: {missing.join(", ")}.{" "}
                                                    <button
                                                      type="button"
                                                      onClick={() => setActiveTab("cofre")}
                                                      className="underline font-semibold cursor-pointer"
                                                    >
                                                      Abrir aba Cofre
                                                    </button>
                                                  </p>
                                                ) : (
                                                  <button
                                                    type="button"
                                                    disabled={
                                                      busyAction === `publish:${video.id}`
                                                    }
                                                    onClick={() => void publishVideo(video)}
                                                    className="px-3 py-2 rounded-lg border border-[var(--selo)]/50 bg-[var(--selo)]/10 text-xs font-semibold text-[var(--selo)] cursor-pointer disabled:opacity-40"
                                                  >
                                                    {busyAction === `publish:${video.id}`
                                                      ? "Publicando…"
                                                      : publication?.state === "publishing"
                                                        ? "Concluir publicação"
                                                        : "Publicar no Instagram"}
                                                  </button>
                                                )}
                                              </>
                                            );
                                          })()}
                                        </div>
                                      )}
                                      {video.state === "approved" && (
                                        <div className="rounded-lg border border-[var(--border)] p-2 space-y-2">
                                          <p className="text-[11px] font-mono font-semibold text-[var(--text-muted)]">
                                            PUBLICAÇÃO YOUTUBE
                                          </p>
                                          {(() => {
                                            const publication =
                                              publicationsPayload?.publications.find(
                                                (entry) =>
                                                  entry.videoId === video.id &&
                                                  entry.channel === "youtube"
                                              ) ?? null;
                                            if (publication?.state === "published") {
                                              return (
                                                <p className="text-xs text-emerald-300">
                                                  ✓ Publicado
                                                  {publication.publishedAt
                                                    ? ` em ${formatWhen(publication.publishedAt)}`
                                                    : ""}
                                                  {publication.permalink ? (
                                                    <>
                                                      {" · "}
                                                      <a
                                                        href={publication.permalink}
                                                        target="_blank"
                                                        rel="noreferrer"
                                                        className="underline"
                                                      >
                                                        Ver Short
                                                      </a>
                                                    </>
                                                  ) : (
                                                    ""
                                                  )}
                                                </p>
                                              );
                                            }
                                            const missing: string[] = [];
                                            if (publicationsPayload && !publicationsPayload.tableExists) {
                                              missing.push("publicação ainda não ativada (migration 0051)");
                                            } else {
                                              if (!mandatePayload?.hasYoutubeCredential)
                                                missing.push("credencial do YouTube no cofre");
                                              if (!mandatePayload?.youtubeMandate)
                                                missing.push("mandato de publicação");
                                              else if (
                                                !mandatePayload.youtubeMandate.constraints.declaredAccount
                                              )
                                                missing.push("canal declarado no ML");
                                              else if (
                                                mandatePayload.youtubePublishedToday >=
                                                mandatePayload.youtubeMandate.constraints.maxPerDay
                                              )
                                                missing.push("teto do dia atingido");
                                            }
                                            return (
                                              <>
                                                {publication?.state === "publishing" && (
                                                  <p className="text-xs text-amber-300">
                                                    Upload incompleto — clique Publicar de novo
                                                    para continuar de onde parou (não duplica).
                                                  </p>
                                                )}
                                                {publication?.state === "failed" &&
                                                  publication.error && (
                                                    <p className="text-xs text-red-300">
                                                      Última tentativa falhou: {publication.error}
                                                    </p>
                                                  )}
                                                {missing.length > 0 ? (
                                                  <p className="text-xs text-[var(--text-muted)]">
                                                    Falta: {missing.join(", ")}.{" "}
                                                    <button
                                                      type="button"
                                                      onClick={() => setActiveTab("cofre")}
                                                      className="underline font-semibold cursor-pointer"
                                                    >
                                                      Abrir aba Cofre
                                                    </button>
                                                  </p>
                                                ) : (
                                                  <button
                                                    type="button"
                                                    disabled={
                                                      busyAction === `publish-youtube:${video.id}`
                                                    }
                                                    onClick={() => void publishYoutube(video)}
                                                    className="px-3 py-2 rounded-lg border border-[var(--selo)]/50 bg-[var(--selo)]/10 text-xs font-semibold text-[var(--selo)] cursor-pointer disabled:opacity-40"
                                                  >
                                                    {busyAction === `publish-youtube:${video.id}`
                                                      ? "Publicando…"
                                                      : publication?.state === "publishing"
                                                        ? "Concluir publicação"
                                                        : "Publicar no YouTube"}
                                                  </button>
                                                )}
                                              </>
                                            );
                                          })()}
                                        </div>
                                      )}
                                    </>
                                  ) : videoCandidate?.eligible ? (
                                    <button
                                      type="button"
                                      disabled={busyAction === `video:${selectedRun.id}:${key}`}
                                      onClick={() => void requestVideo(selectedRun, key)}
                                      className="px-3 py-2 rounded-lg border border-[var(--selo)]/50 bg-[var(--selo)]/10 text-xs font-semibold text-[var(--selo)] cursor-pointer disabled:opacity-40"
                                    >
                                      Gerar vídeo
                                    </button>
                                  ) : (
                                    <p className="text-[11px] text-[var(--text-muted)]">
                                      {videoCandidate?.reason ??
                                        "Aprove o produto e cole o link para gerar o vídeo."}
                                    </p>
                                  )}
                                </div>

                                {script && (
                                  <details className="rounded-lg border border-[var(--border)] bg-[var(--surface)]">
                                    <summary className="px-3 py-2 text-xs font-semibold cursor-pointer">
                                      Roteiro ({script.script.length.toLocaleString("pt-BR")}{" "}
                                      caracteres)
                                      {status.scriptUsed ? " · usado" : ""}
                                    </summary>
                                    <div className="px-3 pb-3 space-y-2">
                                      <pre className="whitespace-pre-wrap text-xs leading-relaxed text-[var(--text-primary)] font-sans">
                                        {script.script}
                                      </pre>
                                      <button
                                        type="button"
                                        onClick={() => void copyScript(script.script)}
                                        className="px-3 py-1.5 rounded-lg border border-[var(--border)] text-xs font-medium cursor-pointer hover:border-[var(--selo)]/50"
                                      >
                                        Copiar roteiro
                                      </button>
                                      {script.caption ? (
                                        <div className="rounded-lg border border-[var(--border)] bg-[var(--base)] p-3 space-y-2">
                                          <p className="text-[11px] font-mono font-semibold text-[var(--text-muted)]">
                                            LEGENDA PRONTA
                                          </p>
                                          <pre className="whitespace-pre-wrap text-xs leading-relaxed font-sans">
                                            {script.caption}
                                          </pre>
                                          <button
                                            type="button"
                                            onClick={() =>
                                              void copyText(script.caption!, "Legenda copiada.")
                                            }
                                            className="px-3 py-1.5 rounded-lg border border-[var(--border)] text-xs font-medium cursor-pointer hover:border-[var(--selo)]/50"
                                          >
                                            Copiar legenda
                                          </button>
                                        </div>
                                      ) : (
                                        <p className="text-[11px] text-amber-300">
                                          Sem legenda nesta rodada (roteiro antigo ou o modelo não
                                          devolveu a legenda).
                                        </p>
                                      )}
                                    </div>
                                  </details>
                                )}
                              </li>
                            );
                          })}
                        </ol>
                      </div>
                    )}

                    {selectedRun.scripts.length > 0 &&
                      selectedRun.ranked.length === 0 && (
                        <div className="space-y-2">
                          <h3 className="text-sm font-semibold">Roteiros</h3>
                          {selectedRun.scripts.map((script) => (
                            <details
                              key={script.product}
                              className="rounded-lg border border-[var(--border)] bg-[var(--base)]"
                            >
                              <summary className="px-3 py-2 text-xs font-semibold cursor-pointer">
                                {script.product}
                              </summary>
                              <div className="px-3 pb-3 space-y-2">
                                <pre className="whitespace-pre-wrap text-xs leading-relaxed font-sans">
                                  {script.script}
                                </pre>
                                <button
                                  type="button"
                                  onClick={() => void copyScript(script.script)}
                                  className="px-3 py-1.5 rounded-lg border border-[var(--border)] text-xs font-medium cursor-pointer"
                                >
                                  Copiar roteiro
                                </button>
                              </div>
                            </details>
                          ))}
                        </div>
                      )}

                    {selectedRun.diagnostics.length > 0 && (
                      <div className="space-y-1">
                        <h3 className="text-xs font-mono font-semibold text-[var(--text-muted)]">
                          COLETA POR NICHO
                        </h3>
                        <ul className="space-y-1">
                          {selectedRun.diagnostics.map((diagnostic, index) => (
                            <li
                              key={`${diagnostic.niche}-${index}`}
                              className="text-[11px] font-mono text-[var(--text-muted)]"
                            >
                              {diagnostic.niche}
                              {diagnostic.source ? ` · via ${diagnostic.source}` : ""}
                              {diagnostic.scraperTotalCount !== undefined
                                ? ` · ${diagnostic.scraperTotalCount.toLocaleString("pt-BR")} no ML`
                                : ""}
                              {diagnostic.priceMatches !== undefined
                                ? ` · ${diagnostic.priceMatches} com preço`
                                : ""}
                              {diagnostic.blockedByWall ? " · parede de verificação" : ""}
                              {diagnostic.error ? ` · erro: ${diagnostic.error}` : ""}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </section>
                )}
              </>
            )}
          </>
        )}
          </>
        )}
      </main>
      <MobileNav />
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
