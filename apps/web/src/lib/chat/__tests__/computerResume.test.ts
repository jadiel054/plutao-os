/**
 * RETOMADA AUTOMÁTICA pós-devolução (Parte 2.5).
 *
 * Provas: sem checkpoint → NÃO retoma (no_checkpoint); sessão Browserless
 * expirada → aviso HONESTO de navegador novo (nunca afirma mesma sessão);
 * com modelo + checkpoint → retoma com a diretiva que carrega o contexto.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  emitComputerState: vi.fn(async () => undefined),
  runChatBuildFlow: vi.fn(),
  getModelConfig: vi.fn(),
  computeDurableView: vi.fn(),
  computeLatestCheckpoint: vi.fn(),
  getPendingLoginIntervention: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDb: () => {
    throw new Error("getDb não deve ser chamado no fluxo de retomada (mock)");
  },
}));

vi.mock("@/lib/runtime/model/config", () => ({
  getModelConfig: h.getModelConfig,
}));

vi.mock("@/lib/computer/sessionManager", () => ({
  computerSessions: {
    durableView: h.computeDurableView,
  },
}));

vi.mock("@/lib/chat/buildRunner", () => ({
  runChatBuildFlow: h.runChatBuildFlow,
}));

vi.mock("@/lib/chat/computerFlow", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/chat/computerFlow")>();
  return {
    ...original,
    getLatestCheckpoint: h.computeLatestCheckpoint,
    getPendingLoginIntervention: h.getPendingLoginIntervention,
  };
});

vi.mock("@/lib/chat/computer", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/chat/computer")>();
  return {
    ...original,
    emitComputerState: h.emitComputerState,
  };
});

import { browserSessionNotice, resumeAfterHumanReturn, type ResumeOutcome } from "../computerResume";
import type { ComputerCheckpoint } from "../computerFlow";
import { FakeRunStore } from "@/lib/runs/fakeRunStore";
import { appendRunEvent, setRunStoreForTests } from "@/lib/runs/runStore";
import {
  ensureRunForStep,
  recordGateClosedForConversation,
  recordGateOpened,
} from "@/lib/runs/runRecorder";
import { claimRunOwnership } from "@/lib/runs/runOwner";

let runStore: FakeRunStore;

/** Run ativo (+ gate opcional já resolvido) no fake, por identidade. */
async function seedRun(input?: {
  conversationId?: string;
  botId?: string | null;
  objective?: string;
  withResolvedGate?: boolean;
}) {
  const run = await ensureRunForStep({
    userId: "user-1",
    botId: input?.botId ?? null,
    conversationId: input?.conversationId ?? "conv-1",
    objective: input?.objective ?? "comprar licença no portal",
    explicitNewRequest: true,
    store: runStore,
  });
  let gateId: string | null = null;
  if (input?.withResolvedGate) {
    await recordGateOpened({
      conversationId: input?.conversationId ?? "conv-1",
      userId: "user-1",
      botId: input?.botId ?? null,
      objective: run.objective,
      gateKind: "login_password",
      pageUrl: "https://portal.test/login",
      reason: "login pendente",
      run,
      store: runStore,
    });
    const gate = await runStore.getPendingGate(run.id);
    if (!gate) throw new Error("gate não abriu no setup");
    gateId = gate.id;
    await recordGateClosedForConversation({
      conversationId: input?.conversationId ?? "conv-1",
      outcome: "resolved",
      runId: run.id,
      expectedGateId: gate.id,
      store: runStore,
    });
  }
  const fresh = await runStore.getRun(run.id);
  if (!fresh) throw new Error("run sumiu no setup");
  return { run: fresh, gateId };
}

function flowOk() {
  h.runChatBuildFlow.mockResolvedValue({
    executed: true,
    iterations: 1,
    steps: [{ ok: true }],
    files: [],
    finalText: "pronto",
    notice: "",
  });
}

const MODEL_CONFIG = { model: "test-model", provider: "test" };

