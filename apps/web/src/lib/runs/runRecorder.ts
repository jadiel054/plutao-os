/**
 * RUN RECORDER — ponte loop atual → runs/run_events/gates (Fatia A).
 *
 * O loop velho (computerAgentTool/computerFlow/buildRunner, chat
 * principal + sala/Bot Loja) passa a criar o run e registrar eventos
 * tipados EM PARALELO: a leitura de card/gate continua a velha até a
 * Fatia B, a UX não muda, e a segurança da #338 fica intacta (host
 * manual vira gate manual_login; senha/código nunca entram no payload).
 *
 * Falha fechada: erro de leitura/escrita de estado LANÇA (ou vira
 * toolFailure nomeado no passo) — o loop nunca executa ação fingindo
 * que registrou. Ordem de produção: migration 0057 aplicada ANTES do
 * merge/deploy deste código (ver PENDING_MIGRATIONS.md).
 */
import {
  isTerminalRunStatus,
  originOfUrl,
  platformOfUrl,
  RunTransitionError,
  StaleRunEpochError,
  type GateKind,
} from "@plutao/domain";
import {
  appendRunEvent,
  closeGate,
  createRun,
  getRunStore,
  openGate,
  supersedeAndCreateRun,
  type RunRecord,
  type RunStorePort,
} from "./runStore";

export type { RunRecord };

/**
 * TTL padrão do gate de login (Fatia B): espera não é eterna — passado
 * o prazo, a leitura fecha o gate como `expired` (lazy expiry em
 * gateView) e o run volta a rodar. Gate pré-Fatia B sem expiresAt não
 * expira sozinho (legado); todo gate novo nasce com prazo.
 */
