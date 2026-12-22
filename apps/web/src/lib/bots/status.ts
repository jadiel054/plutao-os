/**
 * Status operacional do bot (0037).
 *
 * Derivado EXCLUSIVAMENTE de dados persistidos (missões do bot, gates pendentes
 * do usuário e rede interna) — nenhum estado simulado. Usado pelo hub, pelo
 * ambiente do bot e pelas tools `bots.status`.
 */

import { and, desc, eq, count } from "drizzle-orm";
import { botMessages, conversations, missions } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getRunStore } from "@/lib/runs/runStore";
import { expireGateForRun, hasStepAfterGateClose } from "@/lib/runs/gateView";
import { isRunStale, reapStaleRun } from "@/lib/runs/runOwner";
import {
  deriveComputerPresence,
  runOriginLabel,
  type PresenceTone,
} from "@/lib/computer/sessionPhase";

export type BotOperationalStatus = {
  botId: string;
  /** "busy" quando há missão RUNNING; "available" caso contrário. */
  availability: "busy" | "available";
  runningMissions: number;
  /**
   * Execuções ativas de verdade: missões em execução + tarefa do run
   * (navegador/esperando login/controle humano). Contador único do
   * Escritório/card — run sem missão conta 1, nunca "0 em execução"
   * com o bot trabalhando/esperando login.
   */
  activeExecutions: number;
  pendingApprovalMissions: number;
  failedMissions: number;
  completedMissions: number;
  totalMissions: number;
  /**
   * Fatia D: presença única do bot derivada do run/gate vigente —
   * a mesma projeção da sala/chat/quadro. Missão sozinha dizia
   * "Disponível" com o bot parado em login (bateria C).
   */
  presence: {
    label: string;
    tone: PresenceTone;
    waitingLogin: boolean;
    /** Run/turno executando de verdade (fantasma pós-cancelamento fora). */
    executing: boolean;
    cancelledWait: boolean;
    runStatus: string | null;
    objective: string | null;
    lastGateClosed: { outcome: string; at: string } | null;
    /** Passo depois do fechamento do gate (false = fantasma, sem janela). */
    hasStepAfterGateClose?: boolean | null;
    /** Conversa onde o run nasceu. */
    runConversationId?: string | null;
    /** "tarefa do chat principal" quando o run cruza superfície. */
    objectiveOrigin?: string | null;
  };
  lastReport: {
    id: string;
    body: string;
    missionId: string | null;
    createdAt: Date | null;
  } | null;
};

const RUNNING_MISSION_STATES = new Set(["RUNNING", "EXECUTING", "IN_PROGRESS"]);