function fullCheckpoint(): ComputerCheckpoint {
  return {
    objective: "comprar licen\u00e7a no portal",
    currentStep: "formul\u00e1rio de login",
    completedActions: ["navegou para https://portal.test"],
    nextAction: "seguir ap\u00f3s o login",
    pageUrl: "https://portal.test/login",
    browserSession: { sessionId: "s-1", status: "ready" },
    humanIntervention: { note: null, resolvedAt: 1 },
    updatedAt: 1,
  };
}

beforeEach(() => {
  runStore = new FakeRunStore();
  setRunStoreForTests(runStore);
  for (const fn of [h.runChatBuildFlow, h.getModelConfig, h.computeDurableView, h.computeLatestCheckpoint, h.getPendingLoginIntervention]) {
    fn.mockReset();
  }
  h.getPendingLoginIntervention.mockResolvedValue(null);
  h.emitComputerState.mockClear();
});

describe("browserSessionNotice \u2014 honestidade sobre o navegador", () => {
  it("sess\u00e3o expirada/fechada/erro \u2192 aviso EXPL\u00cdCITO de navegador NOVO", () => {
    for (const status of ["expired", "closed", "error"]) {
      const notice = browserSessionNotice(fullCheckpoint(), status);
      expect(notice).toContain("NOVO");
      expect(notice).toContain("N\u00c3O foi restaurada");
    }
  });

  it("sess\u00e3o viva ou estado neutro \u2192 sem aviso", () => {
    expect(browserSessionNotice(fullCheckpoint(), "ready")).toBeUndefined();
    expect(browserSessionNotice(fullCheckpoint(), "creating")).toBeUndefined();
    expect(browserSessionNotice(fullCheckpoint(), null)).toBeUndefined();
    expect(browserSessionNotice(null, "expired")).toBeUndefined();
  });
});

