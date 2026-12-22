/**
 * FATIA B — gate/card por identidade (§5.2), cenários R1/R4/R5 no nível
 * do backend: o gate pendente é lido da linha `gates` do run vigente,
 * não da janela de eventos da conversa. Integração com FakeRunStore
 * fiel (transação/CAS/uniques), recorder real e gateView real.
 *
 * Decisões documentadas aqui:
 * - Cancelar sem gate pendente (inclusive cancelar de novo) é conflito
 *   nomeado `no_pending_gate` → 409 na rota, nunca sucesso silencioso.
 * - Fallback por bot exige dono estrito (run.userId === userId); sem
 *   userId não há fallback. Gate da conversa vence o do bot; run da
 *   conversa sem gate não sombreia gate pendente do bot (restos 349).
 * - Gate legado sem expiresAt não expira; gate novo nasce com TTL 24h.
 */
import { describe, expect, it } from "vitest";
import { FakeRunStore } from "../fakeRunStore";
import {
  appendRunEvent,
  createRun,
  foldPersistedRun,
  openGate,
  GateAlreadyPendingError,
} from "../runStore";
import {
  ensureRunForStep,
  recordGateOpened,
  recordObservation,
  recordTakeoverForConversation,
  GATE_TTL_MS,
} from "../runRecorder";
import {
  cancelPendingGate,
  pendingGateToDto,
  resolvePendingGate,
} from "../gateView";
import { claimRunOwnership, RUN_OWNER_LEASE_MS } from "../runOwner";

const NOW = new Date("2026-12-20T12:00:00.000Z");

async function runWithGate(
  store: FakeRunStore,
  opts: {
    conversationId?: string;
    botId?: string | null;
    userId?: string | null;
    objective?: string;
    gateKind?: "login_password" | "login_code" | "manual_login";
    pageUrl?: string;
    reason?: string;
    expiresAt?: Date | null;
  } = {}
) {
  const conversationId = opts.conversationId ?? "conv-1";
  const run = await ensureRunForStep({
    userId: opts.userId === undefined ? "user-1" : opts.userId,
    botId: opts.botId ?? null,
    conversationId,
    objective: opts.objective ?? "ver produtos na Kiwify",
    explicitNewRequest: true,
    store,
  });
  const waiting = await recordGateOpened({
    conversationId,
    userId: opts.userId === undefined ? "user-1" : opts.userId,
    botId: opts.botId ?? null,
    objective: opts.objective ?? "ver produtos na Kiwify",
    gateKind: opts.gateKind ?? "login_password",
    pageUrl: opts.pageUrl ?? "https://dashboard.kiwify.com.br/login?next=/produtos",
    reason: opts.reason ?? "Parei numa tela de login da Kiwify",
    run,
    store,
    now: NOW,
    ...(opts.expiresAt !== undefined ? { expiresAt: opts.expiresAt } : {}),
  });
  const gate = await store.getPendingGate(run.id);
  if (!gate) throw new Error("gate não abriu no setup do teste");
  return { run: waiting, gate };
}

