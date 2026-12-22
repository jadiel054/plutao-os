/**
 * FATIA E (núcleo servidor) — fila persistida + stop.
 * R10: fila sobrevive (list após enqueue, como após reload), claim uma
 * vez só, teto 3, idempotência por clientId, steer sobe época e
 * mantém gate pendente, upgrade queue→steer pelo mesmo clientId.
 * R11: stop terminal cancela gate na mesma escrita, saída tardia é
 * descartada pelo fencing, stop sem missão ativa é idempotente.
 * Integração com FakeRunStore fiel + fake de mensagens com a mesma
 * semântica atômica da porta (insert com teto/idempotência, delete
 * só-queued).
 */
import { beforeEach, describe, expect, it } from "vitest";
import { FakeRunStore } from "@/lib/runs/fakeRunStore";
import { appendRunEvent, foldPersistedRun } from "@/lib/runs/runStore";
import {
  ensureRunForStep,
  recordGateOpened,
  recordToolFinished,
} from "@/lib/runs/runRecorder";
import { claimRunOwnership } from "@/lib/runs/runOwner";
import {
  claimServerMessage,
  discardServerMessage,
  enqueueServerMessage,
  filterQueuedFromHistory,
  listServerQueue,
  stopActiveRun,
  ServerQueueError,
  type QueuedMessageRow,
  type ServerQueueMessagePort,
} from "../serverQueueServer";

class FakeMessages implements ServerQueueMessagePort {
  conversations = new Map<string, { userId: string; botId: string | null }>();
  bots = new Map<string, string>();
  rows: QueuedMessageRow[] = [];
  private clock = 0;

  async getConversation(conversationId: string) {
    return this.conversations.get(conversationId) ?? null;
  }
  async getBotOwner(botId: string) {
    return this.bots.get(botId) ?? null;
  }
  async listQueued(conversationId: string) {
    return this.rows
      .filter(
        (r) =>
          r.conversationId === conversationId &&
          r.metadata?.queueState === "queued"
      )
      .map((r) => ({ ...r, metadata: { ...r.metadata } }));
  }
  async insertQueuedIfAllowed(
    input: Parameters<ServerQueueMessagePort["insertQueuedIfAllowed"]>[0]
  ) {
    const queued = await this.listQueued(input.conversationId);
    if (queued.length >= input.cap) return null;
    if (
      this.rows.some(
        (r) =>
          r.conversationId === input.conversationId &&
          r.metadata?.clientId === input.clientId &&
          ["queued", "delivered", "paired"].includes(
            String(r.metadata?.queueState)
          )
      )
    )
      return null;
    this.clock += 1;
    const row: QueuedMessageRow = {
      id: input.id,
      conversationId: input.conversationId,
      content: input.text,
      metadata: { ...input.metadata },
      createdAt: new Date(1_800_000_000_000 + this.clock * 1000),
    };
    this.rows.push(row);
    return { ...row };
  }
  async deleteQueued(conversationId: string, itemId: string) {
    const idx = this.rows.findIndex(
      (r) =>
        r.id === itemId &&
        r.conversationId === conversationId &&
        r.metadata?.queueState === "queued"
    );
    if (idx < 0) return null;
    const [row] = this.rows.splice(idx, 1);
    return row;
  }
  async claimQueued(
    conversationId: string,
    itemId: string,
    claim?: { claimedAt: string; claimExpiresAt: string }
  ) {
    const row = this.rows.find(
      (r) =>
        r.id === itemId &&
        r.conversationId === conversationId &&
        r.metadata?.queueState === "queued"
    );
    if (!row) return null;
    const claimedAt = claim?.claimedAt ?? new Date().toISOString();
    const claimExpiresAt =
      claim?.claimExpiresAt ??
      new Date(Date.parse(claimedAt) + 2 * 60_000).toISOString();
    row.metadata = {
      ...row.metadata,
      queueState: "delivered",
      deliveredAt: claimedAt,
      claimedAt,
      claimExpiresAt,
    };
    return { ...row, metadata: { ...row.metadata } };
  }
  async requeueExpiredClaims(conversationId: string, nowIso: string) {
    const requeued: QueuedMessageRow[] = [];
    for (const row of this.rows) {
      if (row.conversationId !== conversationId) continue;
      if (row.metadata?.queueState !== "delivered") continue;
      const expires = row.metadata?.claimExpiresAt;
      if (typeof expires !== "string" || expires > nowIso) continue;
      const { claimedAt: _c, claimExpiresAt: _e, deliveredAt: _d, ...rest } =
        row.metadata;
      row.metadata = { ...rest, queueState: "queued", requeuedAt: nowIso };
      requeued.push({ ...row, metadata: { ...row.metadata } });
    }
    return requeued;
  }
  async findByClientId(conversationId: string, clientId: string) {
    const row = this.rows.find(
      (r) =>
        r.conversationId === conversationId &&
        r.metadata?.clientId === clientId &&
        ["queued", "delivered", "paired"].includes(
          String(r.metadata?.queueState)
        )
    );
    return row ? { ...row, metadata: { ...row.metadata } } : null;
  }
  async promoteQueuedToSteer(conversationId: string, itemId: string) {
    const row = this.rows.find(
      (r) =>
        r.id === itemId &&
        r.conversationId === conversationId &&
        r.metadata?.queueState === "queued"
    );
    if (!row) return null;
    row.metadata = { ...row.metadata, queueMode: "steer" };
    return { ...row, metadata: { ...row.metadata } };
  }
  async insertStopMessageIfAbsent(
    input: Parameters<ServerQueueMessagePort["insertStopMessageIfAbsent"]>[0]
  ) {
    const existing = this.rows.find((r) => {
      if (r.conversationId !== input.conversationId) return false;
      const ids = [
        r.metadata?.stopRunId,
        ...(Array.isArray(r.metadata?.stopRunIds)
          ? (r.metadata.stopRunIds as unknown[])
          : []),
      ];
      return ids.some((id) => typeof id === "string" && input.runIds.includes(id));
    });
    if (existing) return { ...existing, metadata: { ...existing.metadata } };
    this.clock += 1;
    const row: QueuedMessageRow = {
      id: input.id,
      conversationId: input.conversationId,
      content: input.content,
      metadata: { ...input.metadata },
      createdAt: new Date(1_800_000_000_000 + this.clock * 1000),
    };
    this.rows.push(row);
    return { ...row };
  }
}

