/**
 * RUNS — objeto "missão esperando" (Fatia A do plano
 * plano-arquitetura-loop-gate-card-2026-12-20, §4.1/§5.1).
 *
 * Princípio: um run, um log, uma verdade. `runs.status` é cache da
 * redução (fold) de `run_events`, atualizado na mesma transação da
 * escrita do evento. Nenhuma transição por texto do modelo: só por
 * evento tipado do harness, validado aqui (máquina fechada).
 *
 * Este módulo é PURO (sem banco, sem IO): máquina de estados, fold e
 * sanitização de payload. A persistência (transação, fencing,
 * idempotência) vive em apps/web/src/lib/runs.
 */

export const RUN_STATUSES = [
  "queued",
  "running",
  "waiting_user",
  "takeover",
  "waiting_approval",
  "completed",
  "failed",
  "stopped",
  "superseded",
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const TERMINAL_RUN_STATUSES: ReadonlySet<RunStatus> = new Set([
  "completed",
  "failed",
  "stopped",
  "superseded",
]);

export function isTerminalRunStatus(status: RunStatus): boolean {
  return TERMINAL_RUN_STATUSES.has(status);
}

/** Tipos fechados de evento (§4.1). Nada fora desta lista entra no log. */
export const RUN_EVENT_TYPES = [
  "plan_updated",
  "thought",
  "tool_started",
  "tool_finished",
  "observation",
  "gate_opened",
  "gate_resolved",
  "gate_cancelled",
  "takeover_started",
  "takeover_ended",
  "message_queued",
  "message_delivered",
  "run_completed",
  "run_failed",
  "run_stopped",
  "run_superseded",
] as const;
export type RunEventType = (typeof RUN_EVENT_TYPES)[number];

export const RUN_ACTORS = ["model", "harness", "user", "tool"] as const;
export type RunActor = (typeof RUN_ACTORS)[number];

export const GATE_KINDS = [
  "login_password",
  "login_code",
  "manual_login",
  "approval",
  "challenge",
] as const;
export type GateKind = (typeof GATE_KINDS)[number];

export const GATE_STATUSES = ["pending", "resolved", "expired", "cancelled"] as const;
export type GateStatus = (typeof GATE_STATUSES)[number];

/** Estado reduzido do run: o que o fold precisa para decidir transição. */
export interface RunFoldState {
  status: RunStatus;
  /** Gate pendente (no máximo um por run); null = nenhum. */
  pendingGateKind: GateKind | null;
  epoch: number;
  lastSeq: number;
}

export const INITIAL_RUN_FOLD: RunFoldState = {
  status: "queued",
  pendingGateKind: null,
  epoch: 1,
  lastSeq: 0,
};

export class RunTransitionError extends Error {
  readonly code = "RUN_INVALID_TRANSITION";
  constructor(
    readonly from: RunStatus,
    readonly eventType: RunEventType,
    detail?: string
  ) {
    super(
      `transição inválida de run: ${from} + ${eventType}${detail ? ` (${detail})` : ""}`
    );
    this.name = "RunTransitionError";
  }
}

/** Escrita com época velha: rejeitada (fencing), nunca aplicada. */
export class StaleRunEpochError extends Error {
  readonly code = "RUN_STALE_EPOCH";
  constructor(
    readonly runId: string,
    readonly expectedEpoch: number,
    readonly currentEpoch: number
  ) {
    super(
      `escrita de época velha rejeitada no run ${runId}: época ${expectedEpoch}, vigente ${currentEpoch}`
    );
    this.name = "StaleRunEpochError";
  }
}

function waitingStatusForGate(kind: GateKind): RunStatus {
  return kind === "approval" ? "waiting_approval" : "waiting_user";
}

function statusAfterGateClosed(state: RunFoldState): RunStatus {
  // Gate fecha durante takeover: continua takeover (quem controla é o
  // lease; o gate é outra dimensão). Fora de takeover, volta a rodar.
  return state.status === "takeover" ? "takeover" : "running";
}

function statusAfterTakeoverEnded(state: RunFoldState): RunStatus {
  // Devolução com gate ainda pendente volta para a espera daquele gate —
  // takeover NÃO apaga gate (§5 Fatia B; a máquina já nasce assim).
  return state.pendingGateKind
    ? waitingStatusForGate(state.pendingGateKind)
    : "running";
}

/**
 * Máquina fechada: dado o estado reduzido e um evento tipado, devolve o
 * próximo estado reduzido ou lança RunTransitionError. `gateKind` é
 * obrigatório em gate_opened (vem da linha de `gates`, não do payload
 * livre). Eventos de registro (thought/observation/tool_finished/
 * message_*) não mudam status, mas também não entram em run terminal —
 * exceto observação de descarte (payload.discarded === true), que é o
 * registro de saída tardia/época velha sem tocar o estado.
 */
export function nextRunFoldState(
  state: RunFoldState,
  event: { type: RunEventType; gateKind?: GateKind | null; discarded?: boolean }
): RunFoldState {
  const { status } = state;
  const terminal = isTerminalRunStatus(status);
  const fail = (detail?: string): never => {
    throw new RunTransitionError(status, event.type, detail);
  };

  switch (event.type) {
    case "plan_updated":
      if (terminal) fail("run terminal não recebe plano");
      return { ...state, status: status === "queued" ? "running" : status };
    case "thought":
    case "message_queued":
    case "message_delivered":
      if (terminal) fail("run terminal não recebe registro");
      if (status === "queued") fail("run ainda não começou");
      return state;
    case "tool_started":
      // Parada dura na máquina: em waiting_user/takeover/waiting_approval
      // nenhum passo de ferramenta começa (§4.1, segurança #338).
      if (status !== "running") fail("ferramenta só começa com o run rodando");
      return state;
    case "tool_finished":
    case "observation":
      if (terminal) {
        if (event.discarded) return state;
        fail("run terminal só registra descarte");
      }
      if (status === "queued") fail("run ainda não começou");
      return state;
    case "gate_opened": {
      if (!event.gateKind) fail("gate_opened exige gateKind");
      if (state.pendingGateKind) fail("já existe gate pendente neste run");
      if (status !== "running") fail("gate só abre com o run rodando");
      return {
        ...state,
        status: waitingStatusForGate(event.gateKind!),
        pendingGateKind: event.gateKind!,
      };
    }
    case "gate_resolved":
    case "gate_cancelled": {
      if (!state.pendingGateKind) fail("nenhum gate pendente para fechar");
      if (
        status !== "waiting_user" &&
        status !== "waiting_approval" &&
        status !== "takeover"
      ) {
        fail("gate pendente fora de estado de espera/takeover");
      }
      return { ...state, status: statusAfterGateClosed(state), pendingGateKind: null };
    }
    case "takeover_started":
      if (status !== "running" && status !== "waiting_user" && status !== "waiting_approval") {
        fail("takeover só a partir de running/espera");
      }
      return { ...state, status: "takeover" };
    case "takeover_ended":
      if (status !== "takeover") fail("devolução sem takeover ativo");
      return { ...state, status: statusAfterTakeoverEnded(state) };
    case "run_completed":
      // Conclusão exige o run rodando (evidência é validada na escrita);
      // completar a partir de espera apagaria um gate sem resolver.
      if (status !== "running") fail("conclusão só a partir de running");
      return { ...state, status: "completed", pendingGateKind: null };
    case "run_failed":
      if (terminal || status === "queued") fail("falha só de run ativo");
      return { ...state, status: "failed", pendingGateKind: null };
    case "run_stopped":
    case "run_superseded":
      if (terminal) fail("run já terminal");
      return {
        ...state,
        status: event.type === "run_stopped" ? "stopped" : "superseded",
        pendingGateKind: null,
      };
    default: {
      const _exhaustive: never = event.type;
      return fail(`tipo desconhecido: ${String(_exhaustive)}`);
    }
  }
}

export interface RunEventLike {
  seq: number;
  epoch: number;
  type: RunEventType;
  gateKind?: GateKind | null;
  payload?: Record<string, unknown> | null;
}

/**
 * Fold: estado atual = redução do log em ordem de seq. Lança se o log
 * contiver transição inválida (log corrompido é erro, nunca chute).
 * `runs.status`/`last_seq`/`epoch` têm de ser iguais a este fold —
 * os testes provam a igualdade a cada escrita.
 */
export function foldRunEvents(events: readonly RunEventLike[]): RunFoldState {
  const ordered = [...events].sort((a, b) => a.seq - b.seq);
  let state: RunFoldState = { ...INITIAL_RUN_FOLD };
  for (const event of ordered) {
    const discarded = event.payload?.discarded === true;
    const gateKind =
      event.gateKind ??
      (typeof event.payload?.gateKind === "string" &&
      (GATE_KINDS as readonly string[]).includes(event.payload.gateKind)
        ? (event.payload.gateKind as GateKind)
        : null);
    state = nextRunFoldState(state, { type: event.type, gateKind, discarded });
    state = { ...state, epoch: Math.max(state.epoch, event.epoch), lastSeq: event.seq };
  }
  return state;
}

// ---------------------------------------------------------------------------
// Payload sem segredo (§4.1): o log nunca carrega senha/código/token nem
// URL longa com query. Sanitização na ESCRITA, uma vez, num lugar só.
// ---------------------------------------------------------------------------

const SECRET_KEY_RE =
  /pass(word)?|senha|token|secret|credential|authorization|cookie|api[_-]?key|otp|codigo|code/i;
const MAX_PAYLOAD_STRING = 500;
const MAX_PAYLOAD_DEPTH = 4;
const MAX_PAYLOAD_ITEMS = 20;

/** URL → origem + caminho curto, sem query/fragmento (query carrega segredo). */
export function safeUrlForRunLog(raw: string): string {
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "[url omitida]";
    const path = url.pathname.length > 80 ? `${url.pathname.slice(0, 80)}…` : url.pathname;
    return `${url.origin}${path === "/" ? "" : path}`;
  } catch {
    return raw.length > MAX_PAYLOAD_STRING ? `${raw.slice(0, MAX_PAYLOAD_STRING)}…` : raw;
  }
}