describe("R1 — gate sobrevive a 100+ eventos (leitura por identidade)", () => {
  it("120 observações/pensamentos depois, o gate é o mesmo, com motivo e DTO sem segredo", async () => {
    const store = new FakeRunStore();
    const { run, gate } = await runWithGate(store);
    expect(run.status).toBe("waiting_user");
    // TTL padrão: gate nasce com prazo now+24h.
    expect(gate.expiresAt?.getTime()).toBe(NOW.getTime() + GATE_TTL_MS);

    // Conversa longa: eventos irrelevantes não apagam a espera (na
    // leitura velha, 30 eventos bastavam para o card sumir).
    let current = run;
    for (let i = 0; i < 120; i++) {
      current =
        i % 3 === 0
          ? await recordObservation(
              current,
              { note: `evento irrelevante ${i}` },
              store
            )
          : (
              await appendRunEvent(store, {
                runId: current.id,
                epoch: current.epoch,
                type: i % 3 === 1 ? "thought" : "observation",
                actor: i % 3 === 1 ? "model" : "harness",
                payload: { i },
              })
            ).run;
    }
    expect((await store.listEvents(run.id)).length).toBeGreaterThan(120);

    const resolution = await resolvePendingGate({
      conversationId: "conv-1",
      userId: "user-1",
      store,
      now: new Date(NOW.getTime() + 60_000),
    });
    expect(resolution.expired).toBe(false);
    expect(resolution.source).toBe("conversation");
    expect(resolution.gate?.id).toBe(gate.id);
    expect(resolution.reason).toBe("Parei numa tela de login da Kiwify");
    expect(resolution.run?.status).toBe("waiting_user");

    // Payload do gate_opened carrega a identidade do gate.
    const opened = (await store.listEvents(run.id)).find(
      (e) => e.type === "gate_opened"
    );
    expect(opened?.payload.gateId).toBe(gate.id);
    expect(JSON.stringify(opened?.payload)).not.toContain("next=/produtos");

    // DTO do contrato: exato, sem segredo/URL longa.
    const dto = pendingGateToDto(resolution);
    expect(dto.gate).toMatchObject({
      id: gate.id,
      kind: "login_password",
      platform: "dashboard.kiwify.com.br",
      origin: "https://dashboard.kiwify.com.br",
      accountLabel: null,
      reason: "Parei numa tela de login da Kiwify",
    });
    expect(dto.gate?.expiresAt).toBe(
      new Date(NOW.getTime() + GATE_TTL_MS).toISOString()
    );
    expect(dto.run).toMatchObject({
      id: run.id,
      status: "waiting_user",
      objective: "ver produtos na Kiwify",
      botId: null,
      conversationId: "conv-1",
    });
    const fold = await foldPersistedRun(store, run.id);
    expect(fold.pendingGateKind).toBe("login_password");
  });

  it("motivo de gate legado sem gateId no payload cai no último gate_opened", async () => {
    const store = new FakeRunStore();
    const { run, gate } = await runWithGate(store);
    // Simula gate aberto antes da Fatia B (payload sem gateId).
    const opened = store.events.find((e) => e.type === "gate_opened");
    if (!opened) throw new Error("sem gate_opened");
    delete opened.payload.gateId;
    const resolution = await resolvePendingGate({
      conversationId: "conv-1",
      userId: "user-1",
      store,
      now: NOW,
    });
    expect(resolution.gate?.id).toBe(gate.id);
    expect(resolution.reason).toBe("Parei numa tela de login da Kiwify");
    expect(run.id).toBe(gate.runId);
  });
});

describe("R4 — takeover/erro/ligar-desligar não fecham o gate", () => {
  it("takeover_started/ended + observation de erro: gate continua, run volta waiting_user", async () => {
    const store = new FakeRunStore();
    const { run, gate } = await runWithGate(store, {
      gateKind: "manual_login",
      pageUrl: "https://www.mercadolivre.com.br/login?next=/afiliados",
      reason: "login manual no Mercado Livre",
      objective: "ver afiliados no Mercado Livre",
    });

    await recordTakeoverForConversation({
      conversationId: "conv-1",
      started: true,
      store,
    });
    expect((await store.getRun(run.id))?.status).toBe("takeover");
    // Durante o takeover o gate continua legível por identidade.
    let resolution = await resolvePendingGate({
      conversationId: "conv-1",
      userId: "user-1",
      store,
      now: NOW,
    });
    expect(resolution.gate?.id).toBe(gate.id);

    // Erro de observação e ligar/desligar o computador não fecham gate.
    const takeoverRun = await store.getRun(run.id);
    await recordObservation(
      takeoverRun!,
      { error: "snapshot falhou", computerPower: "off" },
      store
    );
    await recordObservation(
      (await store.getRun(run.id))!,
      { computerPower: "on" },
      store
    );

    await recordTakeoverForConversation({
      conversationId: "conv-1",
      started: false,
      store,
    });
    resolution = await resolvePendingGate({
      conversationId: "conv-1",
      userId: "user-1",
      store,
      now: NOW,
    });
    expect(resolution.gate?.id).toBe(gate.id);
    expect(resolution.gate?.kind).toBe("manual_login");
    expect(resolution.run?.status).toBe("waiting_user");
    expect((await store.getGate(gate.id))?.status).toBe("pending");
  });
});