const USER = "user-1";
const CONV = "conv-1";

let store: FakeRunStore;
let messages: FakeMessages;

function deps() {
  return { messagesPort: messages, runStore: store };
}

async function seedRunWithGate() {
  const run = await ensureRunForStep({
    userId: USER,
    botId: null,
    conversationId: CONV,
    objective: "ver produtos na Kiwify",
    explicitNewRequest: true,
    store,
  });
  await recordGateOpened({
    conversationId: CONV,
    userId: USER,
    botId: null,
    objective: "ver produtos na Kiwify",
    gateKind: "login_password",
    pageUrl: "https://dashboard.kiwify.com.br/login",
    reason: "login pendente",
    run,
    store,
  });
  const gate = await store.getPendingGate(run.id);
  if (!gate) throw new Error("gate não abriu no setup");
  return { run: (await store.getRun(run.id))!, gate };
}

beforeEach(() => {
  store = new FakeRunStore();
  messages = new FakeMessages();
  messages.conversations.set(CONV, { userId: USER, botId: null });
});

describe("R10 — fila persistida no servidor", () => {
  it("enqueue sem missão ativa só grava a linha; list devolve (sobrevive a reload)", async () => {
    const { item, runId } = await enqueueServerMessage({
      userId: USER,
      conversationId: CONV,
      text: "depois lista os produtos",
      mode: "queue",
      clientId: "c-1",
      ...deps(),
    });
    expect(runId).toBeNull();
    expect(item).toMatchObject({ text: "depois lista os produtos", mode: "queue" });
    // "Reload": leitura nova, sem estado em memória do cliente.
    const items = await listServerQueue({ userId: USER, conversationId: CONV, ...deps() });
    expect(items.map((i) => i.id)).toEqual([item.id]);
    expect(items[0].createdAt).toBe(items[0].queuedAt);
  });

  it("claim uma vez só: segundo claim falha e não duplica despacho", async () => {
    const { item } = await enqueueServerMessage({
      userId: USER, conversationId: CONV, text: "oi", clientId: "c-1", ...deps(),
    });
    const first = await claimServerMessage({
      userId: USER, conversationId: CONV, itemId: item.id, ...deps(),
    });
    expect(first.claimed).toBe(true);
    expect(first.item?.text).toBe("oi");
    const second = await claimServerMessage({
      userId: USER, conversationId: CONV, itemId: item.id, ...deps(),
    });
    expect(second).toMatchObject({ claimed: false, item: null });
    expect(await listServerQueue({ userId: USER, conversationId: CONV, ...deps() })).toEqual([]);
  });

  it("teto de 3 por conversa: o quarto é recusado nomeado", async () => {
    for (let i = 1; i <= 3; i++) {
      await enqueueServerMessage({
        userId: USER, conversationId: CONV, text: `m${i}`, clientId: `c-${i}`, ...deps(),
      });
    }
    await expect(
      enqueueServerMessage({
        userId: USER, conversationId: CONV, text: "m4", clientId: "c-4", ...deps(),
      })
    ).rejects.toMatchObject({ code: "fila_cheia", httpStatus: 409 });
    expect(await listServerQueue({ userId: USER, conversationId: CONV, ...deps() })).toHaveLength(3);
  });

  it("mesmo clientId devolve o existente sem duplicar linha nem evento", async () => {
    const { run } = await seedRunWithGate();
    const first = await enqueueServerMessage({
      userId: USER, conversationId: CONV, text: "segue", mode: "queue", clientId: "c-1", ...deps(),
    });
    const again = await enqueueServerMessage({
      userId: USER, conversationId: CONV, text: "segue", mode: "queue", clientId: "c-1", ...deps(),
    });
    expect(again.duplicate).toBe(true);
    expect(again.item.id).toBe(first.item.id);
    expect(await listServerQueue({ userId: USER, conversationId: CONV, ...deps() })).toHaveLength(1);
    const queuedEvents = (await store.listEvents(run.id)).filter(
      (e) => e.type === "message_queued"
    );
    expect(queuedEvents).toHaveLength(1);
    expect(queuedEvents[0].actor).toBe("user");
    expect(queuedEvents[0].payload).toMatchObject({ messageId: first.item.id, mode: "queue" });
  });

  it("queue não sobe época; steer sobe época e MANTÉM o gate pendente", async () => {
    const { run, gate } = await seedRunWithGate();
    expect(run.status).toBe("waiting_user");
    const epochBefore = run.epoch;

    await enqueueServerMessage({
      userId: USER, conversationId: CONV, text: "depois", mode: "queue", clientId: "c-q", ...deps(),
    });
    expect((await store.getRun(run.id))!.epoch).toBe(epochBefore);

    const steer = await enqueueServerMessage({
      userId: USER, conversationId: CONV, text: "muda o rumo", mode: "steer", clientId: "c-s", ...deps(),
    });
    expect(steer.runId).toBe(run.id);
    const after = (await store.getRun(run.id))!;
    expect(after.epoch).toBe(epochBefore + 1);
    expect(after.status).toBe("waiting_user");
    const pending = await store.getPendingGate(run.id);
    expect(pending?.id).toBe(gate.id);
    const fold = await foldPersistedRun(store, run.id);
    expect(fold.status).toBe(after.status);
    expect(fold.epoch).toBe(after.epoch);
    expect(fold.pendingGateKind).toBe("login_password");
  });

  it("upgrade queue→steer pelo mesmo clientId promove e sobe a época uma vez", async () => {
    const { run, gate } = await seedRunWithGate();
    const queued = await enqueueServerMessage({
      userId: USER, conversationId: CONV, text: "agora vai", mode: "queue", clientId: "c-1", ...deps(),
    });
    const epochBefore = (await store.getRun(run.id))!.epoch;
    const promoted = await enqueueServerMessage({
      userId: USER, conversationId: CONV, text: "agora vai", mode: "steer", clientId: "c-1", ...deps(),
    });
    expect(promoted.item.id).toBe(queued.item.id);
    expect(promoted.item.mode).toBe("steer");
    expect((await store.getRun(run.id))!.epoch).toBe(epochBefore + 1);
    expect((await store.getPendingGate(run.id))?.id).toBe(gate.id);
    // Repetir o steer não sobe de novo.
    await enqueueServerMessage({
      userId: USER, conversationId: CONV, text: "agora vai", mode: "steer", clientId: "c-1", ...deps(),
    });
    expect((await store.getRun(run.id))!.epoch).toBe(epochBefore + 1);
    expect(await listServerQueue({ userId: USER, conversationId: CONV, ...deps() })).toHaveLength(1);
  });

  it("claim com missão ativa registra message_delivered", async () => {
    const { run } = await seedRunWithGate();
    const { item } = await enqueueServerMessage({
      userId: USER, conversationId: CONV, text: "vai", clientId: "c-1", ...deps(),
    });
    const claimed = await claimServerMessage({
      userId: USER, conversationId: CONV, itemId: item.id, ...deps(),
    });
    expect(claimed).toMatchObject({ claimed: true, runId: run.id, eventRecorded: true });
    const delivered = (await store.listEvents(run.id)).filter(
      (e) => e.type === "message_delivered"
    );
    expect(delivered).toHaveLength(1);
    expect(delivered[0].payload).toMatchObject({ messageId: item.id });
  });

  it("discard apaga só item ainda na fila", async () => {
    const { item } = await enqueueServerMessage({
      userId: USER, conversationId: CONV, text: "descarta", clientId: "c-1", ...deps(),
    });
    expect(
      await discardServerMessage({ userId: USER, conversationId: CONV, itemId: item.id, ...deps() })
    ).toEqual({ discarded: true });
    expect(
      await discardServerMessage({ userId: USER, conversationId: CONV, itemId: item.id, ...deps() })
    ).toEqual({ discarded: false });
  });

  it("conversa de outro dono não enfileira, não lista, não reivindica", async () => {
    messages.conversations.set("conv-alheia", { userId: "outro", botId: null });
    await expect(
      enqueueServerMessage({
        userId: USER, conversationId: "conv-alheia", text: "oi", clientId: "c-1", ...deps(),
      })
    ).rejects.toMatchObject({ code: "conversa_nao_encontrada", httpStatus: 404 });
    await expect(
      listServerQueue({ userId: USER, conversationId: "conv-alheia", ...deps() })
    ).rejects.toBeInstanceOf(ServerQueueError);
    await expect(
      claimServerMessage({ userId: USER, conversationId: "conv-alheia", itemId: "x", ...deps() })
    ).rejects.toMatchObject({ code: "conversa_nao_encontrada" });
  });

  it("histórico filtra linha queued e mantém o resto", () => {
    const rows = [
      { id: "1", metadata: null },
      { id: "2", metadata: { queueState: "queued", queueMode: "queue" } },
      { id: "3", metadata: { origin: "local" } },
    ];
    expect(filterQueuedFromHistory(rows).map((r) => r.id)).toEqual(["1", "3"]);
  });
});

