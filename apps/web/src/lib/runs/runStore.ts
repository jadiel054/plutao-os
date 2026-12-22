/**
 * RUN STORE — persistência transacional de runs/run_events/gates
 * (Fatia A, §4.1/§5.1). Sem mudar UX e sem tocar a leitura velha:
 * o loop registra em paralelo; card/gate continuam lendo o caminho
 * antigo até a Fatia B.
 *
 * Garantias:
 * - Escrita evento+status(+gate) na MESMA transação. O driver de
 *   produção é Neon HTTP, que NÃO tem transação interativa
 *   (`db.transaction` lança "No transactions support in neon-http
 *   driver"); a atomicidade vem de `db.batch` (endpoint transacional
 *   do Neon) com CAS em (epoch, status, last_seq) e inserts gated no
 *   estado pós-CAS — update que não casa não gera evento, e a unique
 *   (run, seq) é o backstop que aborta o batch inteiro em corrida.
 *   Em driver com transação interativa (pg, testes de integração) o
 *   mesmo conjunto de queries roda dentro de `db.transaction`.
 * - Fencing por época: escrita com época velha é rejeitada e, quando
 *   possível, registrada como observação descartada no log.
 * - Falha fechada: erro de leitura/escrita de estado LANÇA. Nada aqui
 *   engole erro para o loop seguir como se tivesse registrado.
 * - Idempotência: mesma chave no mesmo run devolve o evento existente.
 */
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, exists, notInArray, sql } from "drizzle-orm";
import { runs, runEvents, runGates, type Db } from "@plutao/db";
import {
  foldRunEvents,
  isTerminalRunStatus,
  nextRunFoldState,
  sanitizeRunPayload,
  RunTransitionError,
  StaleRunEpochError,
  type GateKind,
  type GateStatus,
  type RunActor,
  type RunEventType,
  type RunStatus,
} from "@plutao/domain";
import { getDb } from "@/lib/db";

export interface RunRecord {
  id: string;
  userId: string | null;
  botId: string | null;
  conversationId: string | null;
  objective: string;
  status: RunStatus;
  epoch: number;
  createdBy: string;
  supersedesRunId: string | null;
  dod: Record<string, unknown>;
  budget: Record<string, unknown>;
  lastSeq: number;
  createdAt: Date;
  updatedAt: Date;
  finishedAt: Date | null;
}

export interface RunEventRecord {
  id: string;
  runId: string;
  epoch: number;
  seq: number;
  type: RunEventType;
  actor: RunActor;
  correlationId: string | null;
  idempotencyKey: string | null;
  payload: Record<string, unknown>;
  createdAt: Date;
}