describe("R5 — gate manual nomeado, sem URL longa", () => {
  it("DTO manual_login com origem limpa e plataforma nomeada", async () => {
    const store = new FakeRunStore();
    await runWithGate(store, {
      gateKind: "manual_login",
      pageUrl: "https://www.mercadolivre.com.br/login?next=/afiliados&sig=segredo",
      reason: "Mercado Livre: login manual, sem guardar",
    });
    const dto = pendingGateToDto(
      await resolvePendingGate({
        conversationId: "conv-1",
        userId: "user-1",
        store,
        now: NOW,
      })
    );
    expect(dto.gate?.kind).toBe("manual_login");
    expect(dto.gate?.platform).toBe("mercadolivre.com.br");
    expect(dto.gate?.origin).toBe("https://www.mercadolivre.com.br");
    expect(JSON.stringify(dto)).not.toContain("segredo");
    expect(JSON.stringify(dto)).not.toContain("next=");
  });
});

describe("expiração explícita (lazy expiry)", () => {
  it("expiresAt <= now fecha como expired, run volta running, segunda leitura não reexpira", async () => {
    const store = new FakeRunStore();
    const { run, gate } = await runWithGate(store, {
      expiresAt: new Date(NOW.getTime() + 1000),
    });
    const after = new Date(NOW.getTime() + 1000); // fronteira: <= expira
    const resolution = await resolvePendingGate({
      conversationId: "conv-1",
      userId: "user-1",
      store,
      now: after,
    });
    expect(resolution.gate).toBeNull();
    expect(resolution.expired).toBe(true);
    expect(resolution.run?.status).toBe("running");
    expect((await store.getGate(gate.id))?.status).toBe("expired");
    const closing = (await store.listEvents(run.id)).find(
      (e) => e.type === "gate_cancelled"
    );
    expect(closing?.payload.gateOutcome).toBe("expired");
    expect(closing?.payload.gateId).toBe(gate.id);

    const again = await resolvePendingGate({
      conversationId: "conv-1",
      userId: "user-1",
      store,
      now: after,
    });
    expect(again.gate).toBeNull();
    expect(again.expired).toBe(false);
    expect(again.run?.status).toBe("running");
    const fold = await foldPersistedRun(store, run.id);
    expect(fold.status).toBe("running");
    expect(fold.pendingGateKind).toBeNull();
  });

  it("gate legado sem expiresAt não expira sozinho", async () => {
    const store = new FakeRunStore();
    const { gate } = await runWithGate(store, { expiresAt: null });
    const resolution = await resolvePendingGate({
      conversationId: "conv-1",
      userId: "user-1",
      store,
      now: new Date(NOW.getTime() + 365 * 24 * 60 * 60 * 1000),
    });
    expect(resolution.gate?.id).toBe(gate.id);
    expect(resolution.expired).toBe(false);
  });
});

