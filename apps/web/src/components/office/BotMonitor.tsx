"use client";
/**
 * Monitor do computador do bot (Escritório Digital, frente 0040).
 *
 * Tela grande na sala que mostra o TRABALHO REAL:
 *  - sessão de computador REAL da conversa do bot (mesma infraestrutura do
 *    Chat: control plane em `computer_sessions`, stream SSE de tela) —
 *    reutiliza `RealComputerView`, nada de vídeo decorativo;
 *  - missão em execução com objetivo, papel da delegação e estado do runtime;
 *  - estados honestos: inicializando / em execução / ocioso / desconectado /
 *    erro / sessão em outra conversa — nunca uma tela falsa de atividade.
 *
 * Isolamento: os dados vêm de `/api/bots/[id]/monitor`, que só responde para
 * o dono do bot e consulta a sessão SEMPRE com o userId da sessão.
 */

import { useCallback, useEffect, useState } from "react";
import { fetchJson, type BotDetail } from "@/lib/bots/client";
import { RealComputerView } from "@/components/RealComputerView";

type MonitorData = {
  bot: { id: string; name: string; isArchived: boolean };
  chat: { id: string; title: string; updatedAt: string | null } | null;
  computer: {
    status: string;
    controller: "agent" | "human";
    sessionId: string | null;
    activeElsewhere: boolean;
    unitsUsed: number;
    unitsBudget: number;
    error: string | null;
    persist: { mode: string; degraded: boolean };
    streamUrl: string | null;
    sessionUrl: string;
  } | null;
  sessionError: string | null;
  mission: {
    id: string;
    objective: string;
    currentState: string;
    delegationRole: string | null;
    parentMissionId: string | null;
    updatedAt: string | null;
  } | null;
};

const MISSION_STATE_LABEL: Record<string, string> = {
  RUNNING: "em execução",
  EXECUTING: "em execução",
  IN_PROGRESS: "em execução",
  PLANNING: "planejando",
  UNDERSTANDING: "entendendo o pedido",
  VERIFYING: "verificando resultado",
  CORRECTING: "corrigindo",
  BLOCKED: "bloqueada",
  COMPLETED: "concluída",
  FAILED: "falhou",
  CANCELLED: "cancelada",
  INCONCLUSIVE: "inconclusiva",
  CREATED: "criada",
};

function stateLabel(state: string): string {
  return MISSION_STATE_LABEL[state.toUpperCase()] ?? state.toLowerCase();
}