describe("R11 — stop no servidor", () => {
  it("stop é terminal e cancela o gate pendente na mesma escrita", async () => {
    const { run, gate } = await seedRunWithGate();
    const result = await stopActiveRun({ userId: USER, conversationId: CONV, ...deps() });
    expect(result).toMatchObject({
      stopped: true,
      runId: run.id,
      status: "stopped",
      gateCancelledKind: "login_password",
    });
    const after = (await store.getRun(run.id))!;
    expect(after.status).toBe("stopped");
    expect(after.epoch).toBe(run.epoch + 1);
    expect(await store.getPendingGate(run.id)).toBeNull();
    expect((await store.getGate(gate.id))?.status).toBe("cancelled");
    const fold = await foldPersistedRun(store, run.id);
    expect(fold.status).toBe("stopped");
    expect(fold.pendingGateKind).toBeNull();
  });

  it("saída tardia do passo em andamento é descartada, nunca aplicada", async () => {
    const run = await ensureRunForStep({
      userId: USER, botId: null, conversationId: CONV,
      objective: "abrir a Wikipedia", explicitNewRequest: true, store,
    });
    await stopActiveRun({ userId: USER, conversationId: CONV, ...deps() });
    // O passo que estava rodando tenta registrar o fim com a época velha.
    const finished = await recordToolFinished(run, {
      stepId: "step-1", actionKind: "navigate", ok: true, store,
    });
    expect(finished.discarded).toBe(true);
    expect(finished.run.status).toBe("stopped");
    const events = await store.listEvents(run.id);
    expect(events.some((e) => e.type === "tool_finished")).toBe(false);
    expect(
      events.some((e) => e.type === "observation" && e.payload.discarded === true)
    ).toBe(true);
  });

  it("stop sem missão ativa é idempotente e nomeado", async () => {
    const first = await stopActiveRun({ userId: USER, conversationId: CONV, ...deps() });
    expect(first).toMatchObject({ stopped: false, reason: "nada_em_execucao" });
    const { run } = await seedRunWithGate();
    await stopActiveRun({ userId: USER, conversationId: CONV, ...deps() });
    const again = await stopActiveRun({ userId: USER, conversationId: CONV, ...deps() });
    expect(again).toMatchObject({ stopped: false, reason: "nada_em_execucao" });
    expect((await store.getRun(run.id))!.status).toBe("stopped");
  });

  it("fallback pelo bot só para missão do próprio dono", async () => {
    messages.bots.set("bot-1", USER);
    messages.conversations.set("conv-sala", { userId: USER, botId: "bot-1" });
    const botRun = await ensureRunForStep({
      userId: USER, botId: "bot-1", conversationId: "conv-outra",
      objective: "tarefa do bot", explicitNewRequest: true, store,
    });
    messages.conversations.set("conv-outra", { userId: USER, botId: "bot-1" });
    const result = await stopActiveRun({
      userId: USER, conversationId: "conv-sala", botId: "bot-1", ...deps(),
    });
    expect(result).toMatchObject({ stopped: true, runId: botRun.id });

    // Bot de outro dono: não para nada.
    messages.bots.set("bot-alheio", "outro");
    const alienRun = await ensureRunForStep({
      userId: "outro", botId: "bot-alheio", conversationId: "conv-alheia-2",
      objective: "tarefa alheia", explicitNewRequest: true, store,
    });
    const refused = await stopActiveRun({
      userId: USER, conversationId: CONV, botId: "bot-alheio", ...deps(),
    });
    expect(refused).toMatchObject({ stopped: false });
    expect((await store.getRun(alienRun.id))!.status).toBe("running");
  });

  it("append direto em run parado com época nova também é recusado (terminal)", async () => {
    const { run } = await seedRunWithGate();
    await stopActiveRun({ userId: USER, conversationId: CONV, ...deps() });
    const stopped = (await store.getRun(run.id))!;
    await expect(
      appendRunEvent(store, {
        runId: run.id, epoch: stopped.epoch, type: "thought", actor: "model", payload: {},
      })
    ).rejects.toThrow();
    expect((await store.getRun(run.id))!.status).toBe("stopped");
  });
});

