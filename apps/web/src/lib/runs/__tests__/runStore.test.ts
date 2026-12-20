/**
 * FATIA A — runs/run_events/gates: máquina fechada, fold, fencing,
 * transação evento+status, 1 gate pending por run, idempotência e
 * falha fechada. Integração com fake fiel (transação/CAS/uniques
 * reproduzidos); o SQL real roda no teste pg (RUN_PG_TESTS=1).
 */
import { describe, expect, it } from "vitest";
import {
  foldRunEvents,
  nextRunFoldState,
  sanitizeRunPayload,
  RunTransitionError,
  StaleRunEpochError,
  INITIAL_RUN_FOLD,
} from "@plutao/domain";
import {
  appendRunEvent,
  closeGate,
  createRun,
  foldPersistedRun,
  openGate,
  GateAlreadyPendingError,
} from "../runStore";
import { FakeRunStore } from "../fakeRunStore";
import {
  ensureRunForStep,
  recordBlockedByGate,
  recordGateClosedForConversation,
  recordRunOutcomeForConversation,
  recordTakeoverForConversation,
  recordToolFinished,
  recordToolStarted,
} from "../runRecorder";

async function newRun(store: FakeRunStore, objective = "ver produtos na Kiwify") {
  return createRun(store, {
    userId: "user-1",
    botId: null,
    conversationId: "conv-1",
    objective,
    createdBy: "user",
  });
}

async function expectFoldMatchesCache(store: FakeRunStore, runId: string) {
  const run = await store.getRun(runId);
  const fold = await foldPersistedRun(store, runId);
  expect(run).not.toBeNull();
  expect(fold.status).toBe(run!.status);
  expect(fold.lastSeq).toBe(run!.lastSeq);
  expect(fold.epoch).toBe(run!.epoch);
  const pending = await store.getPendingGate(runId);
  expect(fold.pendingGateKind).toBe(pending?.kind ?? null);
  return run!;
}

describe("máquina fechada (domínio puro)", () => {
  it("queued→running→waiting_user→running→completed; resto lança", () => {
    let s = { ...INITIAL_RUN_FOLD };
    s = nextRunFoldState(s, { type: "plan_updated" });
    expect(s.status).toBe("running");
    s = nextRunFoldState(s, { type: "gate_opened", gateKind: "login_password" });
    expect(s.status).toBe("waiting_user");
    // Parada dura na máquina: ferramenta não começa esperando login.
    expect(() => nextRunFoldState(s, { type: "tool_started" })).toThrow(
      RunTransitionError
    );
    // Segundo gate com um pendente: proibido.
    expect(() =>
      nextRunFoldState(s, { type: "gate_opened", gateKind: "challenge" })
    ).toThrow(RunTransitionError);
    // Completar a partir da espera apagaria o gate: proibido.
    expect(() => nextRunFoldState(s, { type: "run_completed" })).toThrow(
      RunTransitionError
    );
    s = nextRunFoldState(s, { type: "gate_resolved" });
    expect(s.status).toBe("running");
    s = nextRunFoldState(s, { type: "run_completed" });
    expect(s.status).toBe("completed");
    expect(() => nextRunFoldState(s, { type: "thought" })).toThrow(
      RunTransitionError
    );
    // Descarte em terminal é o único registro aceito.
    expect(
      nextRunFoldState(s, { type: "observation", discarded: true }).status
    ).toBe("completed");
  });

  it("takeover não apaga gate: devolução volta para a espera", () => {
    let s = nextRunFoldState({ ...INITIAL_RUN_FOLD }, { type: "plan_updated" });
    s = nextRunFoldState(s, { type: "gate_opened", gateKind: "manual_login" });
    s = nextRunFoldState(s, { type: "takeover_started" });
    expect(s.status).toBe("takeover");
    expect(s.pendingGateKind).toBe("manual_login");
    s = nextRunFoldState(s, { type: "takeover_ended" });
    expect(s.status).toBe("waiting_user");
    // Gate fecha durante takeover e continua takeover.
    s = nextRunFoldState(s, { type: "takeover_started" });
    s = nextRunFoldState(s, { type: "gate_resolved" });
    expect(s.status).toBe("takeover");
    expect(s.pendingGateKind).toBeNull();
    s = nextRunFoldState(s, { type: "takeover_ended" });
    expect(s.status).toBe("running");
  });

  it("approval espera em waiting_approval", () => {
    let s = nextRunFoldState({ ...INITIAL_RUN_FOLD }, { type: "plan_updated" });
    s = nextRunFoldState(s, { type: "gate_opened", gateKind: "approval" });
    expect(s.status).toBe("waiting_approval");
  });

  it("fold de log inválido lança (nunca chuta estado)", () => {
    expect(() =>
      foldRunEvents([
        { seq: 1, epoch: 1, type: "plan_updated" },
        { seq: 2, epoch: 1, type: "gate_resolved" },
      ])
    ).toThrow(RunTransitionError);
  });

  it("payload nunca carrega segredo nem URL com query", () => {
    const safe = sanitizeRunPayload({
      password: "hunter2",
      nested: { token: "abc", ok: "sim" },
      pageUrl: "https://dashboard.kiwify.com.br/login?next=/produtos&sig=segredo",
      long: "x".repeat(900),
    });
    expect(JSON.stringify(safe)).not.toContain("hunter2");
    expect(JSON.stringify(safe)).not.toContain("segredo");
    expect(safe.pageUrl).toBe("https://dashboard.kiwify.com.br/login");
    expect((safe.long as string).length).toBeLessThan(510);
  });
});