export function BotMonitor({ bot }: { bot: Pick<BotDetail, "id" | "name"> }) {
  const [data, setData] = useState<MonitorData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  /** Recarrega o monitor depois de ações na sessão. */
  const [refreshTick, setRefreshTick] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await fetchJson<MonitorData>(`/api/bots/${bot.id}/monitor`);
      setData(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao carregar o monitor.");
    } finally {
      setLoading(false);
    }
  }, [bot.id]);

  useEffect(() => {
    void load();
  }, [load, refreshTick]);

  // Enquete leve: o monitor reflete o estado real sem recarregar a página.
  useEffect(() => {
    const interval = setInterval(() => void load(), 15_000);
    return () => clearInterval(interval);
  }, [load]);

  async function startSession() {
    if (!data?.chat) return;
    setBusy(true);
    setNotice(null);
    try {
      await fetchJson(`/api/computer/${encodeURIComponent(data.chat.id)}/session`, {
        method: "POST",
      });
      setNotice("Sessão inicializando — aguarde o primeiro quadro de tela.");
      setRefreshTick((tick) => tick + 1);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Falha ao iniciar a sessão.");
    } finally {
      setBusy(false);
    }
  }

  async function stopSession() {
    if (!data?.chat) return;
    if (!window.confirm("Encerrar a sessão de computador deste bot?")) return;
    setBusy(true);
    setNotice(null);
    try {
      await fetchJson(`/api/computer/${encodeURIComponent(data.chat.id)}/session`, { method: "DELETE" });
      setNotice("Sessão encerrada.");
      setRefreshTick((tick) => tick + 1);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Falha ao encerrar a sessão.");
    } finally {
      setBusy(false);
    }
  }

  async function createChat() {
    setBusy(true);
    setNotice(null);
    try {
      await fetchJson("/api/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ botId: bot.id }),
      });
      setNotice("Sala de chat criada para este bot.");
      setRefreshTick((tick) => tick + 1);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Falha ao criar a conversa do bot.");
    } finally {
      setBusy(false);
    }
  }

  const live = data?.computer && (data.computer.status === "ready" || data.computer.status === "reconnecting");

  return (
    <section
      className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4"
      data-testid="bot-monitor"
      aria-label={`Computador de ${bot.name}`}
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
            Computador do bot
          </span>
          {data?.computer ? (
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                live
                  ? "bg-emerald-500/15 text-emerald-400"
                  : data.computer.status === "creating"
                    ? "bg-amber-500/15 text-amber-400"
                    : data.computer.error || data.sessionError
                      ? "bg-red-500/15 text-red-400"
                      : "bg-[var(--selo)]/10 text-[var(--text-secondary)]"
              }`}
              data-testid="monitor-session-status"
            >
              {live
                ? data.computer.status === "reconnecting"
                  ? "reconectando"
                  : "conectado"
                : data.computer.status === "creating"
                  ? "inicializando"
                  : data.computer.activeElsewhere
                    ? "sessão em outra conversa"
                    : data.sessionError
                      ? "falha ao consultar"
                      : "sem sessão ativa"}
            </span>
          ) : null}
        </div>
        {data?.chat ? (
          <div className="flex gap-2">
            {live || data.computer?.status === "creating" ? (
              <button
                type="button"
                onClick={stopSession}
                disabled={busy}
                data-testid="monitor-session-stop"
                className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-xs text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
              >
                {busy ? "Encerrando…" : "Encerrar sessão"}
              </button>
            ) : (
              <button
                type="button"
                onClick={startSession}
                disabled={busy || Boolean(data.computer?.activeElsewhere)}
                data-testid="monitor-session-start"
                title={
                  data.computer?.activeElsewhere
                    ? "Já existe uma sessão de computador ativa em outra conversa desta conta (limite atual da infraestrutura)."
                    : undefined
                }
                className="rounded-lg bg-[var(--selo)] px-2.5 py-1 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
              >
                {busy ? "Ligando…" : data.computer?.activeElsewhere ? "Sessão em outra conversa" : "Ligar computador"}
              </button>
            )}
          </div>
        ) : null}
      </header>

      <div className="mt-3">
        {loading && !data ? (
          <div className="flex h-64 items-center justify-center rounded-xl border border-[var(--border)] text-sm text-[var(--text-secondary)]">
            Carregando monitor…
          </div>
        ) : error ? (
          <div className="flex h-64 flex-col items-center justify-center gap-3 rounded-xl border border-[var(--border)] text-sm text-[var(--text-secondary)]">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => void load()}
              className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs hover:border-[var(--selo)] cursor-pointer"
            >
              Tentar novamente
            </button>
          </div>
        ) : !data?.chat ? (
          <div className="flex h-64 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-[var(--border)] text-center text-sm text-[var(--text-secondary)]">
            <span>
              Este bot ainda não tem sala de chat — a sessão de computador pertence a uma conversa.
            </span>
            <button
              type="button"
              onClick={createChat}
              disabled={busy}
              data-testid="monitor-create-chat"
              className="rounded-lg bg-[var(--selo)] px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
            >
              {busy ? "Criando…" : "Criar conversa do bot"}
            </button>
          </div>
        ) : live && data.chat ? (
          <div className="overflow-hidden rounded-xl border border-[var(--border)]">
            <RealComputerView conversationId={data.chat.id} controller={data.computer?.controller ?? "agent"} />
          </div>
        ) : (
          <div className="flex h-64 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--border)] text-center text-sm text-[var(--text-secondary)]">
            <span className="text-2xl" aria-hidden>
              🖥️
            </span>
            <span>
              {data.computer?.status === "creating"
                ? "Sessão inicializando…"
                : data.computer?.activeElsewhere
                  ? "Há uma sessão de computador ativa em outra conversa da sua conta — encerre-a lá para usar aqui."
                  : data.sessionError
                    ? "Falha temporária ao consultar a sessão. Tente novamente."
                    : data.bot.isArchived
                      ? "Bot arquivado: o computador permanece desligado."
                      : "Computador ocioso — nenhuma sessão ativa. Nada está sendo executado agora."}
            </span>
            {data.computer?.error ? (
              <span className="text-xs text-red-400">Erro da sessão: {data.computer.error}</span>
            ) : null}
            {!data.computer?.activeElsewhere && !data.bot.isArchived && !data.sessionError ? (
              <button
                type="button"
                onClick={startSession}
                disabled={busy}
                className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs hover:border-[var(--selo)] disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
              >
                {busy ? "Ligando…" : "Ligar computador"}
              </button>
            ) : null}
          </div>
        )}
      </div>

      {notice ? (
        <p className="mt-2 text-xs text-[var(--text-secondary)]" role="status">
          {notice}
        </p>
      ) : null}

      {/* Missão corrente — estado real do runtime durável, nunca decorativo. */}
      <div className="mt-3 rounded-xl border border-[var(--border)] bg-black/20 p-3 text-xs">
        {data?.mission ? (
          <div className="space-y-1" data-testid="monitor-mission">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-[var(--text-primary)]">
                Missão em andamento: {data.mission.objective.slice(0, 140)}
              </span>
              <span className="rounded-full bg-[var(--selo)]/10 px-2 py-0.5 text-[11px] text-[var(--selo)]">
                {stateLabel(data.mission.currentState)}
              </span>
              {data.mission.delegationRole ? (
                <span className="rounded-full bg-[var(--selo)]/10 px-2 py-0.5 text-[11px] text-[var(--selo)]">
                  papel: {data.mission.delegationRole}
                </span>
              ) : null}
              {data.mission.parentMissionId ? (
                <span className="text-[11px] text-[var(--text-secondary)]">delegada por outra missão</span>
              ) : null}
            </div>
          </div>
        ) : (
          <span className="text-[var(--text-secondary)]" data-testid="monitor-mission-empty">
            Nenhuma missão em execução para este bot agora.
          </span>
        )}
      </div>
    </section>
  );
}