describe("restos pós-E — duplicação, histórico e stop tardio", () => {
  it("Enviar agora repetido após o claim não duplica a promovida nem sobe época", async () => {
    const { run, gate } = await seedRunWithGate();
    const queued = await enqueueServerMessage({
      userId: USER, conversationId: CONV, text: "isso é urgente",
      mode: "queue", clientId: "c-urgente", ...deps(),
    });
    // 1º Enviar agora: promove (época +1) e reivindica.
    await enqueueServerMessage({
      userId: USER, conversationId: CONV, text: "isso é urgente",
      mode: "steer", clientId: "c-urgente", ...deps(),
    });
    const epochAfterSteer = (await store.getRun(run.id))!.epoch;
    const claimed = await claimServerMessage({
      userId: USER, conversationId: CONV, itemId: queued.item.id, ...deps(),
    });
    expect(claimed.claimed).toBe(true);
    // 2º clique/retry do mesmo Enviar agora: lápide entregue devolve o
    // mesmo item, sem linha nova, sem época nova; claim recusa.
    const retry = await enqueueServerMessage({
      userId: USER, conversationId: CONV, text: "isso é urgente",
      mode: "steer", clientId: "c-urgente", ...deps(),
    });
    expect(retry.duplicate).toBe(true);
    expect(retry.item.id).toBe(queued.item.id);
    expect(messages.rows.filter((r) => r.content === "isso é urgente")).toHaveLength(1);
    expect((await store.getRun(run.id))!.epoch).toBe(epochAfterSteer);
    const secondClaim = await claimServerMessage({
      userId: USER, conversationId: CONV, itemId: queued.item.id, ...deps(),
    });
    expect(secondClaim.claimed).toBe(false);
    // Gate pendente sobrevive ao steer (não é fechado pelo redirect).
    expect((await store.getPendingGate(run.id))?.id).toBe(gate.id);
    // Entregue é histórico (não some com abort/stop); queued não é.
    expect(filterQueuedFromHistory(messages.rows).map((r) => r.content)).toEqual([
      "isso é urgente",
    ]);
    expect(await listServerQueue({ userId: USER, conversationId: CONV, ...deps() })).toEqual([]);
  });

  it("stop antes do primeiro passo grava lápide e barra o passo tardio", async () => {
    const flowStartedAtMs = Date.now();
    const result = await stopActiveRun({
      userId: USER, conversationId: CONV, executionInFlight: true, ...deps(),
    });
    expect(result).toMatchObject({ stopped: true, tombstone: true });
    // Passo tardio do fluxo antigo: fenced, nenhum run novo nasce.
    await expect(
      ensureRunForStep({
        userId: USER, botId: null, conversationId: CONV,
        objective: "abrir a Kiwify", explicitNewRequest: true,
        flowStartedAtMs, store,
      })
    ).rejects.toMatchObject({ name: "RunFencedError", kind: "stopped" });
    expect(await store.findActiveRunForConversation(CONV)).toBeNull();
    // Pedido novo depois do stop não é barrado.
    const tombstone = await store.findLatestRunForConversation(CONV);
    const fresh = await ensureRunForStep({
      userId: USER, botId: null, conversationId: CONV,
      objective: "pedido novo", explicitNewRequest: true,
      flowStartedAtMs: tombstone!.updatedAt.getTime() + 1000, store,
    });
    expect(fresh.status).toBe("running");
  });

  it("passo tardio após steer é barrado pela época/evento, gate não nasce", async () => {
    const run = await ensureRunForStep({
      userId: USER, botId: null, conversationId: CONV,
      objective: "ver produtos", explicitNewRequest: true, store,
    });
    const flowStartedAtMs = Date.now();
    await enqueueServerMessage({
      userId: USER, conversationId: CONV, text: "muda o rumo",
      mode: "steer", clientId: "c-steer", ...deps(),
    });
    await expect(
      ensureRunForStep({
        userId: USER, botId: null, conversationId: CONV,
        objective: "ver produtos", flowStartedAtMs, store,
      })
    ).rejects.toMatchObject({ name: "RunFencedError", kind: "steer" });
    // Gate com época velha (snapshot do passo) não abre na época nova.
    await expect(
      recordGateOpened({
        conversationId: CONV, userId: USER, botId: null,
        objective: "ver produtos", gateKind: "login_password",
        pageUrl: "https://dashboard.kiwify.com.br/login",
        reason: "login", run: { id: run.id, epoch: run.epoch }, store,
      })
    ).rejects.toMatchObject({ name: "RunFencedError", kind: "steer" });
    expect(await store.getPendingGate(run.id)).toBeNull();
  });

  it("stop para o run da sala E o run do bot na conversa da sessão", async () => {
    messages.bots.set("bot-1", USER);
    messages.conversations.set("conv-sala", { userId: USER, botId: "bot-1" });
    messages.conversations.set("conv-sessao", { userId: USER, botId: "bot-1" });
    const salaRun = await ensureRunForStep({
      userId: USER, botId: "bot-1", conversationId: "conv-sala",
      objective: "conversa da sala", explicitNewRequest: true, store,
    });
    const botRun = await ensureRunForStep({
      userId: USER, botId: "bot-1", conversationId: "conv-sessao",
      objective: "tarefa do bot", explicitNewRequest: true, store,
    });
    const result = await stopActiveRun({
      userId: USER, conversationId: "conv-sala", botId: "bot-1",
      executionInFlight: true, ...deps(),
    });
    expect(result.stopped).toBe(true);
    if (result.stopped) {
      expect(result.runIds.sort()).toEqual([salaRun.id, botRun.id].sort());
    }
    expect((await store.getRun(salaRun.id))!.status).toBe("stopped");
    expect((await store.getRun(botRun.id))!.status).toBe("stopped");
  });
});