describe("store transacional (fake fiel)", () => {
  it("criação grava run+plan_updated e nasce running; fold = cache", async () => {
    const store = new FakeRunStore();
    const run = await newRun(store);
    expect(run.status).toBe("running");
    expect(run.lastSeq).toBe(1);
    const events = await store.listEvents(run.id);
    expect(events.map((e) => e.type)).toEqual(["plan_updated"]);
    await expectFoldMatchesCache(store, run.id);
  });

  it("gate abre/fecha na mesma transação do status; fold = cache a cada passo", async () => {
    const store = new FakeRunStore();
    const run = await newRun(store);
    const { gate, alreadyOpen } = await openGate(store, {
      runId: run.id,
      epoch: 1,
      kind: "login_password",
      platform: "kiwify.com.br",
      origin: "https://dashboard.kiwify.com.br",
    });
    expect(alreadyOpen).toBe(false);
    expect(gate.status).toBe("pending");
    let current = await expectFoldMatchesCache(store, run.id);
    expect(current.status).toBe("waiting_user");

    // Reabrir o mesmo gate: idempotente, sem evento novo.
    const again = await openGate(store, {
      runId: run.id,
      epoch: 1,
      kind: "login_password",
      platform: "kiwify.com.br",
      origin: "https://dashboard.kiwify.com.br",
    });
    expect(again.alreadyOpen).toBe(true);
    expect((await store.listEvents(run.id)).length).toBe(2);

    // Gate diferente com um pendente: falha fechada.
    await expect(
      openGate(store, {
        runId: run.id,
        epoch: 1,
        kind: "manual_login",
        platform: "mercadolivre.com.br",
        origin: "https://www.mercadolivre.com.br",
      })
    ).rejects.toBeInstanceOf(GateAlreadyPendingError);

    const { closed } = await closeGate(store, {
      runId: run.id,
      epoch: 1,
      outcome: "resolved",
    });
    expect(closed).toBe(true);
    current = await expectFoldMatchesCache(store, run.id);
    expect(current.status).toBe("running");
    expect(await store.getPendingGate(run.id)).toBeNull();
    // Fechar de novo: no-op idempotente.
    expect(
      (await closeGate(store, { runId: run.id, epoch: 1, outcome: "resolved" }))
        .closed
    ).toBe(false);
  });

  it("fencing: escrita de época velha é rejeitada e registrada como descartada", async () => {
    const store = new FakeRunStore();
    const run = await newRun(store);
    // Redirecionar sobe a época.
    const { run: redirected } = await appendRunEvent(store, {
      runId: run.id,
      epoch: 1,
      type: "plan_updated",
      advanceEpoch: true,
      payload: { objective: "novo objetivo" },
    });
    expect(redirected.epoch).toBe(2);

    await expect(
      appendRunEvent(store, {
        runId: run.id,
        epoch: 1, // época velha
        type: "tool_started",
        actor: "tool",
      })
    ).rejects.toBeInstanceOf(StaleRunEpochError);

    const events = await store.listEvents(run.id);
    const discarded = events.filter((e) => e.payload.discarded === true);
    expect(discarded).toHaveLength(1);
    expect(discarded[0]!.payload.attemptedType).toBe("tool_started");
    expect(discarded[0]!.epoch).toBe(2);
    await expectFoldMatchesCache(store, run.id);
  });

  it("idempotência: mesma chave não duplica evento nem seq", async () => {
    const store = new FakeRunStore();
    const run = await newRun(store);
    const first = await appendRunEvent(store, {
      runId: run.id,
      epoch: 1,
      type: "tool_started",
      actor: "tool",
      idempotencyKey: "step-1:tool_started",
    });
    const second = await appendRunEvent(store, {
      runId: run.id,
      epoch: 1,
      type: "tool_started",
      actor: "tool",
      idempotencyKey: "step-1:tool_started",
    });
    expect(second.duplicate).toBe(true);
    expect(second.event.id).toBe(first.event.id);
    expect((await store.listEvents(run.id)).length).toBe(2);
    await expectFoldMatchesCache(store, run.id);
  });

  it("concorrência: appends paralelos serializam com seq monotônico sem buraco", async () => {
    const store = new FakeRunStore();
    const run = await newRun(store);
    await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        appendRunEvent(store, {
          runId: run.id,
          epoch: 1,
          type: "observation",
          payload: { i },
          idempotencyKey: `obs-${i}`,
        })
      )
    );
    const events = await store.listEvents(run.id);
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    await expectFoldMatchesCache(store, run.id);
  });

  it("terminal com gate pendente cancela o gate na mesma transação", async () => {
    const store = new FakeRunStore();
    const run = await newRun(store);
    await openGate(store, {
      runId: run.id,
      epoch: 1,
      kind: "manual_login",
      platform: "mercadolivre.com.br",
      origin: "https://www.mercadolivre.com.br",
    });
    await appendRunEvent(store, {
      runId: run.id,
      epoch: 1,
      type: "run_superseded",
      actor: "user",
      payload: { reason: "pedido novo" },
    });
    const current = await expectFoldMatchesCache(store, run.id);
    expect(current.status).toBe("superseded");
    expect(current.finishedAt).not.toBeNull();
    const gates = [...store.gates.values()];
    expect(gates[0]!.status).toBe("cancelled");
  });

  it("run_completed sem evidência é rejeitado; com evidência grava dod", async () => {
    const store = new FakeRunStore();
    const run = await newRun(store);
    await expect(
      appendRunEvent(store, { runId: run.id, epoch: 1, type: "run_completed" })
    ).rejects.toBeInstanceOf(RunTransitionError);
    const { run: done } = await appendRunEvent(store, {
      runId: run.id,
      epoch: 1,
      type: "run_completed",
      payload: { evidence: ["https://kiwify.com.br/produtos"] },
      dod: { evidence: ["https://kiwify.com.br/produtos"] },
    });
    expect(done.status).toBe("completed");
    await expectFoldMatchesCache(store, run.id);
  });

  it("falha fechada: erro de leitura/escrita lança, nunca fail-open", async () => {
    const store = new FakeRunStore();
    const run = await newRun(store);
    store.failNextWrite = new Error("relation \"run_events\" does not exist");
    await expect(
      appendRunEvent(store, { runId: run.id, epoch: 1, type: "observation" })
    ).rejects.toThrow("does not exist");
    // Nada foi gravado: status/seq intactos.
    const after = await store.getRun(run.id);
    expect(after!.lastSeq).toBe(1);

    store.failNextRead = new Error("conexão caiu");
    await expect(
      appendRunEvent(store, { runId: run.id, epoch: 1, type: "observation" })
    ).rejects.toThrow("conexão caiu");
  });

  it("saída tardia após stop é descartada e registrada; run segue stopped", async () => {
    const store = new FakeRunStore();
    const run = await newRun(store);
    await appendRunEvent(store, {
      runId: run.id,
      epoch: 1,
      type: "run_stopped",
      actor: "user",
    });
    const result = await recordToolFinished(run, {
      stepId: "step-tardio",
      actionKind: "click",
      ok: true,
      store,
    });
    expect(result.discarded).toBe(true);
    expect(result.run.status).toBe("stopped");
    const events = await store.listEvents(run.id);
    expect(events.some((e) => e.payload.discarded === true)).toBe(true);
    await expectFoldMatchesCache(store, run.id);
  });
});

