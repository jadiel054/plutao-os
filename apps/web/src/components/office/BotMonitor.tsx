"use client";
/**
 * Monitor do computador do bot (Escritório Digital).
 *
 * Tela grande na sala que mostra o TRABALHO REAL:
 *  - sessão de computador REAL identificada PELO BOT (0041:
 *    `computer_sessions.bot_id`, exclusividade por usuário+bot no
 *    PostgreSQL — bots diferentes da equipe trabalham em paralelo),
 *    mesma infraestrutura do Chat: control plane durável + stream SSE de
 *    tela via `RealComputerView`, nada de vídeo decorativo;
 *  - missão em execução com objetivo, papel da delegação, missões-filhas e
 *    estado do runtime;
 *  - estados honestos: conectado / inicializando / ocioso / desconectado /
 *    erro / falha de consulta — nunca uma tela falsa de atividade.
 *
 * Isolamento: os dados vêm de `/api/bots/[id]/monitor` e as ações de sessão
 * de `/api/bots/[id]/computer`, que só respondem para o dono do bot e
 * consultam/reservam a sessão SEMPRE com o userId da sessão + botId.
 */

import { useCallback, useEffect, useState } from "react";
import { fetchJson, type BotDetail } from "@/lib/bots/client";
import {
  computerSessionPhase,
  deriveComputerPresence,
  plainComputerError,
  presenceObjectiveLabel,
  runOriginLabel,
} from "@/lib/computer/sessionPhase";
import { humanizeActivityText, humanizeStateLabel } from "@/lib/chat/humanizeActivity";
import { usePendingGate } from "@/components/chat/usePendingGate";
import { RealComputerView } from "@/components/RealComputerView";