describe("stop nomeia a tarefa e grava o aviso (restos 347)", () => {
  it("objective + linha assistant idempotente por runId; retry devolve a mesma", async () => {
    const { run } = await seedRunWithGate();
    const result = await stopActiveRun({ userId: USER, conversationId: CONV, ...deps() });
    expect(result.stopped).toBe(true);
    if (!result.stopped) throw new Error("stop deveria parar");
    expect(result.objective).toContain("Kiwify");
    expect(result.message).toContain("Parei a tarefa «");
    expect(result.message).toContain("Kiwify");
    expect(result.message).toContain("cancelei a espera de login");
    expect(result.messagePersisted).toBe(true);
    expect(result.messageId).toBeTruthy();
    // Linha no histórico (sobrevive a reload: não é queued).
    const history = filterQueuedFromHistory(messages.rows);
    expect(history).toHaveLength(1);
    expect(history[0].id).toBe(result.messageId);
    expect(history[0].content).toBe(result.message);
    expect(history[0].metadata).toMatchObject({
      origin: "stop",
      stopRunId: run.id,
    });

    // Retry (duplo clique/resposta perdida): mesma linha, sem duplicar.
    const retry = await stopActiveRun({
      userId: USER, conversationId: CONV, executionInFlight: true, ...deps(),
    });
    expect(retry).toMatchObject({
      stopped: false,
      reason: "ja_parado",
      runId: run.id,
      messageId: result.messageId,
      stopMessage: result.message,
    });
    expect(filterQueuedFromHistory(messages.rows)).toHaveLength(1);
  });

  it("lápide nomeia pelo objectiveHint da tela, sem objetivo interno", async () => {
    const result = await stopActiveRun({
      userId: USER, conversationId: CONV, executionInFlight: true,
      objectiveHint: "listar produtos na Kiwify", ...deps(),
    });
    expect(result.stopped).toBe(true);
    if (!result.stopped) throw new Error("lápide deveria parar");
    expect(result.objective).toContain("listar produtos na Kiwify");
    expect(result.message).toContain("Parei a tarefa «listar produtos na Kiwify»");
    expect(result.message).not.toContain("antes do primeiro passo");
    expect(filterQueuedFromHistory(messages.rows)).toHaveLength(1);
  });

  it("lápide sem hint segue genérica; hint não vence objetivo real", async () => {
    const generic = await stopActiveRun({
      userId: USER, conversationId: CONV, executionInFlight: true, ...deps(),
    });
    expect(generic.stopped).toBe(true);
    if (!generic.stopped) throw new Error("lápide deveria parar");
    expect(generic.objective).toBeNull();
    expect(generic.message).toContain("Parei a execução no servidor");

    await seedRunWithGate();
    const named = await stopActiveRun({
      userId: USER, conversationId: CONV,
      objectiveHint: "tarefa velha da tela", ...deps(),
    });
    expect(named.stopped).toBe(true);
    if (!named.stopped) throw new Error("stop deveria parar");
    // Objetivo real do run parado vence o hint.
    expect(named.objective).toContain("Kiwify");
    expect(named.message).not.toContain("tarefa velha da tela");
  });

  it("stop para TODOS os runs ativos do bot (3 runs) e nomeia o da sala primeiro", async () => {
    messages.bots.set("bot-1", USER);
    messages.conversations.set("conv-sala", { userId: USER, botId: "bot-1" });
    const salaRun = await ensureRunForStep({
      userId: USER, botId: "bot-1", conversationId: "conv-sala",
      objective: "tarefa da sala", explicitNewRequest: true, store,
    });
    const botRunA = await ensureRunForStep({
      userId: USER, botId: "bot-1", conversationId: "conv-sessao-a",
      objective: "tarefa antiga do bot", explicitNewRequest: true, store,
    });
    const botRunB = await ensureRunForStep({
      userId: USER, botId: "bot-1", conversationId: "conv-sessao-b",
      objective: "outra tarefa do bot", explicitNewRequest: true, store,
    });
    const result = await stopActiveRun({
      userId: USER, conversationId: "conv-sala", botId: "bot-1",
      executionInFlight: true, objectiveHint: "hint da tela", ...deps(),
    });
    expect(result.stopped).toBe(true);
    if (!result.stopped) throw new Error("stop deveria parar");
    expect(result.runIds.sort()).toEqual(
      [salaRun.id, botRunA.id, botRunB.id].sort()
    );
    for (const run of [salaRun, botRunA, botRunB]) {
      expect((await store.getRun(run.id))!.status).toBe("stopped");
    }
    // Nomeia o run da tela/sala primeiro, não o mais recente do bot.
    expect(result.objective).toContain("tarefa da sala");
    expect(result.message).toContain("Parei a tarefa «tarefa da sala»");
    expect(await store.findActiveRunForBot("bot-1")).toBeNull();
  });

  it("falha ao gravar o aviso não desfaz a parada e é nomeada", async () => {
    await seedRunWithGate();
    messages.insertStopMessageIfAbsent = async () => {
      throw new Error("db off");
    };
    const result = await stopActiveRun({ userId: USER, conversationId: CONV, ...deps() });
    expect(result.stopped).toBe(true);
    if (!result.stopped) throw new Error("stop deveria parar");
    expect(result.messagePersisted).toBe(false);
    expect(result.messageId).toBeNull();
    expect(result.message).toContain("Parei a tarefa «");
  });
});

