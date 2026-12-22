import { describe, expect, it } from "vitest";
import { FakeRunStore } from "../fakeRunStore";
import {
  ensureRunForStep,
  recordGateOpened,
  recordObservationForConversation,
  recordRunOutcomeForConversation,
} from "../runRecorder";
import { cancelGateById, expireGateForRun } from "../gateView";

const base = { userId: "u1", botId: "b1", conversationId: "c1", objective: "tarefa" };

describe("PR-1 verdade do estado", () => {
  it("F2: fluxo velho não conclui run novo (fantasma)", async () => {
    const store = new FakeRunStore();
    const oldRun = await ensureRunForStep({ ...base, store });
    const newRun = await ensureRunForStep({ ...base, objective: "nova", explicitNewRequest: true, store });
    expect(newRun.supersedesRunId).toBe(oldRun.id);
    const wrote = await recordRunOutcomeForConversation({
      conversationId: "c1", outcome: "completed", evidence: ["evidência velha"],
      identity: { runId: oldRun.id, epoch: oldRun.epoch }, store,
    });
    expect(wrote).toBe(false);
    expect((await store.getRun(newRun.id))?.status).toBe("running");
    const obs = await recordObservationForConversation("c1", { budgetSlice: true }, store,
      { runId: oldRun.id, epoch: oldRun.epoch });
    expect(obs).toBe(false);
  });

  it("F2 passava: identidade vigente conclui", async () => {
    const store = new FakeRunStore();
    const run = await ensureRunForStep({ ...base, store });
    expect(await recordRunOutcomeForConversation({
      conversationId: "c1", outcome: "completed", evidence: ["ok"],
      identity: { runId: run.id, epoch: run.epoch }, store,
    })).toBe(true);
    expect((await store.getRun(run.id))?.status).toBe("completed");
  });

  it("F3: supersede+criar atômico fecha gate e liga histórico", async () => {
    const store = new FakeRunStore();
    const oldRun = await ensureRunForStep({ ...base, store });
    await recordGateOpened({ conversationId: "c1", userId: "u1", botId: "b1", objective: "tarefa",
      gateKind: "login_password", pageUrl: "https://example.com/login", reason: "login", run: oldRun, store });
    const next = await ensureRunForStep({ ...base, objective: "nova", explicitNewRequest: true, store });
    expect((await store.getRun(oldRun.id))?.status).toBe("superseded");
    expect(await store.getPendingGate(oldRun.id)).toBeNull();
    expect(next.supersedesRunId).toBe(oldRun.id);
  });

  it("F3: pedidos simultâneos reusam vencedor sem erro", async () => {
    const store = new FakeRunStore();
    await ensureRunForStep({ ...base, store });
    const [a, b] = await Promise.all([
      ensureRunForStep({ ...base, objective: "a", explicitNewRequest: true, store }),
      ensureRunForStep({ ...base, objective: "b", explicitNewRequest: true, store }),
    ]);
    expect(a.id).toBe(b.id);
    expect((await store.listActiveRunsForBot("b1")).length).toBe(1);
  });

  it("F8: expiração única fecha gate vencido", async () => {
    const store = new FakeRunStore();
    const run = await ensureRunForStep({ ...base, store });
    await recordGateOpened({ conversationId: "c1", userId: "u1", botId: "b1", objective: "tarefa",
      gateKind: "login_password", pageUrl: null, reason: "login", run, store,
      expiresAt: new Date(Date.now() - 1000) });
    const fresh = await store.getRun(run.id);
    const resolution = await expireGateForRun(store, fresh!);
    expect(resolution.expired).toBe(true);
    expect(await store.getPendingGate(run.id)).toBeNull();
  });

  it("F8/F11: cancelar por identidade mesmo com outro gate do bot", async () => {
    const store = new FakeRunStore();
    const runA = await ensureRunForStep({ ...base, store });
    await recordGateOpened({ conversationId: "c1", userId: "u1", botId: "b1", objective: "a",
      gateKind: "login_password", pageUrl: null, reason: "login", run: runA, store });
    const gateA = await store.getPendingGate(runA.id);
    const runB = await ensureRunForStep({ ...base, conversationId: "c2", objective: "b", store });
    await recordGateOpened({ conversationId: "c2", userId: "u1", botId: "b1", objective: "b",
      gateKind: "login_password", pageUrl: null, reason: "login", run: runB, store });
    const result = await cancelGateById({ gateId: gateA!.id, userId: "u1", store });
    expect(result.ok).toBe(true);
    expect(await store.getPendingGate(runA.id)).toBeNull();
    expect(await store.getPendingGate(runB.id)).not.toBeNull();
    const again = await cancelGateById({ gateId: gateA!.id, userId: "u1", store });
    expect(again.ok).toBe(false);
  });
});