export function originOfUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

/** Plataforma = host sem www (ex.: kiwify.com.br). Null se não for URL http(s). */
export function platformOfUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

function sanitizeValue(value: unknown, depth: number): unknown {
  if (typeof value === "string") {
    const trimmed = value.trim();
    const safe = /^https?:\/\//i.test(trimmed) ? safeUrlForRunLog(trimmed) : trimmed;
    return safe.length > MAX_PAYLOAD_STRING
      ? `${safe.slice(0, MAX_PAYLOAD_STRING)}…`
      : safe;
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    if (depth >= MAX_PAYLOAD_DEPTH) return "[…]";
    return value.slice(0, MAX_PAYLOAD_ITEMS).map((v) => sanitizeValue(v, depth + 1));
  }
  if (typeof value === "object") {
    if (depth >= MAX_PAYLOAD_DEPTH) return { truncated: true };
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY_RE.test(key)) continue; // segredo nunca entra no log
      out[key] = sanitizeValue(v, depth + 1);
    }
    return out;
  }
  return null;
}

/** Payload tipado e sem segredo, pronto para `run_events.payload`. */
export function sanitizeRunPayload(
  payload: Record<string, unknown> | null | undefined
): Record<string, unknown> {
  if (!payload) return {};
  return sanitizeValue(payload, 0) as Record<string, unknown>;
}