describe("PR-2 — lease do claim, requeue e conserto do evento (F6/F7)", () => {
  function expireClaim(itemId: string) {
    const row = messages.rows.find((r) => r.id === itemId)!;
    row.metadata = {
      ...row.metadata,
      claimExpiresAt: new Date(Date.now() - 1000).toISOString(),
    };
  }

  it("claim grava lease de 2 min e devolve eventRecorded", async () => {
    const { item } = await enqueueServerMessage({
      userId: USER, conversationId: CONV, text: "vai", clientId: "c-1", ...deps(),
    });
    const claimed = await claimServerMessage({
      userId: USER, conversationId: CONV, itemId: item.id, ...deps(),
    });
    // Sem missão ativa: nada a registrar, nomeado no retorno.
    expect(claimed).toMatchObject({ claimed: true, eventRecorded: false });
    const meta = messages.rows.find((r) => r.id === item.id)!.metadata!;
    expect(meta.queueState).toBe("delivered");
    const leaseMs =
      Date.parse(String(meta.claimExpiresAt)) - Date.parse(String(meta.claimedAt));
    expect(leaseMs).toBe(2 * 60_000);
  });

  it("claim expirado sem pareamento volta para a fila no list e redrena", async () => {
    const { item } = await enqueueServerMessage({
      userId: USER, conversationId: CONV, text: "não perde", clientId: "c-1", ...deps(),
    });
    await claimServerMessage({ userId: USER, conversationId: CONV, itemId: item.id, ...deps() });
    expireClaim(item.id);
    const items = await listServerQueue({ userId: USER, conversationId: CONV, ...deps() });
    expect(items.map((i) => i.id)).toEqual([item.id]);
    const meta = messages.rows.find((r) => r.id === item.id)!.metadata!;
    expect(meta.queueState).toBe("queued");
    expect(meta.claimExpiresAt).toBeUndefined();
    // Redrena: novo claim leva, com lease novo; o seguinte recusa.
    const again = await claimServerMessage({
      userId: USER, conversationId: CONV, itemId: item.id, ...deps(),
    });
    expect(again.claimed).toBe(true);
    const third = await claimServerMessage({
      userId: USER, conversationId: CONV, itemId: item.id, ...deps(),
    });
    expect(third).toMatchObject({ claimed: false, eventRecorded: false });
  });

  it("claim direto em item expirado requeueia e reivindica de novo", async () => {
    const { item } = await enqueueServerMessage({
      userId: USER, conversationId: CONV, text: "de novo", clientId: "c-1", ...deps(),
    });
    await claimServerMessage({ userId: USER, conversationId: CONV, itemId: item.id, ...deps() });
    expireClaim(item.id);
    const again = await claimServerMessage({
      userId: USER, conversationId: CONV, itemId: item.id, ...deps(),
    });
    expect(again.claimed).toBe(true);
    expect(again.item?.id).toBe(item.id);
  });

  it("claim válido não volta para a fila", async () => {
    const { item } = await enqueueServerMessage({
      userId: USER, conversationId: CONV, text: "em despacho", clientId: "c-1", ...deps(),
    });
    await claimServerMessage({ userId: USER, conversationId: CONV, itemId: item.id, ...deps() });
    expect(await listServerQueue({ userId: USER, conversationId: CONV, ...deps() })).toEqual([]);
    const again = await claimServerMessage({
      userId: USER, conversationId: CONV, itemId: item.id, ...deps(),
    });
    expect(again.claimed).toBe(false);
    expect(messages.rows.find((r) => r.id === item.id)!.metadata?.queueState).toBe("delivered");
  });

  it("paired nunca volta, mesmo com lease expirado", async () => {
    const { item } = await enqueueServerMessage({
      userId: USER, conversationId: CONV, text: "já virou turno", clientId: "c-1", ...deps(),
    });
    await claimServerMessage({ userId: USER, conversationId: CONV, itemId: item.id, ...deps() });
    const row = messages.rows.find((r) => r.id === item.id)!;
    row.metadata = { ...row.metadata, queueState: "paired" };
    expireClaim(item.id);
    expect(await listServerQueue({ userId: USER, conversationId: CONV, ...deps() })).toEqual([]);
    const again = await claimServerMessage({
      userId: USER, conversationId: CONV, itemId: item.id, ...deps(),
    });
    expect(again.claimed).toBe(false);
    expect(row.metadata?.queueState).toBe("paired");
  });

  it("retry de enqueue conserta message_queued ausente, uma vez só", async () => {
    const { run } = await seedRunWithGate();
    // Linha gravada sem evento (append falhou na primeira tentativa).
    const inserted = await messages.insertQueuedIfAllowed({
      id: "item-sem-evento",
      conversationId: CONV,
      text: "segue aí",
      metadata: {
        queueState: "queued", queueMode: "queue", clientId: "c-1",
        queuedAt: new Date().toISOString(),
      },
      clientId: "c-1",
      cap: 3,
    });
    expect(inserted).not.toBeNull();
    expect(
      (await store.listEvents(run.id)).filter((e) => e.type === "message_queued")
    ).toHaveLength(0);

    const retry = await enqueueServerMessage({
      userId: USER, conversationId: CONV, text: "segue aí",
      mode: "queue", clientId: "c-1", ...deps(),
    });
    expect(retry).toMatchObject({ duplicate: true, runId: run.id });
    expect(retry.item.id).toBe("item-sem-evento");
    const events = (await store.listEvents(run.id)).filter(
      (e) => e.type === "message_queued"
    );
    expect(events).toHaveLength(1);
    expect(events[0].payload).toMatchObject({ messageId: "item-sem-evento", mode: "queue" });

    // Retry de novo: evento existe, não duplica.
    await enqueueServerMessage({
      userId: USER, conversationId: CONV, text: "segue aí",
      mode: "queue", clientId: "c-1", ...deps(),
    });
    expect(
      (await store.listEvents(run.id)).filter((e) => e.type === "message_queued")
    ).toHaveLength(1);
    expect(await listServerQueue({ userId: USER, conversationId: CONV, ...deps() })).toHaveLength(1);
  });

  it("retry de steer sem evento registra e sobe a época uma vez só", async () => {
    const { run } = await seedRunWithGate();
    await messages.insertQueuedIfAllowed({
      id: "item-steer-sem-evento",
      conversationId: CONV,
      text: "muda o rumo",
      metadata: {
        queueState: "queued", queueMode: "steer", clientId: "c-s",
        queuedAt: new Date().toISOString(),
      },
      clientId: "c-s",
      cap: 3,
    });
    const epochBefore = (await store.getRun(run.id))!.epoch;
    await enqueueServerMessage({
      userId: USER, conversationId: CONV, text: "muda o rumo",
      mode: "steer", clientId: "c-s", ...deps(),
    });
    expect((await store.getRun(run.id))!.epoch).toBe(epochBefore + 1);
    await enqueueServerMessage({
      userId: USER, conversationId: CONV, text: "muda o rumo",
      mode: "steer", clientId: "c-s", ...deps(),
    });
    expect((await store.getRun(run.id))!.epoch).toBe(epochBefore + 1);
    expect(
      (await store.listEvents(run.id)).filter((e) => e.type === "message_queued")
    ).toHaveLength(1);
  });
});