describe("recorder do loop (R1–R3 no nível da Fatia A)", () => {
  it("R1: passo cria run, tool_started/finished e gate de login; card é da Fatia B", async () => {
    const store = new FakeRunStore();
    const run = await ensureRunForStep({
      userId: "user-1",
      botId: null,
      conversationId: "conv-r1",
      objective: "ver produtos na Kiwify",
      explicitNewRequest: true,
      store,
    });
    await recordToolStarted(run, {
      stepId: "s1",
      actionKind: "navigate",
      objective: "ver produtos na Kiwify",
      pageUrl: "https://dashboard.kiwify.com.br/login?next=/produtos",
      store,
    });
    const blocked = await recordBlockedByGate({
      conversationId: "conv-r1",
      userId: "user-1",
      botId: null,
      objective: "ver produtos na Kiwify",
      gateKind: "login_password",
      pageUrl: "https://dashboard.kiwify.com.br/login?next=/produtos",
      store,
    });
    expect(blocked.status).toBe("waiting_user");
    const gate = await store.getPendingGate(run.id);
    expect(gate?.kind).toBe("login_password");
    expect(gate?.platform).toBe("dashboard.kiwify.com.br");
    expect(gate?.origin).toBe("https://dashboard.kiwify.com.br");
    // Nenhuma query/segredo no log inteiro.
    const log = JSON.stringify(await store.listEvents(run.id));
    expect(log).not.toContain("next=/produtos");
    await expectFoldMatchesCache(store, run.id);
  });

  it("R2/R3: pedido novo supersede gate ML e cria run Kiwify ligado", async () => {
    const store = new FakeRunStore();
    const ml = await ensureRunForStep({
      userId: "user-1",
      botId: "bot-loja",
      conversationId: "conv-r2",
      objective: "abrir Mercado Livre",
      explicitNewRequest: true,
      store,
    });
    await recordBlockedByGate({
      conversationId: "conv-r2",
      userId: "user-1",
      botId: "bot-loja",
      objective: "abrir Mercado Livre",
      gateKind: "manual_login",
      pageUrl: "https://www.mercadolivre.com.br/login",
      store,
    });
    expect((await store.getRun(ml.id))!.status).toBe("waiting_user");

    // "não abra o Mercado Livre, abra a Kiwify" / "vai para a Kiwify":
    // nesta fatia quem classifica é o caminho velho (explicitNewRequest);
    // a classificação pelo harness é a Fatia C.
    const kiwify = await ensureRunForStep({
      userId: "user-1",
      botId: "bot-loja",
      conversationId: "conv-r2",
      objective: "abrir a Kiwify e ver produtos",
      explicitNewRequest: true,
      store,
    });
    expect(kiwify.id).not.toBe(ml.id);
    expect(kiwify.supersedesRunId).toBe(ml.id);
    expect(kiwify.status).toBe("running");
    const old = await store.getRun(ml.id);
    expect(old!.status).toBe("superseded");
    expect(await store.getPendingGate(ml.id)).toBeNull();
    expect([...store.gates.values()][0]!.status).toBe("cancelled");
    await expectFoldMatchesCache(store, ml.id);
    await expectFoldMatchesCache(store, kiwify.id);
  });

  it("gate resolvido + desfecho do loop: completed com evidência", async () => {
    const store = new FakeRunStore();
    const run = await ensureRunForStep({
      userId: "user-1",
      botId: null,
      conversationId: "conv-fim",
      objective: "ver produtos",
      store,
    });
    await recordBlockedByGate({
      conversationId: "conv-fim",
      userId: "user-1",
      botId: null,
      objective: "ver produtos",
      gateKind: "login_code",
      pageUrl: "https://dashboard.kiwify.com.br/login",
      store,
    });
    expect(
      await recordGateClosedForConversation({
        conversationId: "conv-fim",
        outcome: "resolved",
        store,
      })
    ).toBe(true);
    expect((await store.getRun(run.id))!.status).toBe("running");
    expect(
      await recordRunOutcomeForConversation({
        conversationId: "conv-fim",
        outcome: "completed",
        evidence: ["página de produtos observada"],
        store,
      })
    ).toBe(true);
    expect((await store.getRun(run.id))!.status).toBe("completed");
    await expectFoldMatchesCache(store, run.id);
  });

  it("takeover/devolução registrados; repetir estado é no-op", async () => {
    const store = new FakeRunStore();
    const run = await ensureRunForStep({
      userId: "user-1",
      botId: null,
      conversationId: "conv-tk",
      objective: "tarefa",
      store,
    });
    await recordTakeoverForConversation({
      conversationId: "conv-tk",
      started: true,
      store,
    });
    await recordTakeoverForConversation({
      conversationId: "conv-tk",
      started: true,
      store,
    });
    expect((await store.getRun(run.id))!.status).toBe("takeover");
    await recordTakeoverForConversation({
      conversationId: "conv-tk",
      started: false,
      store,
    });
    expect((await store.getRun(run.id))!.status).toBe("running");
    const types = (await store.listEvents(run.id)).map((e) => e.type);
    expect(types).toEqual(["plan_updated", "takeover_started", "takeover_ended"]);
    await expectFoldMatchesCache(store, run.id);
  });
});