describe("resumeAfterHumanReturn", () => {
  it("sem checkpoint, sem contexto e sem pedido \u2192 needs_instruction (pergunta, n\u00e3o inventa tarefa)", async () => {
    h.computeLatestCheckpoint.mockResolvedValue(null);
    const result: ResumeOutcome = await resumeAfterHumanReturn({
      userId: "user-1",
      conversationId: "conv-1",
      context: null,
    });
    expect(result).toMatchObject({ resumed: false, reason: "needs_instruction" });
    expect(h.emitComputerState).not.toHaveBeenCalled();
    expect(h.runChatBuildFlow).not.toHaveBeenCalled();
  });

  it("pedido expl\u00edcito (bal\u00e3o) sem checkpoint \u2192 executa o pedido", async () => {
    h.computeLatestCheckpoint.mockResolvedValue(null);
    h.computeDurableView.mockResolvedValue({ status: "ready" });
    h.getModelConfig.mockReturnValue(MODEL_CONFIG);
    h.runChatBuildFlow.mockResolvedValue({
      executed: true,
      iterations: 1,
      steps: [{ ok: true }],
      files: [],
      finalText: "",
      notice: "",
    });
    const result = await resumeAfterHumanReturn({
      userId: "user-1",
      conversationId: "conv-1",
      context: "pesquise o pre\u00e7o deste produto",
    });
    expect(result).toMatchObject({ resumed: true, source: "instruction" });
    const userText = String((h.runChatBuildFlow.mock.calls[0]![0] as Record<string, unknown>).userText);
    expect(userText).toContain("pesquise o pre\u00e7o deste produto");
  });

  it("sess\u00e3o expirada \u00e9 comunicada (browserNotice) mesmo sem modelo configurado", async () => {
    h.computeLatestCheckpoint.mockResolvedValue(fullCheckpoint());
    h.computeDurableView.mockResolvedValue({ status: "expired" });
    h.getModelConfig.mockReturnValue(null);
    const result = await resumeAfterHumanReturn({
      userId: "user-1",
      conversationId: "conv-1",
      context: null,
    });
    expect(result).toMatchObject({ resumed: false, reason: "model_not_configured" });
    expect(result.browserNotice).toContain("N\u00c3O foi restaurada");
    expect(h.runChatBuildFlow).not.toHaveBeenCalled();
  });

  it("retoma o FLUXO com a diretiva dur\u00e1vel: objetivo, pr\u00f3ximo passo e contexto do usu\u00e1rio", async () => {
    h.computeLatestCheckpoint.mockResolvedValue(fullCheckpoint());
    h.computeDurableView.mockResolvedValue({ status: "ready" });
    h.getModelConfig.mockReturnValue(MODEL_CONFIG);
    h.runChatBuildFlow.mockResolvedValue({
      executed: true,
      iterations: 2,
      steps: [{ ok: true }, { ok: true, summary: "passo" }],
      files: [],
      finalText: "pronto",
      notice: "",
    });
    const result = await resumeAfterHumanReturn({
      userId: "user-1",
      conversationId: "conv-1",
      context: "login conclu\u00eddo",
    });
    expect(result).toMatchObject({ resumed: true, reason: "resumed", iterations: 2, stepsOk: 2, stepsTotal: 2 });
    const call = h.runChatBuildFlow.mock.calls[0]![0] as Record<string, unknown>;
    expect(call.conversationId).toBe("conv-1");
    const userText = String(call.userText);
    expect(userText).toContain("comprar licen\u00e7a no portal");
    expect(userText).toContain("seguir ap\u00f3s o login");
    expect(userText).toContain("login conclu\u00eddo");
  });

  it("SEM contexto do usu\u00e1rio a retomada usa APENAS o checkpoint (n\u00e3o depende da mensagem)", async () => {
    h.computeLatestCheckpoint.mockResolvedValue(fullCheckpoint());
    h.computeDurableView.mockResolvedValue({ status: "ready" });
    h.getModelConfig.mockReturnValue(MODEL_CONFIG);
    h.runChatBuildFlow.mockResolvedValue({
      executed: true,
      iterations: 1,
      steps: [{ ok: true }],
      files: [],
      finalText: "",
      notice: "",
    });
    await resumeAfterHumanReturn({ userId: "user-1", conversationId: "conv-1", context: null });
    const userText = String((h.runChatBuildFlow.mock.calls[0]![0] as Record<string, unknown>).userText);
    expect(userText).not.toContain("Resultado da interven\u00e7\u00e3o humana");
    expect(userText).toContain("n\u00e3o recomece do zero");
  });

  it("fluxo j\u00e1 em andamento \u2192 build_already_running com aviso", async () => {
    h.computeLatestCheckpoint.mockResolvedValue(fullCheckpoint());
    h.computeDurableView.mockResolvedValue({ status: "ready" });
    h.getModelConfig.mockReturnValue(MODEL_CONFIG);
    h.runChatBuildFlow.mockResolvedValue({
      executed: false,
      reason: "build_already_running",
      notice: "j\u00e1 existe execu\u00e7\u00e3o",
    });
    const result = await resumeAfterHumanReturn({
      userId: "user-1",
      conversationId: "conv-1",
      context: null,
    });
    expect(result).toMatchObject({ resumed: false, reason: "build_already_running", detail: "j\u00e1 existe execu\u00e7\u00e3o" });
  });

  it("erro no fluxo \u2192 resume_failed com detalhe (sem engolir)", async () => {
    h.computeLatestCheckpoint.mockResolvedValue(fullCheckpoint());
    h.computeDurableView.mockResolvedValue({ status: "ready" });
    h.getModelConfig.mockReturnValue(MODEL_CONFIG);
    h.runChatBuildFlow.mockRejectedValue(new Error("modelo explodiu"));
    const result = await resumeAfterHumanReturn({
      userId: "user-1",
      conversationId: "conv-1",
      context: null,
    });
    expect(result).toMatchObject({ resumed: false, reason: "resume_failed", detail: "modelo explodiu" });
  });
});