describe("PR-2 integração — reaper na leitura da fila", () => {
  it("list fecha running órfão (worker_lost); waiting com gate nunca fecha", async () => {
    const run = await ensureRunForStep({
      userId: USER,
      botId: null,
      conversationId: CONV,
      objective: "ver produtos",
      explicitNewRequest: true,
      store,
    });
    const past = new Date(Date.now() - 5 * 60_000);
    await claimRunOwnership(store, run.id, "worker-morto", past);
    store.runs.get(run.id)!.updatedAt = past;
    await listServerQueue({ userId: USER, conversationId: CONV, ...deps() });
    expect((await store.getRun(run.id))!.status).toBe("failed");
    expect(
      (await store.listEvents(run.id)).filter(
        (e) => e.type === "run_failed" && e.payload.reason === "worker_lost"
      )
    ).toHaveLength(1);
  });

  it("waiting_user com lease vencido segue esperando após list", async () => {
    const { run } = await seedRunWithGate();
    const past = new Date(Date.now() - 5 * 60_000);
    await claimRunOwnership(store, run.id, "worker-a", past);
    store.runs.get(run.id)!.updatedAt = past;
    await listServerQueue({ userId: USER, conversationId: CONV, ...deps() });
    expect((await store.getRun(run.id))!.status).toBe("waiting_user");
  });
});