export async function getBotOperationalStatus(
  botId: string,
  userId: string
): Promise<BotOperationalStatus> {
  const empty: BotOperationalStatus = {
    botId,
    availability: "available",
    runningMissions: 0,
    activeExecutions: 0,
    pendingApprovalMissions: 0,
    failedMissions: 0,
    completedMissions: 0,
    totalMissions: 0,
    presence: { label: "pronto para trabalhar", tone: "idle", waitingLogin: false, executing: false, cancelledWait: false, runStatus: null, objective: null, lastGateClosed: null },
    lastReport: null,
  };
  try {
    const rows = await getDb()
      .select({
        id: missions.id,
        status: missions.status,
        currentState: missions.currentState,
        updatedAt: missions.updatedAt,
      })
      .from(missions)
      .where(and(eq(missions.botId, botId), eq(missions.userId, userId)))
      .orderBy(desc(missions.updatedAt))
      .limit(100);

    let running = 0;
    let failed = 0;
    let completed = 0;
    for (const row of rows) {
      const state = String(row.currentState ?? row.status ?? "").toUpperCase();
      if (RUNNING_MISSION_STATES.has(state)) running += 1;
      else if (state === "FAILED") failed += 1;
      else if (state === "COMPLETED") completed += 1;
    }

    const reports = await getDb()
      .select({
        id: botMessages.id,
        body: botMessages.body,
        missionId: botMessages.missionId,
        createdAt: botMessages.createdAt,
      })
      .from(botMessages)
      .where(
        and(
          eq(botMessages.userId, userId),
          eq(botMessages.senderId, botId),
          eq(botMessages.kind, "report")
        )
      )
      .orderBy(desc(botMessages.createdAt))
      .limit(1);

    // Presença do run/gate (falha de leitura não inventa presença:
    // cai para a derivação por missões abaixo).
    let presence = empty.presence;
    let runCountsAsExecution = false;
    try {
      const store = getRunStore();
      // Reaper na leitura de status (PR-2): `running` órfão fecha como
      // worker_lost e sai da contagem/presença, em vez de bot "ocupado"
      // para sempre. Waiting/takeover nunca são stale (isRunStale).
      const reapNow = new Date();
      const activeRuns: Awaited<ReturnType<typeof store.listActiveRunsForBot>> = [];
      for (const candidate of (await store.listActiveRunsForBot(botId)).filter(
        (r) => r.userId === userId
      )) {
        if (
          isRunStale(candidate, reapNow) &&
          !(await store.getPendingGate(candidate.id))
        ) {
          const reaped = await reapStaleRun(store, candidate, reapNow);
          if (reaped.reaped) continue;
          if (reaped.run && reaped.run.status !== "running") continue;
          activeRuns.push(reaped.run ?? candidate);
        } else {
          activeRuns.push(candidate);
        }
      }
      // F10: run com gate vence o mais recente; expiração única (F8).
      let run = await store.findActiveRunWithPendingGateForBot(botId);
      if (run && run.userId !== userId) run = null;
      run = run ?? activeRuns[0] ?? null;
      if (run) {
        const resolution = await expireGateForRun(store, run);
        run = resolution.run ?? run;
        const gate = resolution.gate;
        // Sem gate pendente, o último fechamento separa retomada real
        // do fantasma pós-cancelamento (run volta "running" parado).
        let lastGateClosed: { outcome: string; at: string } | null = null;
        let stepAfterGateClose: boolean | null = null;
        if (!gate) {
          const events = await store.listEvents(run.id).catch(() => null);
          if (events) {
            for (let i = events.length - 1; i >= 0; i--) {
              const event = events[i]!;
              if (event.type === "gate_resolved" || event.type === "gate_cancelled") {
                const outcome =
                  typeof event.payload.gateOutcome === "string"
                    ? event.payload.gateOutcome
                    : event.type === "gate_resolved"
                      ? "resolved"
                      : "cancelled";
                lastGateClosed = { outcome, at: event.createdAt.toISOString() };
                stepAfterGateClose = hasStepAfterGateClose(events, event.seq);
                break;
              }
            }
          }
        }
        // Origem cruzando superfície: run fora da conversa de
        // trabalho do bot (mais recente dele) é tarefa do chat
        // principal — Escritório nomeia, não finge tarefa da sala.
        // Falha de leitura não inventa origem.
        let objectiveOrigin: string | null = null;
        try {
          const botChatRows = await getDb()
            .select({ id: conversations.id })
            .from(conversations)
            .where(
              and(eq(conversations.botId, botId), eq(conversations.userId, userId))
            )
            .orderBy(desc(conversations.updatedAt))
            .limit(1);
          objectiveOrigin = runOriginLabel({
            source: "bot",
            runConversationId: run.conversationId,
            currentConversationId: botChatRows[0]?.id ?? null,
          });
        } catch {
          objectiveOrigin = null;
        }
        const derived = deriveComputerPresence({
          runStatus: run.status,
          gatePending: Boolean(gate),
          waitingLogin: Boolean(gate),
          gateKind: gate?.kind ?? null,
          gatePlatform: gate?.platform ?? null,
          lastGateClosed,
          hasStepAfterGateClose: stepAfterGateClose ?? undefined,
        });
        runCountsAsExecution =
          derived.executing || derived.waitingLogin || derived.humanInControl;
        // Contador: todos os runs vigentes, sem somar missão+run da mesma tarefa.
        (presence as { activeRunCount?: number }).activeRunCount = activeRuns.length;
        presence =
          derived.cancelledWait && running > 0
            ? {
                // Missão executando de verdade vence o fantasma do run.
                label: "trabalhando",
                tone: "working",
                waitingLogin: false,
                executing: true,
                cancelledWait: true,
                runStatus: run.status,
                objective: run.objective,
                lastGateClosed,
                hasStepAfterGateClose: stepAfterGateClose,
                runConversationId: run.conversationId,
                objectiveOrigin,
              }
            : {
                label: derived.label,
                tone: derived.tone,
                waitingLogin: derived.waitingLogin,
                executing: derived.executing,
                cancelledWait: derived.cancelledWait,
                runStatus: run.status,
                objective: run.objective,
                lastGateClosed,
                hasStepAfterGateClose: stepAfterGateClose,
                runConversationId: run.conversationId,
                objectiveOrigin,
              };
      } else if (running > 0) {
        presence = { label: "trabalhando", tone: "working", waitingLogin: false, executing: true, cancelledWait: false, runStatus: null, objective: null, lastGateClosed: null };
      }
    } catch {
      if (running > 0) {
        presence = { label: "trabalhando", tone: "working", waitingLogin: false, executing: true, cancelledWait: false, runStatus: null, objective: null, lastGateClosed: null };
      }
    }

    const activeRunCount = (presence as { activeRunCount?: number }).activeRunCount ?? (runCountsAsExecution ? 1 : 0);
    const activeExecutions = Math.max(running, runCountsAsExecution ? Math.max(1, activeRunCount) : 0);
    return {
      botId,
      availability: activeExecutions > 0 ? "busy" : "available",
      presence,
      runningMissions: running,
      activeExecutions,
      pendingApprovalMissions: 0,
      failedMissions: failed,
      completedMissions: completed,
      totalMissions: rows.length,
      lastReport: reports[0] ?? null,
    };
  } catch (err) {
    console.error("[bots/status] falhou", err);
    // Falha de leitura não é "pronto para trabalhar": estado desconhecido.
    return {
      ...empty,
      presence: { ...empty.presence, label: "verificando o estado…" },
    };
  }
}

/** Status agregado de vários bots (hub) — uma consulta por bot, limitado. */
export async function getBotStatuses(
  botIds: readonly string[],
  userId: string
): Promise<Map<string, BotOperationalStatus>> {
  const map = new Map<string, BotOperationalStatus>();
  for (const botId of botIds.slice(0, 100)) {
    map.set(botId, await getBotOperationalStatus(botId, userId));
  }
  return map;
}

/** Total de missões do bot (helper barato para visão geral). */
export async function countBotMissions(botId: string, userId: string): Promise<number> {
  try {
    const rows = await getDb()
      .select({ total: count() })
      .from(missions)
      .where(and(eq(missions.botId, botId), eq(missions.userId, userId)));
    return Number(rows[0]?.total ?? 0);
  } catch {
    return 0;
  }
}