type MonitorData = {
  bot: { id: string; name: string; isArchived: boolean };
  chat: { id: string; title: string; updatedAt: string | null } | null;
  computer: {
    status: string;
    controller: "agent" | "human";
    sessionId: string | null;
    conversationId: string | null;
    botId: string | null;
    activeElsewhere: boolean;
    unitsUsed: number;
    unitsBudget: number;
    error: string | null;
    persist: { mode: string; degraded: boolean };
    streamUrl: string | null;
    sessionUrl: string | null;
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
  childMissions?: Array<{
    id: string;
    objective: string;
    currentState: string;
    delegationRole: string | null;
  }>;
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
  return MISSION_STATE_LABEL[state.toUpperCase()] ?? humanizeStateLabel(state);
}

/** Campos aditivos do DTO do gate (presença/origem; card ignora). */
type GateDtoExtra = {
  source?: "conversation" | "bot" | null;
  hasStepAfterGateClose?: boolean | null;
};

export function BotMonitor({
  bot,
  executing,
}: {
  bot: Pick<BotDetail, "id" | "name">;
  /** Execução conhecida fora do run (turno local da sala). */
  executing?: boolean;
}) {
  const [data, setData] = useState<MonitorData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmingStop, setConfirmingStop] = useState(false);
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

  // Enquete: rápida enquanto a sessão muda de estado (inicializando/
  // ao vivo/reconectando), leve quando desligado.
  const sessionActive =
    data?.computer?.status === "creating" ||
    data?.computer?.status === "ready" ||
    data?.computer?.status === "reconnecting";
  useEffect(() => {
    const interval = setInterval(() => void load(), sessionActive ? 3_000 : 15_000);
    return () => clearInterval(interval);
  }, [load, sessionActive]);

  // Aviso de ação é transitório: some sozinho para nunca contradizer o
  // estado atual mostrado no selo/corpo.
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(null), 6_000);
    return () => clearTimeout(id);
  }, [notice]);

  // Ação na sessão preservando código + mensagem do servidor (o
  // fetchJson genérico só devolve o código, que vazava para a tela).
  async function sessionAction(method: "POST" | "DELETE") {
    const res = await fetch(`/api/bots/${bot.id}/computer`, {
      method,
      cache: "no-store",
    });
    const body = (await res.json().catch(() => ({}))) as {
      computer?: MonitorData["computer"];
      chat?: MonitorData["chat"];
      error?: string;
      message?: string;
    };
    if (!res.ok) {
      const failure = new Error(body.message || "Falha na sessão do computador.") as Error & {
        code?: string;
      };
      failure.code = body.error;
      throw failure;
    }
    // Estado devolvido pela ação entra na hora — sem esperar o polling
    // (era a janela dos estados contraditórios na tela).
    if (body.computer) {
      setData((current) =>
        current
          ? { ...current, computer: body.computer ?? current.computer, chat: body.chat ?? current.chat }
          : current
      );
    }
  }

  async function startSession() {
    setBusy(true);
    setNotice(null);
    try {
      await sessionAction("POST");
      setNotice("Computador ligado — o primeiro quadro de tela aparece aqui.");
      setRefreshTick((tick) => tick + 1);
    } catch (err) {
      const code = (err as Error & { code?: string }).code;
      if (code === "SESSION_LIMIT") {
        setNotice("Este bot já tem uma sessão ativa — mostrando ela aqui.");
        setRefreshTick((tick) => tick + 1);
      } else {
        setNotice(
          plainComputerError(err instanceof Error ? err.message : null) ??
            "Falha ao ligar o computador."
        );
      }
    } finally {
      setBusy(false);
    }
  }

  async function stopSession() {
    setConfirmingStop(false);
    setBusy(true);
    setNotice(null);
    try {
      await sessionAction("DELETE");
      setNotice("Computador desligado.");
    } catch (err) {
      const code = (err as Error & { code?: string }).code;
      if (code === "SESSION_NOT_FOUND") {
        // Idempotente: já estava desligado (expirou/encerrou em outra
        // tela) — limpa o estado em vez de fingir que segue conectado.
        setNotice("O computador já estava desligado.");
      } else {
        setNotice(
          plainComputerError(err instanceof Error ? err.message : null) ??
            "Falha ao encerrar a sessão."
        );
      }
    } finally {
      setBusy(false);
      setRefreshTick((tick) => tick + 1);
    }
  }

  // Fase ÚNICA: selo, corpo e botões derivam daqui, nunca de fontes
  // diferentes ao mesmo tempo.
  const phase = computerSessionPhase({
    status: data?.computer?.status,
    sessionId: data?.computer?.sessionId,
    sessionError: data?.sessionError,
    error: data?.computer?.error,
  });
  // Quadro monta já em "inicializando": esperar "ready" para só então
  // conectar o stream atrasava o primeiro quadro na sala.
  const live =
    phase.phase === "ao-vivo" ||
    phase.phase === "reconectando" ||
    phase.phase === "inicializando";
  // Presença única (Fatia D): gate/run + sessão, mesma projeção da sala.
  const { dto: gateDto, loaded: gateLoaded } = usePendingGate(
    data?.computer?.conversationId ?? data?.chat?.id ?? null,
    bot.id,
    Boolean(data)
  );
  const gateExtra = gateDto as (typeof gateDto & GateDtoExtra) | null;
  const presence = deriveComputerPresence({
    status: data?.computer?.status,
    controller: data?.computer?.controller,
    loaded: Boolean(data) && gateLoaded,
    gatePending: Boolean(gateDto?.gate),
    runStatus: gateDto?.run?.status ?? null,
    waitingLogin: Boolean(gateDto?.gate),
    gateKind: gateDto?.gate?.kind ?? null,
    gatePlatform: gateDto?.gate?.platform ?? null,
    lastGateClosed: gateDto?.lastGateClosed ?? null,
    hasStepAfterGateClose: gateExtra?.hasStepAfterGateClose ?? undefined,
    executing: Boolean(executing),
  });
  // Tarefa pedida no chat principal aparecendo no Escritório:
  // origem nomeada junto do objetivo, sem quebrar o card.
  const originLabel = runOriginLabel({
    source: gateExtra?.source,
    runConversationId: gateDto?.run?.conversationId,
    currentConversationId: data?.computer?.conversationId ?? data?.chat?.id ?? null,
  });
  const objectiveLabel = presenceObjectiveLabel(
    gateDto?.run?.objective
      ? humanizeActivityText(gateDto.run.objective).slice(0, 140)
      : null,
    originLabel
  );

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
          {data ? (
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                presence.executing || phase.phase === "ao-vivo"
                  ? "bg-emerald-500/15 text-emerald-400"
                  : phase.phase === "inicializando" || phase.phase === "reconectando"
                    ? "bg-amber-500/15 text-amber-400"
                    : phase.phase === "erro" && !presence.waitingLogin
                      ? "bg-red-500/15 text-red-400"
                      : "bg-[var(--selo)]/10 text-[var(--text-secondary)]"
              }`}
              data-testid="monitor-session-status"
            >
              {presence.waitingLogin || presence.executing || presence.cancelledWait || presence.tone === "human" || presence.label === "verificando o estado…"
                ? presence.label
                : phase.label}
            </span>
          ) : null}
        </div>
        {data && !data.bot.isArchived ? (
          <div className="flex flex-wrap gap-2">
            {phase.canStart ? (
              <button
                type="button"
                onClick={startSession}
                disabled={busy}
                data-testid="monitor-session-start"
                title="Cada bot tem seu próprio computador — a sessão é exclusiva por usuário+bot."
                className="min-h-11 rounded-lg bg-[var(--selo)] px-4 py-2 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
              >
                {busy ? "Ligando…" : phase.phase === "erro" ? "Tentar de novo" : "Ligar computador"}
              </button>
            ) : null}
            {phase.canStop ? (
              confirmingStop ? (
                <>
                  <button
                    type="button"
                    onClick={stopSession}
                    disabled={busy}
                    data-testid="monitor-session-stop-confirm"
                    className="min-h-11 rounded-lg border border-red-500/60 px-4 py-2 text-xs font-semibold text-red-400 transition-opacity disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
                  >
                    Confirmar encerramento
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingStop(false)}
                    disabled={busy}
                    className="min-h-11 rounded-lg border border-[var(--border)] px-4 py-2 text-xs text-[var(--text-secondary)] disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
                  >
                    Cancelar
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmingStop(true)}
                  disabled={busy}
                  data-testid="monitor-session-stop"
                  className="min-h-11 rounded-lg border border-[var(--border)] px-4 py-2 text-xs text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
                >
                  {busy ? "Encerrando…" : "Encerrar sessão"}
                </button>
              )
            ) : null}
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
            <span>{humanizeActivityText(plainComputerError(error) ?? error)}</span>
            <button
              type="button"
              onClick={() => void load()}
              className="min-h-11 rounded-lg border border-[var(--border)] px-4 py-2 text-xs hover:border-[var(--selo)] cursor-pointer"
            >
              Tentar novamente
            </button>
          </div>
        ) : live && data && (data.computer?.conversationId || data.chat) ? (
          <div className="overflow-hidden rounded-xl border border-[var(--border)]">
            <RealComputerView
              conversationId={(data.computer?.conversationId ?? data.chat?.id)!}
              controller={data.computer?.controller ?? "agent"}
              knownStatus={data.computer?.status ?? null}
              hideCloseControl
              hideReleaseControl
              hideTakeoverControl
              gatePending={Boolean(gateDto?.gate)}
              gateKind={gateDto?.gate?.kind ?? null}
              gatePlatform={gateDto?.gate?.platform ?? null}
              runStatus={gateDto?.run?.status ?? null}
              lastGateClosed={gateDto?.lastGateClosed ?? null}
              botId={bot.id}
            />
          </div>
        ) : data ? (
          <div className="flex h-64 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--border)] text-center text-sm text-[var(--text-secondary)]">
            <span className="text-2xl" aria-hidden>
              🖥️
            </span>
            <span>
              {data.bot.isArchived
                ? "Bot arquivado: o computador permanece desligado."
                : presence.label === "verificando o estado…"
                  ? "Verificando o estado do computador e da tarefa…"
                  : presence.waitingLogin
                  ? `${presence.label.charAt(0).toUpperCase() + presence.label.slice(1)} — a tarefa parou no login e o card seguro está na conversa. Ligue o computador para ver a tela.`
                  : presence.executing
                    ? `${objectiveLabel ? `${objectiveLabel.charAt(0).toUpperCase() + objectiveLabel.slice(1)} — ` : ""}${presence.label}; o navegador ainda não mostrou a tela aqui.`
                    : presence.cancelledWait
                    ? "Espera encerrada sem concluir — nenhum passo novo rodou. Pronto para trabalhar num novo pedido."
                    : phase.phase === "inicializando"
                  ? "Ligando o computador — o primeiro quadro de tela aparece aqui."
                  : phase.phase === "erro"
                    ? data.sessionError
                      ? "Não consegui consultar o computador agora. Tente novamente."
                      : (plainComputerError(data.computer?.error) ??
                        "O computador falhou ao ligar. Tente de novo.")
                    : "Computador desligado. Nada está sendo executado agora."}
            </span>
            {data.sessionError ? (
              <button
                type="button"
                onClick={() => void load()}
                className="min-h-11 rounded-lg border border-[var(--border)] px-4 py-2 text-xs hover:border-[var(--selo)] cursor-pointer"
              >
                Tentar novamente
              </button>
            ) : null}
          </div>
        ) : null}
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
                Missão em andamento: {humanizeActivityText(data.mission.objective).slice(0, 140)}
              </span>
              <span className="rounded-full bg-[var(--selo)]/10 px-2 py-0.5 text-[11px] text-[var(--selo)]">
                {stateLabel(data.mission.currentState)}
              </span>
              {data.mission.delegationRole ? (
                <span className="rounded-full bg-[var(--selo)]/10 px-2 py-0.5 text-[11px] text-[var(--selo)]">
                  papel: {humanizeStateLabel(data.mission.delegationRole)}
                </span>
              ) : null}
              {data.mission.parentMissionId ? (
                <span className="text-[11px] text-[var(--text-secondary)]">delegada por outra missão</span>
              ) : null}
            </div>
            {data.childMissions && data.childMissions.length > 0 ? (
              <ul className="mt-2 space-y-1 border-t border-[var(--border)] pt-2" data-testid="monitor-child-missions">
                {data.childMissions.map((child) => (
                  <li key={child.id} className="flex flex-wrap items-center gap-2">
                    <span className="text-[var(--text-secondary)]">↳</span>
                    <span className="text-[var(--text-primary)]">{humanizeActivityText(child.objective).slice(0, 110)}</span>
                    <span className="rounded-full bg-[var(--selo)]/10 px-2 py-0.5 text-[11px] text-[var(--selo)]">
                      {stateLabel(child.currentState)}
                    </span>
                    {child.delegationRole ? (
                      <span className="text-[11px] text-[var(--text-secondary)]">papel: {humanizeStateLabel(child.delegationRole)}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : (
          <span className="text-[var(--text-secondary)]" data-testid="monitor-mission-empty">
            {presence.label === "verificando o estado…"
              ? "Verificando a tarefa atual…"
              : presence.waitingLogin || presence.executing
              ? objectiveLabel
                ? `Tarefa: ${objectiveLabel} — ${presence.label}.`
                : `Tarefa desta conversa — ${presence.label}.`
              : presence.cancelledWait
                ? "Espera encerrada sem concluir — pronto para trabalhar num novo pedido."
                : live
                  ? "Computador ligado, sem tarefa em andamento agora."
                  : "Nenhuma missão em execução para este bot agora."}
          </span>
        )}
      </div>
    </section>
  );
}