describe("cancelamento por identidade estrita", () => {
  it("id errado não cancela; id certo cancela; cancelar de novo é conflito nomeado", async () => {
    const store = new FakeRunStore();
    const { run, gate } = await runWithGate(store);

    const wrong = await cancelPendingGate({
      conversationId: "conv-1",
      userId: "user-1",
      gateId: "gate-que-nao-existe",
      store,
      now: NOW,
    });
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) {
      expect(wrong.reason).toBe("gate_mismatch");
      expect(wrong.pendingGateId).toBe(gate.id);
    }
    expect((await store.getGate(gate.id))?.status).toBe("pending");
    expect((await store.getRun(run.id))?.status).toBe("waiting_user");

    const ok = await cancelPendingGate({
      conversationId: "conv-1",
      userId: "user-1",
      gateId: gate.id,
      store,
      now: NOW,
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.run.status).toBe("running");
    expect((await store.getGate(gate.id))?.status).toBe("cancelled");

    // Sem gate pendente = 409 documentado (não é sucesso idempotente).
    const again = await cancelPendingGate({
      conversationId: "conv-1",
      userId: "user-1",
      gateId: gate.id,
      store,
      now: NOW,
    });
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.reason).toBe("no_pending_gate");
  });

  it("cancelar gate já expirado: lazy expiry fecha como expired e o cancel conflita", async () => {
    const store = new FakeRunStore();
    const { gate } = await runWithGate(store, {
      expiresAt: new Date(NOW.getTime() - 1),
    });
    const result = await cancelPendingGate({
      conversationId: "conv-1",
      userId: "user-1",
      gateId: gate.id,
      store,
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("no_pending_gate");
    expect((await store.getGate(gate.id))?.status).toBe("expired");
  });
});

describe("fallback por bot (sala ≠ conversa da sessão)", () => {
  it("acha o gate do bot em outra conversa só com dono estrito", async () => {
    const store = new FakeRunStore();
    const { gate } = await runWithGate(store, {
      conversationId: "conv-sessao",
      botId: "bot-loja",
      userId: "user-1",
    });

    const found = await resolvePendingGate({
      conversationId: "conv-sala",
      botId: "bot-loja",
      userId: "user-1",
      store,
      now: NOW,
    });
    expect(found.source).toBe("bot");
    expect(found.gate?.id).toBe(gate.id);
    expect(found.run?.conversationId).toBe("conv-sessao");

    // Outro dono nunca vê o gate do bot.
    const other = await resolvePendingGate({
      conversationId: "conv-sala",
      botId: "bot-loja",
      userId: "user-2",
      store,
      now: NOW,
    });
    expect(other.gate).toBeNull();
    expect(other.run).toBeNull();

    // Sem userId não há fallback (identidade estrita).
    const anonymous = await resolvePendingGate({
      conversationId: "conv-sala",
      botId: "bot-loja",
      store,
      now: NOW,
    });
    expect(anonymous.gate).toBeNull();
    expect(anonymous.run).toBeNull();
  });

  it("restos 349: run da conversa sem gate NÃO sombreia o gate pendente do bot", async () => {
    const store = new FakeRunStore();
    const { gate } = await runWithGate(store, {
      conversationId: "conv-sessao",
      botId: "bot-loja",
      userId: "user-1",
      gateKind: "manual_login",
      pageUrl: "https://www.mercadolivre.com.br/login",
      objective: "ver afiliados no Mercado Livre",
    });
    await createRun(store, {
      userId: "user-1",
      botId: "bot-loja",
      conversationId: "conv-sala",
      objective: "outra tarefa na sala",
    });
    const resolution = await resolvePendingGate({
      conversationId: "conv-sala",
      botId: "bot-loja",
      userId: "user-1",
      store,
      now: NOW,
    });
    expect(resolution.source).toBe("bot");
    expect(resolution.gate?.id).toBe(gate.id);
    expect(resolution.gate?.kind).toBe("manual_login");
    expect(resolution.run?.conversationId).toBe("conv-sessao");
    // Cancelar por identidade a partir da sala também alcança o gate.
    const cancelled = await cancelPendingGate({
      conversationId: "conv-sala",
      botId: "bot-loja",
      userId: "user-1",
      gateId: gate.id,
      store,
      now: NOW,
    });
    expect(cancelled.ok).toBe(true);
  });

  it("sem gate em nenhum, o run da conversa segue sendo a presença", async () => {
    const store = new FakeRunStore();
    await createRun(store, {
      userId: "user-1",
      botId: "bot-loja",
      conversationId: "conv-sessao",
      objective: "tarefa do bot sem gate",
    });
    const ownRun = await createRun(store, {
      userId: "user-1",
      botId: "bot-loja",
      conversationId: "conv-sala",
      objective: "outra tarefa na sala",
    });
    const resolution = await resolvePendingGate({
      conversationId: "conv-sala",
      botId: "bot-loja",
      userId: "user-1",
      store,
      now: NOW,
    });
    expect(resolution.source).toBe("conversation");
    expect(resolution.run?.id).toBe(ownRun.id);
    expect(resolution.gate).toBeNull();
  });

  it("gate da conversa vence gate do bot; dono estrito continua valendo", async () => {
    const store = new FakeRunStore();
    await runWithGate(store, {
      conversationId: "conv-sessao",
      botId: "bot-loja",
      userId: "user-1",
      objective: "gate do bot",
    });
    const { gate: conversationGate } = await runWithGate(store, {
      conversationId: "conv-sala",
      botId: "bot-loja",
      userId: "user-1",
      objective: "gate da sala",
    });
    const resolution = await resolvePendingGate({
      conversationId: "conv-sala",
      botId: "bot-loja",
      userId: "user-1",
      store,
      now: NOW,
    });
    expect(resolution.source).toBe("conversation");
    expect(resolution.gate?.id).toBe(conversationGate.id);
    // Outro dono: run da conversa dele não pesca gate do bot alheio.
    const other = await resolvePendingGate({
      conversationId: "conv-sala",
      botId: "bot-loja",
      userId: "user-2",
      store,
      now: NOW,
    });
    expect(other.gate).toBeNull();
    expect(other.run).toBeNull();
  });

  it("run da conversa de outro dono não vaza gate nem run", async () => {
    const store = new FakeRunStore();
    await runWithGate(store, { userId: "user-1" });
    const resolution = await resolvePendingGate({
      conversationId: "conv-1",
      userId: "user-2",
      store,
      now: NOW,
    });
    expect(resolution.gate).toBeNull();
    expect(resolution.run).toBeNull();
  });
});

describe("um gate por run + falha fechada", () => {
  it("segundo gate diferente lança; mesmo gate é idempotente", async () => {
    const store = new FakeRunStore();
    const { run, gate } = await runWithGate(store);
    await expect(
      openGate(store, {
        runId: run.id,
        epoch: run.epoch,
        kind: "manual_login",
        platform: "mercadolivre.com.br",
        origin: "https://www.mercadolivre.com.br",
      })
    ).rejects.toBeInstanceOf(GateAlreadyPendingError);
    const again = await openGate(store, {
      runId: run.id,
      epoch: run.epoch,
      kind: "login_password",
      platform: "dashboard.kiwify.com.br",
      origin: "https://dashboard.kiwify.com.br",
    });
    expect(again.alreadyOpen).toBe(true);
    expect(again.gate.id).toBe(gate.id);
    expect(
      [...store.gates.values()].filter((g) => g.status === "pending")
    ).toHaveLength(1);
  });

  it("erro de leitura de estado lança (nunca gate inventado nem null silencioso)", async () => {
    const store = new FakeRunStore();
    await runWithGate(store);
    store.failNextRead = new Error("conexão caiu");
    await expect(
      resolvePendingGate({
        conversationId: "conv-1",
        userId: "user-1",
        store,
        now: NOW,
      })
    ).rejects.toThrow("conexão caiu");
  });

  it("findActiveRunForBot/getGate por identidade", async () => {
    const store = new FakeRunStore();
    const { run, gate } = await runWithGate(store, { botId: "bot-loja" });
    expect((await store.findActiveRunForBot("bot-loja"))?.id).toBe(run.id);
    expect(await store.findActiveRunForBot("bot-inexistente")).toBeNull();
    expect((await store.getGate(gate.id))?.id).toBe(gate.id);
    expect(await store.getGate("gate-inexistente")).toBeNull();
  });
});

describe("restos 347 — DTO source + hasStepAfterGateClose", () => {
  it("cancelado sem passo: DTO expõe source e hasStep=false (fantasma sem janela)", async () => {
    const store = new FakeRunStore();
    const { gate } = await runWithGate(store, {
      conversationId: "conv-principal",
      botId: "bot-loja",
    });
    const cancelled = await cancelPendingGate({
      conversationId: "conv-sala",
      botId: "bot-loja",
      userId: "user-1",
      gateId: gate.id,
      store,
      now: NOW,
    });
    expect(cancelled.ok).toBe(true);
    const resolution = await resolvePendingGate({
      conversationId: "conv-sala",
      botId: "bot-loja",
      userId: "user-1",
      store,
      now: new Date(NOW.getTime() + 24 * 60 * 60 * 1000),
    });
    expect(resolution.source).toBe("bot");
    expect(resolution.run?.conversationId).toBe("conv-principal");
    expect(resolution.lastGateClosed?.outcome).toBe("cancelled");
    expect(resolution.hasStepAfterGateClose).toBe(false);
    const dto = pendingGateToDto(resolution);
    expect(dto.source).toBe("bot");
    expect(dto.hasStepAfterGateClose).toBe(false);
    expect(dto.gate).toBeNull();
  });

  it("passo real depois do fechamento: hasStep=true; enfileirar não é passo", async () => {
    const store = new FakeRunStore();
    const { run, gate } = await runWithGate(store);
    await cancelPendingGate({
      conversationId: "conv-1",
      userId: "user-1",
      gateId: gate.id,
      store,
      now: NOW,
    });
    const afterCancel = (await store.getRun(run.id))!;
    await appendRunEvent(store, {
      runId: run.id,
      epoch: afterCancel.epoch,
      type: "message_queued",
      actor: "user",
      payload: { preview: "depois" },
    });
    let resolution = await resolvePendingGate({
      conversationId: "conv-1",
      userId: "user-1",
      store,
      now: NOW,
    });
    expect(resolution.hasStepAfterGateClose).toBe(false);

    const current = (await store.getRun(run.id))!;
    await appendRunEvent(store, {
      runId: run.id,
      epoch: current.epoch,
      type: "thought",
      actor: "model",
      payload: { text: "retomando" },
    });
    resolution = await resolvePendingGate({
      conversationId: "conv-1",
      userId: "user-1",
      store,
      now: NOW,
    });
    expect(resolution.hasStepAfterGateClose).toBe(true);
    expect(pendingGateToDto(resolution).source).toBe("conversation");
  });

  it("gate pendente: hasStep=null (não aplicável), source presente", async () => {
    const store = new FakeRunStore();
    await runWithGate(store);
    const dto = pendingGateToDto(
      await resolvePendingGate({
        conversationId: "conv-1",
        userId: "user-1",
        store,
        now: NOW,
      })
    );
    expect(dto.gate).not.toBeNull();
    expect(dto.hasStepAfterGateClose).toBeNull();
    expect(dto.source).toBe("conversation");
  });
});

describe("reaper na leitura (PR-2 dono do run)", () => {
  it("running órfão (lease vencido) fecha worker_lost na leitura do gate", async () => {
    const store = new FakeRunStore();
    const run = await createRun(store, {
      userId: "user-1",
      botId: null,
      conversationId: "conv-1",
      objective: "ver produtos na Kiwify",
      createdBy: "user",
    });
    await claimRunOwnership(store, run.id, "worker-morto", run.updatedAt);
    const later = new Date(
      run.updatedAt.getTime() + RUN_OWNER_LEASE_MS * 2 + 1_000
    );
    const resolution = await resolvePendingGate({
      conversationId: "conv-1",
      userId: "user-1",
      store,
      now: later,
    });
    expect(resolution.gate).toBeNull();
    expect(resolution.run?.status).toBe("failed");
    const failed = (await store.listEvents(run.id)).filter(
      (e) => e.type === "run_failed"
    );
    expect(failed).toHaveLength(1);
    expect(failed[0]!.payload.reason).toBe("worker_lost");
  });

  it("waiting com lease vencido NUNCA é reapado na leitura", async () => {
    const store = new FakeRunStore();
    const { run, gate } = await runWithGate(store);
    await claimRunOwnership(store, run.id, "worker-a", NOW);
    const resolution = await resolvePendingGate({
      conversationId: "conv-1",
      userId: "user-1",
      store,
      // Lease vencido há muito, gate ainda dentro do TTL de 24h.
      now: new Date(NOW.getTime() + 2 * 60 * 60_000),
    });
    expect(resolution.gate?.id).toBe(gate.id);
    expect(resolution.run?.status).toBe("waiting_user");
    expect((await store.getRun(run.id))!.status).toBe("waiting_user");
  });
});
