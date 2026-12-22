/**
 * GATE VIEW — leitura do gate pendente POR IDENTIDADE (Fatia B, §5.2).
 *
 * O card seguro/manual e a parada dura deixam de inferir a espera do
 * último evento de `conversation_events` (janela de 30 que qualquer
 * emissor apaga — causa das 4 baterias): a verdade é a linha
 * `gates.status='pending'` do run vigente. Eventos de conversa,
 * takeover, ligar/desligar o computador e erro de observação NÃO
 * fecham gate — só resolução, cancelamento e expiração explícitos.
 *
 * Resolução do run vigente, nesta ordem:
 *   1. gate pendente do run ativo DA CONVERSA (se o dono confere:
 *      run.userId nulo é legado pré-Fatia A e é aceito; dono
 *      diferente nunca vaza nem cai no fallback);
 *   2. gate pendente do run ativo DO BOT (a sala fala numa conversa,
 *      o computador vive em outra) — SÓ se `run.userId === userId`
 *      estrito, sem userId não há fallback;
 *   3. sem gate em nenhum: o run da conversa (presença/objetivo),
 *      senão o run do bot.
 * Run da conversa SEM gate não sombreia gate pendente do bot
 * (bateria #349: a sala tinha run próprio rodando e o card manual
 * do ML, aberto no run do bot, nunca aparecia).
 *
 * Lazy expiry: gate com `expiresAt <= now` fecha como `expired` na
 * leitura (evento gate_cancelled com gateOutcome=expired, run volta a
 * running — ou segue takeover) e a leitura devolve gate null com
 * `expired: true`. Gate legado sem expiresAt não expira sozinho.
 *
 * Falha fechada: erro de leitura/escrita de estado LANÇA. Quem chama
 * decide o bloqueio nomeado (503/toolFailure) — nunca gate inventado,
 * nunca null silencioso fingindo que não há espera.
 */
import type { GateKind, RunStatus } from "@plutao/domain";
import {
  closeGate,
  getRunStore,
  type GateRecord,
  type RunRecord,
  type RunStorePort,
} from "./runStore";
import { humanizeActivityText } from "@/lib/chat/humanizeActivity";
import { isRunStale, reapStaleRun } from "./runOwner";

export interface PendingGateResolution {
  /** Gate pendente vigente; null = nenhum (ou acabou de expirar). */
  gate: GateRecord | null;
  /** Run vigente resolvido; null = nenhum run ativo alcançável. */
  run: RunRecord | null;
  /** Motivo do gate (payload.reason do gate_opened deste gate). */
  reason: string | null;
  /** True só quando ESTA leitura fechou o gate por expiração. */
  expired: boolean;
  /** De onde o run veio; null quando não há run. */
  source: "conversation" | "bot" | null;
  /**
   * Fatia D: tarefa anterior substituída por este run (supersede
   * VISÍVEL — bateria C: o card antigo só sumia, sem rótulo).
   */
  superseded: { objective: string; finishedAt: string | null } | null;
  /**
   * Fatia D: último fechamento de gate deste run. É o que separa
   * "retomando de verdade" (resolved recente) do fantasma
   * pós-cancelamento/reload (cancelled/expired nunca é retomada).
   */
  lastGateClosed: { outcome: string; at: string } | null;
  /**
   * Houve passo de execução depois do último fechamento de gate?
   * false explícito prova o fantasma pós-cancelamento em qualquer
   * idade (cancelledWait sem depender da janela de 15min); null =
   * sem fechamento ou leitura de eventos indisponível (desconhecido).
   */
  hasStepAfterGateClose: boolean | null;
}

const EMPTY: PendingGateResolution = {
  gate: null,
  run: null,
  reason: null,
  expired: false,
  source: null,
  superseded: null,
  lastGateClosed: null,
  hasStepAfterGateClose: null,
};

/** Tipos que são passo de execução de verdade (não fila/stop/gate). */
const STEP_EVENT_TYPES = new Set([
  "plan_updated",
  "thought",
  "tool_started",
  "tool_finished",
  "observation",
]);

/**
 * Passo novo depois do fechamento do gate, pelos eventos do run.
 * message_queued/delivered (usuário) e run_stopped não são passo:
 * enfileirar depois de cancelar não ressuscita o fantasma.
 */