export const GATE_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Passo tardio barrado pelo fencing: stop ou redirecionar ("Enviar
 * agora") registrados DEPOIS que este fluxo começou. O passo não
 * executa, não abre gate e não grava checkpoint — quem chama nomeia
 * a parada/redirecionamento na tela, sem mensagem genérica.
 */
export class RunFencedError extends Error {
  constructor(
    readonly kind: "stopped" | "steer" | "superseded",
    message: string
  ) {
    super(message);
    this.name = "RunFencedError";
  }
}

export const RUN_STOPPED_MESSAGE =
  "Parei porque você pediu para parar — nenhum passo novo foi executado depois do seu pedido. Me peça para continuar que eu retomo a tarefa, sem repetir o pedido.";
export const RUN_STEER_MESSAGE =
  "Redirecionei a execução para a sua mensagem nova — o passo anterior foi interrompido e nada mais dele foi executado.";

function isUniqueViolation(err: unknown): boolean {
  const msg = err instanceof Error ? `${err.message} ${String(err.cause ?? "")}` : String(err);
  return /unique|duplicate|23505/i.test(msg);
}

/** Kind do gate a partir da intervenção velha + método/host manual. */
export function gateKindForIntervention(input: {
  kind: "login" | "challenge" | "confirmation" | undefined;
  manualOnly?: boolean;
  method?: "email_password" | "email_code" | null;
}): GateKind {
  if (input.kind === "challenge") return "challenge";
  if (input.kind === "confirmation") return "approval";
  if (input.manualOnly) return "manual_login";
  return input.method === "email_code" ? "login_code" : "login_password";
}

async function supersedeRun(
  store: RunStorePort,
  run: RunRecord,
  reason: string,
  actor: "user" | "harness" = "user"
): Promise<RunRecord> {
  const { run: updated } = await appendRunEvent(store, {
    runId: run.id,
    epoch: run.epoch,
    type: "run_superseded",
    actor,
    payload: { reason },
  });
  return updated;
}

/**
 * Run vigente da conversa para o passo atual: reusa o ativo; pedido
 * novo explícito (ou troca de bot) supersede o anterior de forma
 * explícita e cria run novo ligado por supersedes_run_id.
 */
export async function ensureRunForStep(input: {
  userId: string | null;
  botId: string | null;
  conversationId: string;
  objective: string;
  explicitNewRequest?: boolean;
  /**
   * Início do fluxo que está executando este passo. Stop/steer
   * registrados depois dele barram o passo tardio (RunFencedError):
   * sem isto, passo que chega após o stop criava run NOVO (o parado
   * é terminal) e executava/formava gate pós-stop, e passo após o
   * steer reusava o run com a época fresca, furando o fencing.
   * Pedido novo posterior ao stop/steer tem início depois do evento
   * e não é barrado.
   */
  flowStartedAtMs?: number;
  store?: RunStorePort;
}): Promise<RunRecord> {
  const store = input.store ?? getRunStore();
  if (input.flowStartedAtMs !== undefined) {
    const latest =
      (await store.findActiveRunForConversation(input.conversationId)) ??
      (await store.findLatestRunForConversation(input.conversationId));
    if (latest) {
      if (
        latest.status === "stopped" &&
        latest.updatedAt.getTime() > input.flowStartedAtMs
      ) {
        throw new RunFencedError("stopped", RUN_STOPPED_MESSAGE);
      }
      const events = await store.listEvents(latest.id);
      const fence = events.find(
        (event) =>
          event.createdAt.getTime() > input.flowStartedAtMs! &&
          (event.type === "run_stopped" ||
            (event.type === "message_queued" &&
              event.payload?.mode === "steer"))
      );
      if (fence) {
        throw new RunFencedError(
          fence.type === "run_stopped" ? "stopped" : "steer",
          fence.type === "run_stopped" ? RUN_STOPPED_MESSAGE : RUN_STEER_MESSAGE
        );
      }
    }
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    const active = await store.findActiveRunForConversation(input.conversationId);
    if (active && !input.explicitNewRequest && active.botId === input.botId) return active;
    if (!active) {
      const latest = await store.findLatestRunForConversation(input.conversationId);
      try {
        return await createRun(store, { userId: input.userId, botId: input.botId,
          conversationId: input.conversationId, objective: input.objective, createdBy: "user",
          supersedesRunId: latest?.status === "superseded" ? latest.id : null });
      } catch (err) {
        if (isUniqueViolation(err)) {
          const raced = await store.findActiveRunForConversation(input.conversationId);
          if (raced) return raced;
          continue;
        }
        throw err;
      }
    }
    // F3: supersede+criar atômico; corrida vira reuso do vencedor.
    try {
      const result = await supersedeAndCreateRun(store, { run: active,
        reason: input.explicitNewRequest ? "pedido novo explícito substituiu o run anterior" : "bot da conversa mudou; run anterior substituído",
        create: { userId: input.userId, botId: input.botId, conversationId: input.conversationId,
          objective: input.objective, createdBy: "user" } });
      if (result.committed) return result.run;
    } catch (err) {
      if (!isUniqueViolation(err) && !(err instanceof RunTransitionError) && !(err instanceof StaleRunEpochError)) throw err;
    }
    const raced = await store.findActiveRunForConversation(input.conversationId);
    if (raced && raced.id !== active.id) return raced;
  }
  throw new Error("não foi possível garantir run vigente após corridas de supersede");
}

/** Supersede o run vigente da conversa (pedido novo sobre gate velho). */
export async function supersedeActiveRunForConversation(
  conversationId: string,
  reason: string,
  store: RunStorePort = getRunStore()
): Promise<RunRecord | null> {
  const active = await store.findActiveRunForConversation(conversationId);
  if (!active) return null;
  return supersedeRun(store, active, reason);
}

/**
 * Supersede um run POR IDENTIDADE (Fatia B): o gate pendente pode viver
 * no run do bot em outra conversa — pedido novo substitui ESSE run, não
 * o que estiver na conversa atual. Run já terminal/inexistente: no-op.
 */
export async function supersedeRunById(
  runId: string,
  reason: string,
  store: RunStorePort = getRunStore()
): Promise<RunRecord | null> {
  const run = await store.getRun(runId);
  if (!run || isTerminalRunStatus(run.status)) return run;
  try { return await supersedeRun(store, run, reason); }
  catch (err) {
    if (err instanceof RunTransitionError || err instanceof StaleRunEpochError) {
      const current = await store.getRun(runId);
      if (current && isTerminalRunStatus(current.status)) return current;
    }
    throw err;
  }
}

export async function recordToolStarted(
  run: RunRecord,
  input: {
    stepId: string;
    actionKind: string;
    objective?: string;
    currentStep?: string;
    pageUrl?: string | null;
    store?: RunStorePort;
  }
): Promise<RunRecord> {
  const store = input.store ?? getRunStore();
  const { run: updated } = await appendRunEvent(store, {
    runId: run.id,
    epoch: run.epoch,
    type: "tool_started",
    actor: "tool",
    correlationId: input.stepId,
    idempotencyKey: `${input.stepId}:tool_started`,
    payload: {
      tool: "computer",
      actionKind: input.actionKind,
      objective: input.objective,
      currentStep: input.currentStep,
      pageUrl: input.pageUrl ?? undefined,
    },
  });
  return updated;
}

/**
 * Fim do passo. Se o run foi superseded/parado no meio do passo, a
 * saída tardia é registrada como descartada pelo fencing e devolvemos
 * { discarded: true } — nunca aplicada ao run novo, nunca silenciosa.
 * Outro erro de escrita lança (falha fechada).
 */
export async function recordToolFinished(
  run: RunRecord,
  input: {
    stepId: string;
    actionKind: string;
    ok: boolean;
    status?: string;
    error?: string;
    pageUrl?: string | null;
    pageTitle?: string | null;
    store?: RunStorePort;
  }
): Promise<{ run: RunRecord; discarded: boolean }> {
  const store = input.store ?? getRunStore();
  try {
    const { run: updated } = await appendRunEvent(store, {
      runId: run.id,
      epoch: run.epoch,
      type: "tool_finished",
      actor: "tool",
      correlationId: input.stepId,
      idempotencyKey: `${input.stepId}:tool_finished`,
      payload: {
        tool: "computer",
        actionKind: input.actionKind,
        ok: input.ok,
        status: input.status,
        error: input.error,
        pageUrl: input.pageUrl ?? undefined,
        pageTitle: input.pageTitle ?? undefined,
      },
    });
    return { run: updated, discarded: false };
  } catch (err) {
    if (err instanceof StaleRunEpochError || err instanceof RunTransitionError) {
      const current = await store.getRun(run.id);
      return { run: current ?? run, discarded: true };
    }
    throw err;
  }
}

export async function recordObservation(
  run: RunRecord,
  payload: Record<string, unknown>,
  store: RunStorePort = getRunStore()
): Promise<RunRecord> {
  const { run: updated } = await appendRunEvent(store, {
    runId: run.id,
    epoch: run.epoch,
    type: "observation",
    actor: "harness",
    payload,
  });
  return updated;
}

/**
 * O snapshot do passo ainda é o vigente? Stop (terminal), supersede
 * ou steer (época subiu) durante a ação = saída tardia descartada:
 * nada de checkpoint/gate/intervenção depois disso.
 */
export async function runFenceState(
  run: { id: string; epoch: number },
  store: RunStorePort = getRunStore()
): Promise<{ fenced: boolean; kind: "stopped" | "steer" | "superseded" | null; run: RunRecord | null }> {
  const current = await store.getRun(run.id);
  if (!current) return { fenced: true, kind: "superseded", run: null };
  if (current.status === "stopped") {
    return { fenced: true, kind: "stopped", run: current };
  }
  if (isTerminalRunStatus(current.status)) {
    return { fenced: true, kind: "superseded", run: current };
  }
  if (current.epoch !== run.epoch) {
    return { fenced: true, kind: "steer", run: current };
  }
  return { fenced: false, kind: null, run: current };
}

/**
 * Abre o gate da intervenção (login/desafio/confirmação) no run
 * vigente, criando o run se o caminho velho chegou aqui sem um
 * (legado pré-Fatia A). Idempotente para o mesmo gate.
 */
export async function recordGateOpened(input: {
  conversationId: string;
  userId: string | null;
  botId: string | null;
  objective: string;
  gateKind: GateKind;
  pageUrl: string | null;
  reason: string;
  stepId?: string;
  run?: { id: string; epoch: number };
  store?: RunStorePort;
  /** Prazo do gate; ausente = agora + GATE_TTL_MS; null explícito = sem prazo. */
  expiresAt?: Date | null;
  /** Relógio injetável (testes de TTL/expiração). */
  now?: Date;
}): Promise<RunRecord> {
  const store = input.store ?? getRunStore();
  // Época do CHAMADOR é o fencing: reler o run e usar a época fresca
  // (como antes) deixava passo tardio pós-steer abrir gate na época
  // nova. Run parado/substituído ou época velha = gate não nasce.
  const run = input.run
    ? await store.getRun(input.run.id).then((found) => {
        if (!found) throw new Error(`run não encontrado: ${input.run!.id}`);
        if (found.status === "stopped") {
          throw new RunFencedError("stopped", RUN_STOPPED_MESSAGE);
        }
        if (isTerminalRunStatus(found.status)) {
          throw new RunFencedError("superseded", RUN_STEER_MESSAGE);
        }
        if (found.epoch !== input.run!.epoch) {
          throw new RunFencedError("steer", RUN_STEER_MESSAGE);
        }
        return found;
      })
    :
    (await ensureRunForStep({
      userId: input.userId,
      botId: input.botId,
      conversationId: input.conversationId,
      objective: input.objective,
      store,
    }));
  await openGate(store, {
    runId: run.id,
    epoch: run.epoch,
    kind: input.gateKind,
    platform: platformOfUrl(input.pageUrl),
    origin: originOfUrl(input.pageUrl),
    expiresAt:
      input.expiresAt !== undefined
        ? input.expiresAt
        : new Date((input.now ?? new Date()).getTime() + GATE_TTL_MS),
    actor: "harness",
    correlationId: input.stepId ?? null,
    idempotencyKey: input.stepId ? `${input.stepId}:gate_opened` : null,
    payload: { reason: input.reason, pageUrl: input.pageUrl ?? undefined },
  });
  const updated = await store.getRun(run.id);
  if (!updated) throw new Error(`run sumiu após abrir gate: ${run.id}`);
  return updated;
}

/**
 * Passo barrado pela parada dura (gate de login pendente no caminho
 * velho): garante run+gate registrados (ponte do legado) e registra a
 * observação do bloqueio. Não cria gate duplicado.
 */
export async function recordBlockedByGate(input: {
  conversationId: string;
  userId: string | null;
  botId: string | null;
  objective: string;
  gateKind: GateKind;
  pageUrl: string | null;
  store?: RunStorePort;
  /**
   * Run do gate pendente já resolvido por identidade (Fatia B): a
   * observação do bloqueio vai NESSE run (pode ser o do bot em outra
   * conversa), sem criar run novo na conversa atual.
   */
  runId?: string | null;
}): Promise<RunRecord> {
  const store = input.store ?? getRunStore();
  if (input.runId) {
    const identified = await store.getRun(input.runId);
    if (!identified) throw new Error(`run não encontrado: ${input.runId}`);
    return recordObservation(
      identified,
      {
        blockedByGate: true,
        platform: platformOfUrl(input.pageUrl),
        pageUrl: input.pageUrl ?? undefined,
      },
      store
    );
  }
  let run = await ensureRunForStep({
    userId: input.userId,
    botId: input.botId,
    conversationId: input.conversationId,
    objective: input.objective,
    store,
  });
  const pending = await store.getPendingGate(run.id);
  if (!pending && run.status === "running") {
    run = await recordGateOpened({
      conversationId: input.conversationId,
      userId: input.userId,
      botId: input.botId,
      objective: input.objective,
      gateKind: input.gateKind,
      pageUrl: input.pageUrl,
      reason: "gate de login pendente (parada dura)",
      run,
      store,
    });
  }
  return recordObservation(
    run,
    {
      blockedByGate: true,
      platform: platformOfUrl(input.pageUrl),
      pageUrl: input.pageUrl ?? undefined,
    },
    store
  );
}

/**
 * Gate resolvido/cancelado (card, devolução, supersede). Com `runId`
 * fecha o gate DESSE run (identidade, Fatia B — o gate pode viver no
 * run do bot em outra conversa); sem ele, o run vigente da conversa.
 */
export async function recordGateClosedForConversation(input: {
  conversationId: string;
  outcome: "resolved" | "cancelled";
  actor?: "user" | "harness";
  note?: string | null;
  store?: RunStorePort;
  runId?: string | null;
  /** Só fecha se o pendente for este gate (identidade estrita). */
  expectedGateId?: string;
}): Promise<boolean> {
  const store = input.store ?? getRunStore();
  const active = input.runId
    ? await store.getRun(input.runId)
    : await store.findActiveRunForConversation(input.conversationId);
  if (!active) return false;
  const { closed } = await closeGate(store, {
    runId: active.id,
    epoch: active.epoch,
    outcome: input.outcome,
    actor: input.actor ?? "user",
    payload: input.note ? { note: input.note } : {},
    expectedGateId: input.expectedGateId,
  });
  return closed;
}

/**
 * Takeover/devolução no run vigente; repetir o mesmo estado é no-op.
 * Fatia B: sem run ativo na conversa, fallback para o run ativo do bot
 * com dono conferido (sala ≠ conversa da sessão) — assumir/devolver
 * transiciona o run DO GATE, e devolução com gate pendente volta para
 * waiting_user sem fechar o gate (R4).
 */
export type RunIdentity = { runId: string; epoch: number };
async function runByIdentity(store: RunStorePort, identity: RunIdentity): Promise<RunRecord | null> {
  const run = await store.getRun(identity.runId);
  if (!run || run.epoch !== identity.epoch || isTerminalRunStatus(run.status)) return null;
  return run;
}
export async function recordTakeoverForConversation(input: {
  conversationId: string;
  started: boolean;
  store?: RunStorePort;
  botId?: string | null;
  userId?: string | null;
  identity?: RunIdentity | null;
}): Promise<boolean> {
  const store = input.store ?? getRunStore();
  let active: RunRecord | null;
  if (input.identity) {
    active = await runByIdentity(store, input.identity);
    if (!active) return false;
  } else {
    active = await store.findActiveRunForConversation(input.conversationId);
    if (!active && input.botId && input.userId) {
      const botRun = await store.findActiveRunWithPendingGateForBot(input.botId) ?? await store.findActiveRunForBot(input.botId);
      if (botRun && botRun.userId === input.userId) active = botRun;
    }
  }
  if (!active) return false;
  if (input.started && active.status === "takeover") return true;
  if (!input.started && active.status !== "takeover") return true;
  await appendRunEvent(store, {
    runId: active.id,
    epoch: active.epoch,
    type: input.started ? "takeover_started" : "takeover_ended",
    actor: "user",
    payload: {},
  });
  return true;
}

/**
 * Desfecho que o loop velho já sabe (buildRunner browser): conclusão
 * com evidência, falha nomeada ou stop. Sem run vigente é no-op
 * (nenhum passo de navegador rodou). Conclusão a partir de espera não
 * acontece aqui: quem espera continua esperando o gate.
 */
export async function recordRunOutcomeForConversation(input: {
  conversationId: string;
  outcome: "completed" | "failed" | "stopped";
  evidence?: string[];
  reason?: string;
  store?: RunStorePort;
  identity?: RunIdentity | null;
}): Promise<boolean> {
  const store = input.store ?? getRunStore();
  // F2: com identidade, desfecho só no run/época do fluxo; fluxo velho
  // superseded é descartado, nunca conclui o run novo da conversa.
  const active = input.identity
    ? await runByIdentity(store, input.identity)
    : await store.findActiveRunForConversation(input.conversationId);
  if (!active || isTerminalRunStatus(active.status)) return false;
  if (input.outcome === "completed" && active.status !== "running") return false;
  await appendRunEvent(store, {
    runId: active.id,
    epoch: active.epoch,
    type:
      input.outcome === "completed"
        ? "run_completed"
        : input.outcome === "failed"
          ? "run_failed"
          : "run_stopped",
    actor: "harness",
    payload: {
      ...(input.evidence?.length ? { evidence: input.evidence } : {}),
      ...(input.reason ? { reason: input.reason } : {}),
    },
    ...(input.outcome === "completed" && input.evidence?.length
      ? { dod: { evidence: input.evidence } }
      : {}),
  });
  return true;
}

/** Observação no run vigente da conversa; sem run vigente é no-op. */
export async function recordObservationForConversation(
  conversationId: string,
  payload: Record<string, unknown>,
  store: RunStorePort = getRunStore(),
  identity?: RunIdentity | null
): Promise<boolean> {
  const active = identity ? await runByIdentity(store, identity)
    : await store.findActiveRunForConversation(conversationId);
  if (!active) return false;
  await recordObservation(active, payload, store);
  return true;
}

/**
 * STOP do usuário durante o fluxo (Fatia E): o run mais recente da
 * conversa está `stopped` E foi parado DEPOIS que este fluxo começou.
 * O corte por tempo é o que separa "parou esta execução" de "parou uma
 * execução anterior": pedido novo posterior ao stop tem início depois
 * do updatedAt do run parado e NÃO é barrado. Pura.
 */
export function runStoppedAfterFlowStart(
  run: Pick<RunRecord, "status" | "updatedAt"> | null,
  flowStartedAtMs: number
): boolean {
  return (
    run !== null &&
    run.status === "stopped" &&
    run.updatedAt.getTime() > flowStartedAtMs
  );
}

/**
 * Leitura do stop para o loop (topo da iteração / antes do dispatch).
 * Erro de leitura LANÇA: quem chama decide a falha fechada (no modo
 * navegador, não confirmar = não executar).
 */
export async function conversationStoppedAfter(
  conversationId: string,
  flowStartedAtMs: number,
  store: RunStorePort = getRunStore()
): Promise<boolean> {
  const latest = await store.findLatestRunForConversation(conversationId);
  return runStoppedAfterFlowStart(latest, flowStartedAtMs);
}