describe("resumeAfterHumanReturn — identidade e claim (PR-2 F5)", () => {
  it("erro de leitura do gate → run_state_unavailable, checkpoint velho NÃO retoma (fail-closed)", async () => {
    h.computeLatestCheckpoint.mockResolvedValue(fullCheckpoint());
    h.computeDurableView.mockResolvedValue({ status: "ready" });
    h.getModelConfig.mockReturnValue(MODEL_CONFIG);
    h.getPendingLoginIntervention.mockRejectedValue(new Error("conexão caiu"));
    const result = await resumeAfterHumanReturn({
      userId: "user-1",
      conversationId: "conv-1",
      context: "login concluído",
    });
    expect(result).toMatchObject({ resumed: false, reason: "run_state_unavailable" });
    expect(h.runChatBuildFlow).not.toHaveBeenCalled();
  });

  it.each(["run_superseded", "run_stopped"] as const)(
    "run %s + checkpoint sem pedido novo → run_not_active, nada executa",
    async (terminalEvent) => {
      const { run } = await seedRun();
      await appendRunEvent(runStore, {
        runId: run.id,
        epoch: run.epoch,
        type: terminalEvent,
        actor: "user",
        payload: { reason: "encerrado no setup" },
      });
      h.computeLatestCheckpoint.mockResolvedValue(fullCheckpoint());
      h.computeDurableView.mockResolvedValue({ status: "ready" });
      h.getModelConfig.mockReturnValue(MODEL_CONFIG);
      const result = await resumeAfterHumanReturn({
        userId: "user-1",
        conversationId: "conv-1",
        context: null,
      });
      expect(result).toMatchObject({ resumed: false, reason: "run_not_active", runId: run.id });
      expect(h.runChatBuildFlow).not.toHaveBeenCalled();
    }
  );

  it("run terminal + pedido explícito novo → executa SEM o checkpoint velho", async () => {
    const { run } = await seedRun();
    await appendRunEvent(runStore, {
      runId: run.id,
      epoch: run.epoch,
      type: "run_superseded",
      actor: "user",
      payload: { reason: "pedido novo" },
    });
    h.computeLatestCheckpoint.mockResolvedValue(fullCheckpoint());
    h.computeDurableView.mockResolvedValue({ status: "ready" });
    h.getModelConfig.mockReturnValue(MODEL_CONFIG);
    flowOk();
    const result = await resumeAfterHumanReturn({
      userId: "user-1",
      conversationId: "conv-1",
      context: "abra o site novo e leia o título",
    });
    expect(result).toMatchObject({ resumed: true, source: "instruction" });
    const userText = String((h.runChatBuildFlow.mock.calls[0]![0] as Record<string, unknown>).userText);
    expect(userText).toContain("abra o site novo");
    expect(userText).not.toContain("comprar licença no portal");
  });

  it("runId explícito terminal → run_not_active mesmo com contexto (identidade estrita)", async () => {
    const { run } = await seedRun();
    await appendRunEvent(runStore, {
      runId: run.id,
      epoch: run.epoch,
      type: "run_stopped",
      actor: "user",
      payload: {},
    });
    h.computeLatestCheckpoint.mockResolvedValue(fullCheckpoint());
    h.getModelConfig.mockReturnValue(MODEL_CONFIG);
    const result = await resumeAfterHumanReturn({
      userId: "user-1",
      conversationId: "conv-1",
      context: "login concluído",
      runId: run.id,
    });
    expect(result).toMatchObject({ resumed: false, reason: "run_not_active", runId: run.id });
    expect(h.runChatBuildFlow).not.toHaveBeenCalled();
  });

  it("gateId resolvido: duplicado retorna already_resuming sem executar de novo", async () => {
    const { run, gateId } = await seedRun({ withResolvedGate: true });
    h.computeLatestCheckpoint.mockResolvedValue(fullCheckpoint());
    h.computeDurableView.mockResolvedValue({ status: "ready" });
    h.getModelConfig.mockReturnValue(MODEL_CONFIG);
    flowOk();
    const first = await resumeAfterHumanReturn({
      userId: "user-1",
      conversationId: "conv-1",
      context: "login concluído",
      runId: run.id,
      gateId,
    });
    const second = await resumeAfterHumanReturn({
      userId: "user-1",
      conversationId: "conv-1",
      context: "login concluído",
      runId: run.id,
      gateId,
    });
    expect(first).toMatchObject({ resumed: true, runId: run.id, gateId });
    expect(second).toMatchObject({ resumed: false, reason: "already_resuming", runId: run.id, gateId });
    expect(h.runChatBuildFlow).toHaveBeenCalledTimes(1);
    const claims = (await runStore.listEvents(run.id)).filter(
      (e) => e.idempotencyKey === `resume:${gateId}`
    );
    expect(claims).toHaveLength(1);
  });

  it("sem modelo não queima o claim: mesma devolução retoma quando o modelo volta", async () => {
    const { run, gateId } = await seedRun({ withResolvedGate: true });
    h.computeLatestCheckpoint.mockResolvedValue(fullCheckpoint());
    h.computeDurableView.mockResolvedValue({ status: "ready" });
    h.getModelConfig.mockReturnValue(null);
    const first = await resumeAfterHumanReturn({
      userId: "user-1",
      conversationId: "conv-1",
      context: "login concluído",
      gateId,
    });
    expect(first).toMatchObject({ resumed: false, reason: "model_not_configured" });
    h.getModelConfig.mockReturnValue(MODEL_CONFIG);
    flowOk();
    const second = await resumeAfterHumanReturn({
      userId: "user-1",
      conversationId: "conv-1",
      context: "login concluído",
      gateId,
    });
    expect(second).toMatchObject({ resumed: true, runId: run.id, gateId });
    expect(h.runChatBuildFlow).toHaveBeenCalledTimes(1);
  });

  it("gateId de outro run (mismatch) → run_not_active, nada executa", async () => {
    const a = await seedRun({ withResolvedGate: true });
    const b = await seedRun({ conversationId: "conv-2", objective: "outra tarefa" });
    h.computeLatestCheckpoint.mockResolvedValue(fullCheckpoint());
    h.getModelConfig.mockReturnValue(MODEL_CONFIG);
    const result = await resumeAfterHumanReturn({
      userId: "user-1",
      conversationId: "conv-1",
      context: "login concluído",
      runId: b.run.id,
      gateId: a.gateId,
    });
    expect(result).toMatchObject({ resumed: false, reason: "run_not_active" });
    expect(h.runChatBuildFlow).not.toHaveBeenCalled();
  });

  it("sem ids: resolve o run ativo do BOT em outra conversa e o objetivo dele dirige", async () => {
    const { run } = await seedRun({
      conversationId: "conv-sala",
      botId: "bot-loja",
      objective: "ver produtos na Kiwify",
    });
    h.computeLatestCheckpoint.mockResolvedValue(fullCheckpoint());
    h.computeDurableView.mockResolvedValue({ status: "ready" });
    h.getModelConfig.mockReturnValue(MODEL_CONFIG);
    flowOk();
    const result = await resumeAfterHumanReturn({
      userId: "user-1",
      conversationId: "conv-1",
      context: "login concluído",
      botId: "bot-loja",
    });
    expect(result).toMatchObject({ resumed: true, runId: run.id });
    const userText = String((h.runChatBuildFlow.mock.calls[0]![0] as Record<string, unknown>).userText);
    expect(userText).toContain("ver produtos na Kiwify");
    const claims = (await runStore.listEvents(run.id)).filter((e) =>
      e.idempotencyKey?.startsWith(`resume:${run.id}:`)
    );
    expect(claims).toHaveLength(1);
  });

  it("dono de outro worker → already_resuming, sem executar e sem queimar o claim do gate", async () => {
    const { run, gateId } = await seedRun({ withResolvedGate: true });
    await claimRunOwnership(runStore, run.id, "worker-outro-processo", new Date());
    h.computeLatestCheckpoint.mockResolvedValue(fullCheckpoint());
    h.computeDurableView.mockResolvedValue({ status: "ready" });
    h.getModelConfig.mockReturnValue(MODEL_CONFIG);
    flowOk();
    const result = await resumeAfterHumanReturn({
      userId: "user-1",
      conversationId: "conv-1",
      context: "login concluído",
      runId: run.id,
      gateId,
    });
    expect(result).toMatchObject({
      resumed: false,
      reason: "already_resuming",
      runId: run.id,
      gateId,
    });
    expect(h.runChatBuildFlow).not.toHaveBeenCalled();
    const claims = (await runStore.listEvents(run.id)).filter(
      (e) => e.idempotencyKey === `resume:${gateId}`
    );
    expect(claims).toHaveLength(0);
  });
});