export function hasStepAfterGateClose(
  events: readonly { seq: number; type: string }[],
  closedSeq: number
): boolean {
  return events.some(
    (event) => event.seq > closedSeq && STEP_EVENT_TYPES.has(event.type)
  );
}

export interface ResolvePendingGateInput {
  conversationId: string;
  botId?: string | null;
  userId?: string | null;
  store?: RunStorePort;
  now?: Date;
}

/**
 * Motivo do gate: payload.reason do evento gate_opened DESTE gate
 * (payload.gateId, gravado desde a Fatia B). Gate aberto antes disso
 * não tem gateId no payload — vale o último gate_opened do run (um
 * gate pendente por run garante que é o dele).
 */
async function gateReason(
  store: RunStorePort,
  runId: string,
  gateId: string
): Promise<string | null> {
  const events = await store.listEvents(runId);
  const opened = events.filter((e) => e.type === "gate_opened");
  const own =
    opened.find((e) => e.payload.gateId === gateId) ?? opened[opened.length - 1];
  const reason = own?.payload.reason;
  return typeof reason === "string" && reason.trim() ? reason : null;
}

type PendingGateCore = Omit<
  PendingGateResolution,
  "superseded" | "lastGateClosed" | "hasStepAfterGateClose"
>;

/**
 * Gate pendente DESTE run, com lazy expiry. Lança em falha de
 * estado (falha fechada).
 */
export async function gateResolutionForRun(
  store: RunStorePort,
  run: RunRecord,
  source: "conversation" | "bot",
  nowInput: Date | undefined
): Promise<PendingGateCore> {

  const gate = await store.getPendingGate(run.id);
  if (!gate) {
    // Reaper na leitura (PR-2): `running` órfão (lease vencido, sem
    // escrita recente) fecha como worker_lost aqui, em vez de bloquear
    // presença/despacho para sempre. Sem gate pendente só: espera
    // vigente (waiting_*) nunca é reapada — isRunStale já exclui, e
    // gate pendente nem chega neste ramo. Falha de escrita lança
    // (falha fechada, como o resto da leitura de estado).
    const now = nowInput ?? new Date();
    if (isRunStale(run, now)) {
      const reaped = await reapStaleRun(store, run, now);
      if (reaped.run) {
        return { gate: null, run: reaped.run, reason: null, expired: false, source };
      }
    }
    return { gate: null, run, reason: null, expired: false, source };
  }

  const now = nowInput ?? new Date();
  if (gate.expiresAt && gate.expiresAt.getTime() <= now.getTime()) {
    // Expiração explícita na leitura: fecha ESTE gate (identidade) e o
    // run volta a rodar. Corrida com resolução/cancelamento simultâneo:
    // se o pendente já não é este gate, o desfecho do outro vale e a
    // leitura só relê — nunca fecha o gate novo por engano.
    let closed = false;
    try {
      ({ closed } = await closeGate(store, {
        runId: run.id,
        epoch: run.epoch,
        outcome: "expired",
        actor: "harness",
        expectedGateId: gate.id,
        payload: { reason: "gate expirado (TTL) sem resposta do usuário" },
      }));
    } catch (err) {
      const current = await store.getPendingGate(run.id);
      if (current?.id === gate.id) throw err; // continua pendente: falha fechada
    }
    const freshRun = (await store.getRun(run.id)) ?? run;
    if (!closed) {
      // Outro caminho fechou/trocou o gate entre a leitura e o fechamento:
      // devolve a verdade atual em vez de afirmar expiração.
      const current = await store.getPendingGate(run.id);
      if (current) {
        return {
          gate: current,
          run: freshRun,
          reason: await gateReason(store, run.id, current.id),
          expired: false,
          source,
        };
      }
      return { gate: null, run: freshRun, reason: null, expired: false, source };
    }
    return { gate: null, run: freshRun, reason: null, expired: true, source };
  }

  return {
    gate,
    run,
    reason: await gateReason(store, run.id, gate.id),
    expired: false,
    source,
  };
}

/**
 * Gate pendente vigente: gate da conversa primeiro; conversa sem
 * gate NÃO sombreia gate pendente do bot (dono estrito); sem gate
 * em nenhum, o run da conversa é a presença, senão o do bot.
 */