export interface GateRecord {
  id: string;
  runId: string;
  epoch: number;
  kind: GateKind;
  platform: string | null;
  origin: string | null;
  accountLabel: string | null;
  status: GateStatus;
  expiresAt: Date | null;
  resolvedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type GateOp =
  | {
      kind: "open";
      gate: {
        id: string;
        kind: GateKind;
        platform: string | null;
        origin: string | null;
        accountLabel: string | null;
        expiresAt: Date | null;
      };
    }
  | { kind: "close"; gateId: string; status: Exclude<GateStatus, "pending"> }
  | { kind: "closePending"; status: Exclude<GateStatus, "pending"> };

export interface CommitAppendInput {
  runId: string;
  expectedEpoch: number;
  expectedStatus: RunStatus;
  expectedLastSeq: number;
  advanceEpoch: boolean;
  newStatus: RunStatus;
  event: {
    id: string;
    type: RunEventType;
    actor: RunActor;
    correlationId: string | null;
    idempotencyKey: string | null;
    payload: Record<string, unknown>;
  };
  gateOp: GateOp | null;
  dod?: Record<string, unknown>;
  budget?: Record<string, unknown>;
}

export interface CreateRunInput {
  id: string;
  userId: string | null;
  botId: string | null;
  conversationId: string | null;
  objective: string;
  createdBy: string;
  supersedesRunId: string | null;
  dod: Record<string, unknown>;
  budget: Record<string, unknown>;
  firstEvent: {
    id: string;
    actor: RunActor;
    correlationId: string | null;
    idempotencyKey: string | null;
    payload: Record<string, unknown>;
  };
}

/**
 * Porta de persistência. A implementação Drizzle é a de produção; o
 * fake fiel (fakeRunStore.ts) reproduz transação/CAS/uniques para os
 * testes de integração sem banco.
 */
export interface RunStorePort {
  getRun(runId: string): Promise<RunRecord | null>;
  /** Run vigente (não-terminal) da conversa; no máximo um (índice parcial). */
  findActiveRunForConversation(conversationId: string): Promise<RunRecord | null>;
  /** Run mais recente da conversa, qualquer status (para supersedes_run_id). */
  findLatestRunForConversation(conversationId: string): Promise<RunRecord | null>;
  /**
   * Run vigente (não-terminal) mais recente do bot, em qualquer conversa
   * (Fatia B: a sala pode falar numa conversa e o computador viver em
   * outra — o gate é achado por identidade do bot, com dono conferido
   * por quem chama).
   */
  findActiveRunForBot(botId: string): Promise<RunRecord | null>;
  /**
   * Run vigente do bot COM gate pendente (o mais recente), em qualquer
   * conversa. O run mais recente do bot pode ser outro, sem gate (ex.:
   * run da sala) — ele não pode sombrear a espera aberta (restos 349).
   */
  findActiveRunWithPendingGateForBot(botId: string): Promise<RunRecord | null>;
  /** Todos os runs vigentes do bot (contador sem sombreamento). */
  listActiveRunsForBot(botId: string): Promise<RunRecord[]>;
  listEvents(runId: string): Promise<RunEventRecord[]>;
  getPendingGate(runId: string): Promise<GateRecord | null>;
  /** Gate por identidade, qualquer status (null se não existir). */
  getGate(gateId: string): Promise<GateRecord | null>;
  getEventByIdempotencyKey(
    runId: string,
    idempotencyKey: string
  ): Promise<RunEventRecord | null>;
  /** Atômico: run(queued) + evento plan_updated seq 1 + status running. */
  createRun(input: CreateRunInput): Promise<RunRecord>;
  /**
   * Atômico: CAS (epoch/status/last_seq) + evento + status + gate.
   * `committed:false` = CAS não casou (corrida); nada foi escrito.
   * Violação de unique (seq/idempotência/gate pendente) LANÇA e aborta
   * a transação inteira — o chamador relê e decide (retry/idempotência).
   */
  commitAppend(
    input: CommitAppendInput
  ): Promise<{ committed: true } | { committed: false; reason: "conflict" }>;
  /** Atômico: supersede (CAS+evento+gate) E cria run novo, tudo ou nada. */
  commitSupersedeAndCreate(input: {
    supersede: CommitAppendInput;
    create: CreateRunInput;
  }): Promise<{ committed: true; run: RunRecord } | { committed: false; reason: "conflict" }>;
  /**
   * Atômico (PR-2 F1, dono do run): troca SÓ o budget jsonb, sem evento
   * (heartbeat/claim não poluem o log), sem tocar status/epoch/last_seq/
   * updated_at. O CAS inclui o budget esperado além de epoch/last_seq:
   * como esta escrita não avança seq, sem o budget na condição dois
   * claims concorrentes passariam os dois. `updated:false` = conflito;
   * nada foi escrito, o chamador relê e reavalia.
   */
  updateRunBudgetCas(
    input: UpdateRunBudgetCasInput
  ): Promise<{ updated: true } | { updated: false; reason: "conflict" }>;
}

export interface UpdateRunBudgetCasInput {
  runId: string;
  expectedEpoch: number;
  expectedLastSeq: number;
  /** Budget exatamente como lido; igualdade jsonb é semântica no PG. */
  expectedBudget: Record<string, unknown>;
  budget: Record<string, unknown>;
}

export class GateAlreadyPendingError extends Error {
  readonly code = "RUN_GATE_ALREADY_PENDING";
  constructor(
    readonly runId: string,
    readonly pending: GateRecord
  ) {
    super(
      `run ${runId} já tem gate pendente (${pending.kind} em ${pending.platform ?? "?"})`
    );
    this.name = "GateAlreadyPendingError";
  }
}

export class RunNotFoundError extends Error {
  readonly code = "RUN_NOT_FOUND";
  constructor(readonly runId: string) {
    super(`run não encontrado: ${runId}`);
    this.name = "RunNotFoundError";
  }
}

function describeError(err: unknown): string {
  const parts: string[] = [];
  let current: unknown = err;
  let depth = 0;
  while (current && depth < 5) {
    if (current instanceof Error) {
      const code = (current as { code?: string }).code;
      if (typeof code === "string") parts.push(code);
      parts.push(current.message);
      current = current.cause;
    } else {
      parts.push(String(current));
      current = undefined;
    }
    depth++;
  }
  return parts.join(" | ");
}

function isUniqueViolation(err: unknown): boolean {
  return /unique|duplicate|23505/i.test(describeError(err));
}

const MAX_APPEND_ATTEMPTS = 16; // CAS sob contenção: reler+revalidar é seguro

export interface AppendRunEventInput {
  runId: string;
  /** Época que o escritor acredita vigente (fencing). */
  epoch: number;
  type: RunEventType;
  actor?: RunActor;
  payload?: Record<string, unknown>;
  correlationId?: string | null;
  idempotencyKey?: string | null;
  /** Obrigatório em gate_opened (via openGate); usado pela máquina. */
  gateKind?: GateKind | null;
  gateOp?: GateOp | null;
  /** Redirecionar: sobe a época nesta escrita; escritores velhos caem no fencing. */
  advanceEpoch?: boolean;
  dod?: Record<string, unknown>;
  budget?: Record<string, unknown>;
}

export interface AppendRunEventResult {
  event: RunEventRecord;
  run: RunRecord;
  /** True quando a chave de idempotência já existia (nada novo gravado). */
  duplicate: boolean;
}

/**
 * Registra saída tardia/época velha como observação descartada, quando
 * possível. É o único catch silencioso do módulo — e só porque o erro
 * original (fencing/transição) é relançado em seguida: registrar o
 * descarte nunca pode mascarar a rejeição.
 */
async function recordDiscarded(
  store: RunStorePort,
  run: RunRecord,
  attempted: { type: RunEventType; epoch: number }
): Promise<void> {
  try {
    await appendRunEventInner(store, {
      runId: run.id,
      epoch: run.epoch,
      type: "observation",
      actor: "harness",
      payload: {
        discarded: true,
        attemptedType: attempted.type,
        attemptedEpoch: attempted.epoch,
        currentEpoch: run.epoch,
        runStatus: run.status,
      },
    });
  } catch {
    /* descarte não registrável (ex.: corrida) — a rejeição original vale */
  }
}

async function appendRunEventInner(
  store: RunStorePort,
  input: AppendRunEventInput
): Promise<AppendRunEventResult> {
  const payload = sanitizeRunPayload(input.payload);
  if (input.type === "run_completed") {
    const evidence = payload.evidence;
    const hasEvidence =
      (Array.isArray(evidence) && evidence.length > 0) ||
      (typeof evidence === "string" && evidence.trim().length > 0);
    if (!hasEvidence) {
      throw new RunTransitionError(
        "running",
        "run_completed",
        "run_completed exige evidência anexada (payload.evidence)"
      );
    }
  }

  let lastConflict: Error | null = null;
  for (let attempt = 0; attempt < MAX_APPEND_ATTEMPTS; attempt++) {
    const run = await store.getRun(input.runId);
    if (!run) throw new RunNotFoundError(input.runId);

    if (input.idempotencyKey) {
      const existing = await store.getEventByIdempotencyKey(
        input.runId,
        input.idempotencyKey
      );
      if (existing) return { event: existing, run, duplicate: true };
    }

    if (input.epoch !== run.epoch) {
      await recordDiscarded(store, run, { type: input.type, epoch: input.epoch });
      throw new StaleRunEpochError(input.runId, input.epoch, run.epoch);
    }

    const pendingGate = await store.getPendingGate(input.runId);

    let next: ReturnType<typeof nextRunFoldState>;
    try {
      next = nextRunFoldState(
        {
          status: run.status,
          pendingGateKind: pendingGate?.kind ?? null,
          epoch: run.epoch,
          lastSeq: run.lastSeq,
        },
        {
          type: input.type,
          gateKind: input.gateKind ?? pendingGate?.kind ?? null,
          discarded: payload.discarded === true,
        }
      );
    } catch (err) {
      if (err instanceof RunTransitionError && isTerminalRunStatus(run.status)) {
        await recordDiscarded(store, run, { type: input.type, epoch: input.epoch });
      }
      throw err;
    }

    // Terminal com gate pendente: cancela o gate na mesma transação,
    // salvo se o chamador já mandou uma operação de gate explícita.
    let gateOp = input.gateOp ?? null;
    if (!gateOp && isTerminalRunStatus(next.status) && pendingGate) {
      gateOp = { kind: "close", gateId: pendingGate.id, status: "cancelled" };
    }

    const eventId = randomUUID();
    try {
      const result = await store.commitAppend({
        runId: run.id,
        expectedEpoch: run.epoch,
        expectedStatus: run.status,
        expectedLastSeq: run.lastSeq,
        advanceEpoch: input.advanceEpoch === true,
        newStatus: next.status,
        event: {
          id: eventId,
          type: input.type,
          actor: input.actor ?? "harness",
          correlationId: input.correlationId ?? null,
          idempotencyKey: input.idempotencyKey ?? null,
          payload:
            input.type === "gate_opened" && input.gateKind
              ? { ...payload, gateKind: input.gateKind }
              : payload,
        },
        gateOp,
        dod: input.dod,
        budget: input.budget,
      });
      if (!result.committed) {
        lastConflict = new Error(`CAS de run em conflito: ${run.id}`);
        continue; // relê estado fresco e revalida (fencing/transição)
      }
    } catch (err) {
      if (isUniqueViolation(err)) {
        // Corrida: ou a idempotência já gravou (devolve o existente),
        // ou seq/gate colidiu — relê e tenta de novo com estado fresco.
        if (input.idempotencyKey) {
          const existing = await store.getEventByIdempotencyKey(
            input.runId,
            input.idempotencyKey
          );
          if (existing) {
            const fresh = await store.getRun(input.runId);
            if (!fresh) throw new RunNotFoundError(input.runId);
            return { event: existing, run: fresh, duplicate: true };
          }
        }
        lastConflict = err instanceof Error ? err : new Error(String(err));
        continue;
      }
      throw err; // falha fechada: erro de escrita lança
    }

    const updated = await store.getRun(input.runId);
    if (!updated) throw new RunNotFoundError(input.runId);
    const events = await store.listEvents(input.runId);
    const event = events.find((e) => e.id === eventId);
    if (!event) {
      throw new Error(`evento de run não encontrado após commit: ${eventId}`);
    }
    return { event, run: updated, duplicate: false };
  }
  throw lastConflict ?? new Error(`append de run esgotou tentativas: ${input.runId}`);
}

/** Append tipado com fencing, máquina fechada e transação evento+status. */
export async function appendRunEvent(
  store: RunStorePort,
  input: AppendRunEventInput
): Promise<AppendRunEventResult> {
  return appendRunEventInner(store, input);
}

export async function createRun(
  store: RunStorePort,
  input: {
    userId: string | null;
    botId: string | null;
    conversationId: string | null;
    objective: string;
    createdBy?: string;
    supersedesRunId?: string | null;
    dod?: Record<string, unknown>;
    budget?: Record<string, unknown>;
    actor?: RunActor;
    correlationId?: string | null;
    payload?: Record<string, unknown>;
  }
): Promise<RunRecord> {
  return store.createRun({
    id: randomUUID(),
    userId: input.userId,
    botId: input.botId,
    conversationId: input.conversationId,
    objective: input.objective.slice(0, 500),
    createdBy: input.createdBy ?? "harness",
    supersedesRunId: input.supersedesRunId ?? null,
    dod: sanitizeRunPayload(input.dod),
    budget: sanitizeRunPayload(input.budget),
    firstEvent: {
      id: randomUUID(),
      actor: input.actor ?? "harness",
      correlationId: input.correlationId ?? null,
      idempotencyKey: null,
      payload: sanitizeRunPayload({
        objective: input.objective.slice(0, 500),
        ...(input.supersedesRunId
          ? { supersedesRunId: input.supersedesRunId }
          : {}),
        ...input.payload,
      }),
    },
  });
}

function buildCreateRunInput(input: Parameters<typeof createRun>[1]): CreateRunInput {
  return {
    id: randomUUID(), userId: input.userId, botId: input.botId,
    conversationId: input.conversationId, objective: input.objective.slice(0, 500),
    createdBy: input.createdBy ?? "harness", supersedesRunId: input.supersedesRunId ?? null,
    dod: sanitizeRunPayload(input.dod), budget: sanitizeRunPayload(input.budget),
    firstEvent: { id: randomUUID(), actor: input.actor ?? "harness",
      correlationId: input.correlationId ?? null, idempotencyKey: null,
      payload: sanitizeRunPayload({ objective: input.objective.slice(0, 500),
        ...(input.supersedesRunId ? { supersedesRunId: input.supersedesRunId } : {}), ...input.payload }) },
  };
}

/** PR-1 F3: supersede+criar numa transação só; conflito = corrida, chamador relê vencedor. */
export async function supersedeAndCreateRun(
  store: RunStorePort,
  input: { run: RunRecord; reason: string; actor?: RunActor; create: Parameters<typeof createRun>[1] }
): Promise<{ committed: true; run: RunRecord } | { committed: false; reason: "conflict" }> {
  const pendingGate = await store.getPendingGate(input.run.id);
  const next = nextRunFoldState(
    { status: input.run.status, pendingGateKind: pendingGate?.kind ?? null, epoch: input.run.epoch, lastSeq: input.run.lastSeq },
    { type: "run_superseded", gateKind: pendingGate?.kind ?? null }
  );
  return store.commitSupersedeAndCreate({
    supersede: {
      runId: input.run.id, expectedEpoch: input.run.epoch, expectedStatus: input.run.status,
      expectedLastSeq: input.run.lastSeq, advanceEpoch: false, newStatus: next.status,
      event: { id: randomUUID(), type: "run_superseded", actor: input.actor ?? "user",
        correlationId: null, idempotencyKey: null, payload: { reason: input.reason } },
      gateOp: pendingGate ? { kind: "close", gateId: pendingGate.id, status: "cancelled" } : null,
    },
    create: buildCreateRunInput({ ...input.create, supersedesRunId: input.run.id }),
  });
}

/**
 * Abre gate (1 pendente por run). Reabrir o MESMO gate (kind+platform)
 * é idempotente e devolve o existente sem novo evento; gate diferente
 * com um pendente lança GateAlreadyPendingError (falha fechada).
 */
export async function openGate(
  store: RunStorePort,
  input: {
    runId: string;
    epoch: number;
    kind: GateKind;
    platform: string | null;
    origin: string | null;
    accountLabel?: string | null;
    expiresAt?: Date | null;
    actor?: RunActor;
    payload?: Record<string, unknown>;
    correlationId?: string | null;
    idempotencyKey?: string | null;
  }
): Promise<{ gate: GateRecord; alreadyOpen: boolean }> {
  const pending = await store.getPendingGate(input.runId);
  if (pending) {
    if (pending.kind === input.kind && pending.platform === input.platform) {
      return { gate: pending, alreadyOpen: true };
    }
    throw new GateAlreadyPendingError(input.runId, pending);
  }
  const gateId = randomUUID();
  try {
    await appendRunEventInner(store, {
      runId: input.runId,
      epoch: input.epoch,
      type: "gate_opened",
      actor: input.actor ?? "harness",
      gateKind: input.kind,
      correlationId: input.correlationId ?? null,
      idempotencyKey: input.idempotencyKey ?? null,
      payload: {
        platform: input.platform,
        origin: input.origin,
        ...(input.accountLabel ? { accountLabel: input.accountLabel } : {}),
        ...input.payload,
        // Identidade do gate no log (Fatia B): a leitura do card acha o
        // motivo DESTE gate pelo payload, nunca por janela de eventos.
        // Depois do spread: payload do chamador não forja outro gateId.
        gateId,
      },
      gateOp: {
        kind: "open",
        gate: {
          id: gateId,
          kind: input.kind,
          platform: input.platform,
          origin: input.origin,
          accountLabel: input.accountLabel ?? null,
          expiresAt: input.expiresAt ?? null,
        },
      },
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      const raced = await store.getPendingGate(input.runId);
      if (raced && raced.kind === input.kind && raced.platform === input.platform) {
        return { gate: raced, alreadyOpen: true };
      }
      if (raced) throw new GateAlreadyPendingError(input.runId, raced);
    }
    throw err;
  }
  const gate = await store.getPendingGate(input.runId);
  if (!gate) throw new Error(`gate não encontrado após abertura: ${input.runId}`);
  return { gate, alreadyOpen: false };
}

/**
 * Fecha o gate pendente (resolved/cancelled/expired). Sem gate
 * pendente é no-op idempotente (devolução de controle chama sempre).
 * Com `expectedGateId` (Fatia B: cancelamento/expiração por identidade),
 * pendente DIFERENTE do esperado NÃO fecha — devolve closed:false e o
 * chamador relê para responder o conflito nomeado.
 */
export async function closeGate(
  store: RunStorePort,
  input: {
    runId: string;
    epoch: number;
    outcome: Exclude<GateStatus, "pending">;
    actor?: RunActor;
    payload?: Record<string, unknown>;
    correlationId?: string | null;
    idempotencyKey?: string | null;
    expectedGateId?: string;
  }
): Promise<{ closed: boolean }> {
  const pending = await store.getPendingGate(input.runId);
  if (!pending) return { closed: false };
  if (input.expectedGateId && pending.id !== input.expectedGateId) {
    return { closed: false };
  }
  await appendRunEventInner(store, {
    runId: input.runId,
    epoch: input.epoch,
    type: input.outcome === "resolved" ? "gate_resolved" : "gate_cancelled",
    actor: input.actor ?? "harness",
    gateKind: pending.kind,
    correlationId: input.correlationId ?? null,
    idempotencyKey: input.idempotencyKey ?? null,
    payload: {
      platform: pending.platform,
      gateOutcome: input.outcome,
      ...input.payload,
      gateId: pending.id,
    },
    gateOp: { kind: "close", gateId: pending.id, status: input.outcome },
  });
  return { closed: true };
}

/** Fold do log persistido — prova de que o cache (status/last_seq) bate. */
export async function foldPersistedRun(store: RunStorePort, runId: string) {
  const events = await store.listEvents(runId);
  return foldRunEvents(
    events.map((e) => ({
      seq: e.seq,
      epoch: e.epoch,
      type: e.type,
      payload: e.payload,
    }))
  );
}

// ---------------------------------------------------------------------------
// Implementação Drizzle (produção: Neon HTTP via batch transacional;
// testes pg: transação interativa do driver node-postgres).
// ---------------------------------------------------------------------------

type QueryHost = Pick<Db, "insert" | "update" | "select">;

function toRunRecord(row: typeof runs.$inferSelect): RunRecord {
  return {
    id: row.id,
    userId: row.userId,
    botId: row.botId,
    conversationId: row.conversationId,
    objective: row.objective,
    status: row.status as RunStatus,
    epoch: row.epoch,
    createdBy: row.createdBy,
    supersedesRunId: row.supersedesRunId,
    dod: (row.dod ?? {}) as Record<string, unknown>,
    budget: (row.budget ?? {}) as Record<string, unknown>,
    lastSeq: Number(row.lastSeq),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    finishedAt: row.finishedAt,
  };
}

function toEventRecord(row: typeof runEvents.$inferSelect): RunEventRecord {
  return {
    id: row.id,
    runId: row.runId,
    epoch: row.epoch,
    seq: Number(row.seq),
    type: row.type as RunEventType,
    actor: row.actor as RunActor,
    correlationId: row.correlationId,
    idempotencyKey: row.idempotencyKey,
    payload: (row.payload ?? {}) as Record<string, unknown>,
    createdAt: row.createdAt,
  };
}

function toGateRecord(row: typeof runGates.$inferSelect): GateRecord {
  return {
    id: row.id,
    runId: row.runId,
    epoch: row.epoch,
    kind: row.kind as GateKind,
    platform: row.platform,
    origin: row.origin,
    accountLabel: row.accountLabel,
    status: row.status as GateStatus,
    expiresAt: row.expiresAt,
    resolvedAt: row.resolvedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class DrizzleRunStore implements RunStorePort {
  constructor(private readonly db: Db = getDb()) {}

  /**
   * Executa o conjunto de queries atomicamente: batch transacional no
   * Neon HTTP (produção) ou transação interativa onde o driver suporta.
   * Erro em qualquer query aborta tudo — nunca escrita parcial.
   */
  private async runAtomic(
    build: (host: QueryHost) => Array<PromiseLike<unknown>>
  ): Promise<unknown[]> {
    const db = this.db as Db & {
      batch?: (queries: Array<PromiseLike<unknown>>) => Promise<unknown[]>;
    };
    // neon-http expõe batch; node-postgres (testes pg) não — lá vale a
    // transação interativa. Detectar pelo batch é o discriminador real:
    // no neon-http, db.transaction existe mas lança ao ser chamado.
    const isNeonHttp =
      typeof db.batch === "function" &&
      (db as unknown as { session?: { constructor?: { name?: string } } }).session
        ?.constructor?.name !== "NodePgSession";
    if (isNeonHttp && db.batch) {
      return db.batch(build(this.db));
    }
    return this.db.transaction(async (tx) => {
      const out: unknown[] = [];
      for (const query of build(tx as unknown as QueryHost)) {
        out.push(await query);
      }
      return out;
    });
  }

  async getRun(runId: string): Promise<RunRecord | null> {
    const rows = await this.db
      .select()
      .from(runs)
      .where(eq(runs.id, runId))
      .limit(1);
    return rows[0] ? toRunRecord(rows[0]) : null;
  }

  async findActiveRunForConversation(
    conversationId: string
  ): Promise<RunRecord | null> {
    const rows = await this.db
      .select()
      .from(runs)
      .where(
        and(
          eq(runs.conversationId, conversationId),
          notInArray(runs.status, ["completed", "failed", "stopped", "superseded"])
        )
      )
      .orderBy(desc(runs.createdAt))
      .limit(1);
    return rows[0] ? toRunRecord(rows[0]) : null;
  }

  async findLatestRunForConversation(
    conversationId: string
  ): Promise<RunRecord | null> {
    const rows = await this.db
      .select()
      .from(runs)
      .where(eq(runs.conversationId, conversationId))
      .orderBy(desc(runs.createdAt))
      .limit(1);
    return rows[0] ? toRunRecord(rows[0]) : null;
  }

  async findActiveRunForBot(botId: string): Promise<RunRecord | null> {
    const rows = await this.db
      .select()
      .from(runs)
      .where(
        and(
          eq(runs.botId, botId),
          notInArray(runs.status, ["completed", "failed", "stopped", "superseded"])
        )
      )
      .orderBy(desc(runs.createdAt))
      .limit(1);
    return rows[0] ? toRunRecord(rows[0]) : null;
  }

  async findActiveRunWithPendingGateForBot(
    botId: string
  ): Promise<RunRecord | null> {
    const rows = await this.db
      .select({ run: runs })
      .from(runs)
      .innerJoin(runGates, eq(runGates.runId, runs.id))
      .where(
        and(
          eq(runs.botId, botId),
          notInArray(runs.status, ["completed", "failed", "stopped", "superseded"]),
          eq(runGates.status, "pending")
        )
      )
      .orderBy(desc(runGates.createdAt))
      .limit(1);
    return rows[0] ? toRunRecord(rows[0].run) : null;
  }

  async listEvents(runId: string): Promise<RunEventRecord[]> {
    const rows = await this.db
      .select()
      .from(runEvents)
      .where(eq(runEvents.runId, runId))
      .orderBy(asc(runEvents.seq));
    return rows.map(toEventRecord);
  }

  async getPendingGate(runId: string): Promise<GateRecord | null> {
    const rows = await this.db
      .select()
      .from(runGates)
      .where(and(eq(runGates.runId, runId), eq(runGates.status, "pending")))
      .limit(1);
    return rows[0] ? toGateRecord(rows[0]) : null;
  }

  async getGate(gateId: string): Promise<GateRecord | null> {
    const rows = await this.db
      .select()
      .from(runGates)
      .where(eq(runGates.id, gateId))
      .limit(1);
    return rows[0] ? toGateRecord(rows[0]) : null;
  }

  async getEventByIdempotencyKey(
    runId: string,
    idempotencyKey: string
  ): Promise<RunEventRecord | null> {
    const rows = await this.db
      .select()
      .from(runEvents)
      .where(
        and(
          eq(runEvents.runId, runId),
          eq(runEvents.idempotencyKey, idempotencyKey)
        )
      )
      .limit(1);
    return rows[0] ? toEventRecord(rows[0]) : null;
  }

  async createRun(input: CreateRunInput): Promise<RunRecord> {
    const now = new Date();
    await this.runAtomic((host) => [
      host.insert(runs).values({
        id: input.id,
        userId: input.userId,
        botId: input.botId,
        conversationId: input.conversationId,
        objective: input.objective,
        status: "queued",
        epoch: 1,
        createdBy: input.createdBy,
        supersedesRunId: input.supersedesRunId,
        dod: input.dod,
        budget: input.budget,
        lastSeq: 0,
        createdAt: now,
        updatedAt: now,
      }),
      host.insert(runEvents).values({
        id: input.firstEvent.id,
        runId: input.id,
        epoch: 1,
        seq: 1,
        type: "plan_updated",
        actor: input.firstEvent.actor,
        correlationId: input.firstEvent.correlationId,
        idempotencyKey: input.firstEvent.idempotencyKey,
        payload: input.firstEvent.payload,
        createdAt: now,
      }),
      host
        .update(runs)
        .set({ status: "running", lastSeq: 1, updatedAt: now })
        .where(
          and(eq(runs.id, input.id), eq(runs.status, "queued"), eq(runs.lastSeq, 0))
        ),
    ]);
    const created = await this.getRun(input.id);
    if (!created) throw new RunNotFoundError(input.id);
    return created;
  }

  async commitAppend(
    input: CommitAppendInput
  ): Promise<{ committed: true } | { committed: false; reason: "conflict" }> {
    const seq = input.expectedLastSeq + 1;
    const newEpoch = input.expectedEpoch + (input.advanceEpoch ? 1 : 0);
    const now = new Date();
    // Condição "o CAS desta escrita casou": o run está exatamente no
    // estado pós-escrita. Inserts/updates de evento e gate só acontecem
    // sob esta condição; corrida que produza o mesmo estado colide na
    // unique (run, seq) e aborta o batch inteiro.
    const casMatched = and(
      eq(runs.id, input.runId),
      eq(runs.epoch, newEpoch),
      eq(runs.status, input.newStatus),
      eq(runs.lastSeq, seq)
    );

    const results = await this.runAtomic((host) => {
      const queries: Array<PromiseLike<unknown>> = [
        host
          .update(runs)
          .set({
            status: input.newStatus,
            epoch: newEpoch,
            lastSeq: seq,
            updatedAt: now,
            ...(isTerminalRunStatus(input.newStatus) ? { finishedAt: now } : {}),
            ...(input.dod ? { dod: input.dod } : {}),
            ...(input.budget ? { budget: input.budget } : {}),
          })
          .where(
            and(
              eq(runs.id, input.runId),
              eq(runs.epoch, input.expectedEpoch),
              eq(runs.status, input.expectedStatus),
              eq(runs.lastSeq, input.expectedLastSeq)
            )
          )
          .returning({ id: runs.id }),
        host
          .insert(runEvents)
          .select(
            host
              .select({
                id: sql`${input.event.id}::uuid`.as("id"),
                runId: sql`${input.runId}::uuid`.as("runId"),
                epoch: sql`${newEpoch}::integer`.as("epoch"),
                seq: sql`${seq}::bigint`.as("seq"),
                type: sql`${input.event.type}::text`.as("type"),
                actor: sql`${input.event.actor}::text`.as("actor"),
                correlationId: sql`${input.event.correlationId}::text`.as("correlationId"),
                idempotencyKey: sql`${input.event.idempotencyKey}::text`.as("idempotencyKey"),
                payload: sql`${JSON.stringify(input.event.payload)}::jsonb`.as("payload"),
                createdAt: sql`now()`.as("createdAt"),
              })
              .from(runs)
              .where(casMatched)
          )
          .returning({ id: runEvents.id }),
      ];

      if (input.gateOp?.kind === "open") {
        const gate = input.gateOp.gate;
        queries.push(
          host
            .insert(runGates)
            .select(
              host
                .select({
                  id: sql`${gate.id}::uuid`.as("id"),
                  runId: sql`${input.runId}::uuid`.as("runId"),
                  epoch: sql`${newEpoch}::integer`.as("epoch"),
                  kind: sql`${gate.kind}::text`.as("kind"),
                  platform: sql`${gate.platform}::text`.as("platform"),
                  origin: sql`${gate.origin}::text`.as("origin"),
                  accountLabel: sql`${gate.accountLabel}::text`.as("accountLabel"),
                  status: sql`'pending'::text`.as("status"),
                  expiresAt: sql`${gate.expiresAt?.toISOString() ?? null}::timestamptz`.as("expiresAt"),
                  resolvedAt: sql`null::timestamptz`.as("resolvedAt"),
                  createdAt: sql`now()`.as("createdAt"),
                  updatedAt: sql`now()`.as("updatedAt"),
                })
                .from(runs)
                .where(casMatched)
            )
            .returning({ id: runGates.id })
        );
      } else if (input.gateOp?.kind === "close") {
        const gateOp = input.gateOp;
        queries.push(
          host
            .update(runGates)
            .set({ status: gateOp.status, resolvedAt: now, updatedAt: now })
            .where(
              and(
                eq(runGates.id, gateOp.gateId),
                eq(runGates.status, "pending"),
                exists(host.select({ one: sql`1` }).from(runs).where(casMatched))
              )
            )
            .returning({ id: runGates.id })
        );
      } else if (input.gateOp?.kind === "closePending") {
        const gateOp = input.gateOp;
        queries.push(
          host
            .update(runGates)
            .set({ status: gateOp.status, resolvedAt: now, updatedAt: now })
            .where(
              and(
                eq(runGates.runId, input.runId),
                eq(runGates.status, "pending"),
                exists(host.select({ one: sql`1` }).from(runs).where(casMatched))
              )
            )
            .returning({ id: runGates.id })
        );
      }
      return queries;
    });

    const updated = results[0] as Array<{ id: string }>;
    const inserted = results[1] as Array<{ id: string }>;
    if (updated.length === 0 || inserted.length === 0) {
      if (updated.length === 0 && inserted.length === 0) {
        return { committed: false, reason: "conflict" };
      }
      // Inconsistência impossível por construção (CAS+gate+unique na
      // mesma transação): se acontecer, é erro alto, nunca silêncio.
      throw new Error(
        `commit de run inconsistente: update=${updated.length} evento=${inserted.length} run=${input.runId}`
      );
    }
    return { committed: true };
  }
  async listActiveRunsForBot(botId: string): Promise<RunRecord[]> {
    const rows = await this.db.select().from(runs).where(and(eq(runs.botId, botId),
      notInArray(runs.status, ["completed", "failed", "stopped", "superseded"])))
      .orderBy(desc(runs.createdAt)).limit(100);
    return rows.map(toRunRecord);
  }

  async commitSupersedeAndCreate(input: {
    supersede: CommitAppendInput; create: CreateRunInput;
  }): Promise<{ committed: true; run: RunRecord } | { committed: false; reason: "conflict" }> {
    const sup = input.supersede; const seq = sup.expectedLastSeq + 1; const now = new Date();
    const casMatched = and(eq(runs.id, sup.runId), eq(runs.epoch, sup.expectedEpoch),
      eq(runs.status, sup.newStatus), eq(runs.lastSeq, seq));
    const c = input.create;
    const results = await this.runAtomic((host) => {
      const queries: Array<PromiseLike<unknown>> = [
        host.update(runs).set({ status: sup.newStatus, lastSeq: seq, updatedAt: now, finishedAt: now })
          .where(and(eq(runs.id, sup.runId), eq(runs.epoch, sup.expectedEpoch),
            eq(runs.status, sup.expectedStatus), eq(runs.lastSeq, sup.expectedLastSeq)))
          .returning({ id: runs.id }),
        host.insert(runEvents).select(host.select({
          id: sql`${sup.event.id}::uuid`.as("id"), runId: sql`${sup.runId}::uuid`.as("runId"),
          epoch: sql`${sup.expectedEpoch}::integer`.as("epoch"), seq: sql`${seq}::bigint`.as("seq"),
          type: sql`${sup.event.type}::text`.as("type"), actor: sql`${sup.event.actor}::text`.as("actor"),
          correlationId: sql`${sup.event.correlationId}::text`.as("correlationId"),
          idempotencyKey: sql`${sup.event.idempotencyKey}::text`.as("idempotencyKey"),
          payload: sql`${JSON.stringify(sup.event.payload)}::jsonb`.as("payload"),
          createdAt: sql`now()`.as("createdAt"),
        }).from(runs).where(casMatched)).returning({ id: runEvents.id }),
      ];
      if (sup.gateOp?.kind === "close") {
        const gateId = sup.gateOp.gateId;
        queries.push(host.update(runGates).set({ status: "cancelled", resolvedAt: now, updatedAt: now })
          .where(and(eq(runGates.id, gateId), eq(runGates.status, "pending"),
            exists(host.select({ one: sql`1` }).from(runs).where(casMatched))))
          .returning({ id: runGates.id }));
      }
      // Run novo só nasce se o CAS casou (exists), na mesma transação.
      queries.push(host.insert(runs).select(host.select({
        id: sql`${c.id}::uuid`.as("id"), userId: sql`${c.userId}::uuid`.as("userId"),
        botId: sql`${c.botId}::uuid`.as("botId"), conversationId: sql`${c.conversationId}::uuid`.as("conversationId"),
        objective: sql`${c.objective}::text`.as("objective"), status: sql`'queued'::text`.as("status"),
        epoch: sql`1::integer`.as("epoch"), createdBy: sql`${c.createdBy}::text`.as("createdBy"),
        supersedesRunId: sql`${c.supersedesRunId}::uuid`.as("supersedesRunId"),
        dod: sql`${JSON.stringify(c.dod)}::jsonb`.as("dod"), budget: sql`${JSON.stringify(c.budget)}::jsonb`.as("budget"),
        lastSeq: sql`0::bigint`.as("lastSeq"), createdAt: sql`now()`.as("createdAt"), updatedAt: sql`now()`.as("updatedAt"),
        finishedAt: sql`null::timestamptz`.as("finishedAt"),
      }).from(runs).where(casMatched)).returning({ id: runs.id }));
      queries.push(host.insert(runEvents).select(host.select({
        id: sql`${c.firstEvent.id}::uuid`.as("id"), runId: sql`${c.id}::uuid`.as("runId"),
        epoch: sql`1::integer`.as("epoch"), seq: sql`1::bigint`.as("seq"),
        type: sql`'plan_updated'::text`.as("type"), actor: sql`${c.firstEvent.actor}::text`.as("actor"),
        correlationId: sql`${c.firstEvent.correlationId}::text`.as("correlationId"),
        idempotencyKey: sql`${c.firstEvent.idempotencyKey}::text`.as("idempotencyKey"),
        payload: sql`${JSON.stringify(c.firstEvent.payload)}::jsonb`.as("payload"),
        createdAt: sql`now()`.as("createdAt"),
      }).from(runs).where(eq(runs.id, c.id))).returning({ id: runEvents.id }));
      queries.push(host.update(runs).set({ status: "running", lastSeq: 1, updatedAt: now })
        .where(and(eq(runs.id, c.id), eq(runs.status, "queued"), eq(runs.lastSeq, 0)))
        .returning({ id: runs.id }));
      return queries;
    });
    const updated = results[0] as Array<{ id: string }>;
    if (updated.length === 0) return { committed: false, reason: "conflict" };
    const created = await this.getRun(c.id);
    if (!created) throw new RunNotFoundError(c.id);
    return { committed: true, run: created };
  }

  async updateRunBudgetCas(
    input: UpdateRunBudgetCasInput
  ): Promise<{ updated: true } | { updated: false; reason: "conflict" }> {
    // UPDATE único = atômico por si; sem batch/transação. budget é
    // jsonb NOT NULL (schema-runs), então a igualdade nunca cai em NULL.
    const updated = await this.db
      .update(runs)
      .set({ budget: input.budget })
      .where(
        and(
          eq(runs.id, input.runId),
          eq(runs.epoch, input.expectedEpoch),
          eq(runs.lastSeq, input.expectedLastSeq),
          sql`${runs.budget} = ${JSON.stringify(input.expectedBudget)}::jsonb`
        )
      )
      .returning({ id: runs.id });
    return updated.length > 0
      ? { updated: true as const }
      : { updated: false as const, reason: "conflict" as const };
  }
}

let defaultStore: RunStorePort | null = null;

/** Store de produção (singleton preguiçoso; getDb por chamada é barato). */
export function getRunStore(): RunStorePort {
  if (!defaultStore) defaultStore = new DrizzleRunStore(getDb());
  return defaultStore;
}

/** Injeção para testes de integração do loop (fake fiel). */
export function setRunStoreForTests(store: RunStorePort | null): void {
  defaultStore = store;
}

// Re-export para quem só importa o store não precisar do domínio.
export { RunTransitionError, StaleRunEpochError };