async function resolvePendingGateCore(
  input: ResolvePendingGateInput
): Promise<PendingGateCore> {
  const store = input.store ?? getRunStore();
  const conversationRun = await store.findActiveRunForConversation(
    input.conversationId
  );
  if (
    conversationRun &&
    input.userId &&
    conversationRun.userId &&
    conversationRun.userId !== input.userId
  ) {
    // Dono diferente do run da conversa: não vaza gate nem run, e o
    // fallback do bot não contorna isso.
    return { ...EMPTY };
  }

  const ownRun = (run: RunRecord | null): RunRecord | null =>
    run && input.userId && run.userId === input.userId ? run : null;
  // Gate pendente do bot em QUALQUER run vigente dele: o run mais
  // recente do bot pode ser o da própria sala, sem gate — consultar
  // só ele sombreava a espera aberta em outra conversa.
  const botGateResolution = async (): Promise<PendingGateCore | null> => {
    if (!input.botId || !input.userId) return null;
    const run = ownRun(
      await store.findActiveRunWithPendingGateForBot(input.botId)
    );
    if (!run || run.id === conversationRun?.id) return null;
    return gateResolutionForRun(store, run, "bot", input.now);
  };

  if (conversationRun) {
    const conversation = await gateResolutionForRun(
      store,
      conversationRun,
      "conversation",
      input.now
    );
    if (conversation.gate) return conversation;
    const bot = await botGateResolution();
    if (bot?.gate) return bot;
    return conversation;
  }
  const bot = await botGateResolution();
  if (bot) return bot;
  if (input.botId && input.userId) {
    const botRun = ownRun(await store.findActiveRunForBot(input.botId));
    if (botRun) {
      return gateResolutionForRun(store, botRun, "bot", input.now);
    }
  }
  return { ...EMPTY };
}

/**
 * Resolução completa com projeção da Fatia D: supersede visível e
 * último fechamento de gate, lidos por identidade do run vigente.
 */
export async function resolvePendingGate(
  input: ResolvePendingGateInput
): Promise<PendingGateResolution> {
  const store = input.store ?? getRunStore();
  const core = await resolvePendingGateCore({ ...input, store });
  if (!core.run) {
    return {
      ...core,
      superseded: null,
      lastGateClosed: null,
      hasStepAfterGateClose: null,
    };
  }

  let superseded: PendingGateResolution["superseded"] = null;
  if (core.run.supersedesRunId) {
    const previous = await store.getRun(core.run.supersedesRunId).catch(() => null);
    if (previous && previous.status === "superseded") {
      superseded = {
        objective: humanizeActivityText(previous.objective, { maxLength: 140 }),
        finishedAt: previous.finishedAt ? previous.finishedAt.toISOString() : null,
      };
    }
  }

  let lastGateClosed: PendingGateResolution["lastGateClosed"] = null;
  let stepAfterGateClose: boolean | null = null;
  if (!core.gate) {
    // Falha de leitura = desconhecido (null), nunca "sem passo"
    // inventado: a janela recente continua valendo nesse caso.
    const events = await store.listEvents(core.run.id).catch(() => null);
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

  return {
    ...core,
    superseded,
    lastGateClosed,
    hasStepAfterGateClose: stepAfterGateClose,
  };
}

export type CancelPendingGateResult =
  | { ok: true; gate: null; run: RunRecord }
  | {
      ok: false;
      /** no_pending_gate: nada pendente (incl. já cancelado/expirado). */
      reason: "no_pending_gate" | "gate_mismatch";
      /** Gate pendente atual quando houve mismatch (para a tela reler). */
      pendingGateId: string | null;
      run: RunRecord | null;
    };

/**
 * Cancelamento por identidade estrita: só cancela se o gate pendente
 * for EXATAMENTE `gateId`. Id diferente não cancela nada (409 na rota);
 * sem gate pendente também é conflito nomeado — cancelar de novo não é
 * sucesso silencioso, a tela relê o estado (decisão documentada no
 * teste de integração).
 */
export async function cancelPendingGate(
  input: ResolvePendingGateInput & { gateId: string }
): Promise<CancelPendingGateResult> {
  const store = input.store ?? getRunStore();
  const resolution = await resolvePendingGate({ ...input, store });
  if (!resolution.gate || !resolution.run) {
    return {
      ok: false,
      reason: "no_pending_gate",
      pendingGateId: null,
      run: resolution.run,
    };
  }
  if (resolution.gate.id !== input.gateId) {
    return {
      ok: false,
      reason: "gate_mismatch",
      pendingGateId: resolution.gate.id,
      run: resolution.run,
    };
  }
  const { closed } = await closeGate(store, {
    runId: resolution.run.id,
    epoch: resolution.run.epoch,
    outcome: "cancelled",
    actor: "user",
    expectedGateId: input.gateId,
    payload: { reason: "gate cancelado pelo usuário" },
  });
  if (!closed) {
    // Corrida: o pendente mudou entre resolver e fechar — relê e nomeia.
    const current = await resolvePendingGate({ ...input, store });
    return {
      ok: false,
      reason: current.gate ? "gate_mismatch" : "no_pending_gate",
      pendingGateId: current.gate?.id ?? null,
      run: current.run,
    };
  }
  const run = (await store.getRun(resolution.run.id)) ?? resolution.run;
  return { ok: true, gate: null, run };
}

// ---------------------------------------------------------------------------
// DTO do contrato HTTP (GET /api/computer/[conversationId]/gate).
// Sem segredo: só identidade/metadados do gate e do run.
// ---------------------------------------------------------------------------

export interface GateDto {
  id: string;
  kind: GateKind;
  platform: string | null;
  origin: string | null;
  accountLabel: string | null;
  expiresAt: string | null;
  createdAt: string;
  reason: string | null;
}

export interface GateRunDto {
  id: string;
  status: RunStatus;
  objective: string;
  botId: string | null;
  conversationId: string | null;
  updatedAt: string;
}

export function gateToDto(
  gate: GateRecord,
  reason: string | null
): GateDto {
  return {
    id: gate.id,
    kind: gate.kind,
    platform: gate.platform,
    origin: gate.origin,
    accountLabel: gate.accountLabel,
    expiresAt: gate.expiresAt ? gate.expiresAt.toISOString() : null,
    createdAt: gate.createdAt.toISOString(),
    // Motivo é texto do harness: humanizado na projeção, nunca cru.
    reason: reason ? humanizeActivityText(reason, { maxLength: 240 }) : null,
  };
}

export function runToGateDto(run: RunRecord): GateRunDto {
  return {
    id: run.id,
    status: run.status,
    objective: humanizeActivityText(run.objective, { maxLength: 200 }),
    botId: run.botId,
    conversationId: run.conversationId,
    updatedAt: run.updatedAt.toISOString(),
  };
}

/**
 * Corpo do GET: { gate, run, superseded, lastGateClosed } (Fatia D)
 * + source/hasStepAfterGateClose aditivos (presença sem fantasma e
 * origem cruzando superfície; card de credencial ignora o resto).
 */
export function pendingGateToDto(resolution: PendingGateResolution): {
  gate: GateDto | null;
  run: GateRunDto | null;
  superseded: PendingGateResolution["superseded"];
  lastGateClosed: PendingGateResolution["lastGateClosed"];
  source: PendingGateResolution["source"];
  hasStepAfterGateClose: boolean | null;
} {
  return {
    gate: resolution.gate
      ? gateToDto(resolution.gate, resolution.reason)
      : null,
    run: resolution.run ? runToGateDto(resolution.run) : null,
    superseded: resolution.superseded,
    lastGateClosed: resolution.lastGateClosed,
    source: resolution.source,
    hasStepAfterGateClose: resolution.hasStepAfterGateClose,
  };
}

/** F8: expiração única reutilizável por presença/contador/toast. */
export async function expireGateForRun(store: RunStorePort, run: RunRecord, now?: Date) {
  return gateResolutionForRun(store, run, "bot", now);
}

/** F8/F11: cancela gate por identidade, mesmo sem conversa ou com outro gate pendente do bot. */
export async function cancelGateById(input: { gateId: string; userId: string; store?: RunStorePort }) {
  const store = input.store ?? getRunStore();
  const gate = await store.getGate(input.gateId);
  if (!gate) return { ok: false as const, reason: "no_pending_gate" as const };
  const run = await store.getRun(gate.runId);
  if (!run || (run.userId && run.userId !== input.userId)) return { ok: false as const, reason: "no_pending_gate" as const };
  if (gate.status !== "pending") return { ok: false as const, reason: "no_pending_gate" as const };
  const { closed } = await closeGate(store, { runId: run.id, epoch: run.epoch, outcome: "cancelled",
    actor: "user", expectedGateId: gate.id, payload: { reason: "gate cancelado pelo usuário" } });
  return closed ? { ok: true as const, run } : { ok: false as const, reason: "gate_mismatch" as const };
}
