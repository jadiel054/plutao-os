/**
 * FATIA B — contrato HTTP do gate por identidade:
 * GET ?botId= → { gate, run }; POST cancel por identidade estrita
 * (mismatch/sem gate = 409); falha de estado = 503 nomeado.
 * gateView/recorder reais sobre FakeRunStore; só auth/ownership mockados.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const h = vi.hoisted(() => ({
  user: { id: "user-1" } as { id: string } | null,
  ownershipStatus: 200 as 200 | 404,
}));

vi.mock("@/lib/auth/session", () => ({
  getAuthOrGuestUser: async () => h.user,
}));
vi.mock("@/app/api/conversations/[id]/route", () => ({
  checkConversationOwnership: async () =>
    h.ownershipStatus === 200
      ? { status: 200 as const, conversation: { id: "conv-1" } }
      : { status: 404 as const, conversation: null },
}));

import { GET, POST } from "../route";
import { FakeRunStore } from "@/lib/runs/fakeRunStore";
import { setRunStoreForTests } from "@/lib/runs/runStore";
import { ensureRunForStep, recordGateOpened } from "@/lib/runs/runRecorder";

let store: FakeRunStore;

async function seedGate(conversationId = "conv-1", botId: string | null = null) {
  const run = await ensureRunForStep({
    userId: "user-1",
    botId,
    conversationId,
    objective: "ver produtos na Kiwify",
    explicitNewRequest: true,
    store,
  });
  await recordGateOpened({
    conversationId,
    userId: "user-1",
    botId,
    objective: "ver produtos na Kiwify",
    gateKind: "login_password",
    pageUrl: "https://dashboard.kiwify.com.br/login?next=/produtos",
    reason: "Parei numa tela de login da Kiwify",
    run,
    store,
  });
  const gate = await store.getPendingGate(run.id);
  if (!gate) throw new Error("gate não abriu no setup");
  return { run, gate };
}

function getReq(query = "") {
  return new NextRequest(
    `http://localhost/api/computer/conv-1/gate${query}`
  );
}
function postReq(body: unknown, query = "") {
  return new NextRequest(`http://localhost/api/computer/conv-1/gate${query}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
const params = { params: Promise.resolve({ conversationId: "conv-1" }) };

beforeEach(() => {
  store = new FakeRunStore();
  setRunStoreForTests(store);
  h.user = { id: "user-1" };
  h.ownershipStatus = 200;
});

describe("GET /api/computer/[conversationId]/gate", () => {
  it("200 com gate+run do contrato, sem segredo nem query", async () => {
    const { run, gate } = await seedGate();
    const res = await GET(getReq(), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.gate).toMatchObject({
      id: gate.id,
      kind: "login_password",
      platform: "dashboard.kiwify.com.br",
      origin: "https://dashboard.kiwify.com.br",
      accountLabel: null,
      reason: "Parei numa tela de login da Kiwify",
    });
    expect(body.gate.expiresAt).toBeTruthy();
    expect(body.gate.createdAt).toBeTruthy();
    expect(body.run).toMatchObject({
      id: run.id,
      status: "waiting_user",
      objective: "ver produtos na Kiwify",
      botId: null,
      conversationId: "conv-1",
    });
    expect(body.run.updatedAt).toBeTruthy();
    expect(body.superseded).toBeNull();
    expect(body.lastGateClosed).toBeNull();
    expect(JSON.stringify(body)).not.toContain("next=");
  });

  it("sem run/gate → gate/run/superseded/lastGateClosed nulos", async () => {
    const res = await GET(getReq(), params);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ gate: null, run: null, superseded: null, lastGateClosed: null, source: null, hasStepAfterGateClose: null });
  });

  it("fallback por bot: gate do bot em outra conversa aparece com ?botId=", async () => {
    const { gate } = await seedGate("conv-sessao", "bot-loja");
    const res = await GET(getReq("?botId=bot-loja"), params);
    const body = await res.json();
    expect(body.gate.id).toBe(gate.id);
    expect(body.run.conversationId).toBe("conv-sessao");
    // Sem botId, a conversa da sala não pesca o gate do bot.
    const semBot = await (await GET(getReq(), params)).json();
    expect(semBot).toEqual({ gate: null, run: null, superseded: null, lastGateClosed: null, source: null, hasStepAfterGateClose: null });
  });

  it("401 sem usuário, 404 conversa de outro dono", async () => {
    h.user = null;
    expect((await GET(getReq(), params)).status).toBe(401);
    h.user = { id: "user-1" };
    h.ownershipStatus = 404;
    expect((await GET(getReq(), params)).status).toBe(404);
  });

  it("falha de estado → 503 GATE_STATE_UNAVAILABLE (nunca gate inventado)", async () => {
    await seedGate();
    store.failNextRead = new Error("conexão caiu");
    const res = await GET(getReq(), params);
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe("GATE_STATE_UNAVAILABLE");
  });
});

describe("POST /api/computer/[conversationId]/gate — cancel por identidade", () => {
  it("gateId certo → { ok: true, gate: null } e gate cancelado", async () => {
    const { gate } = await seedGate();
    const res = await POST(postReq({ action: "cancel", gateId: gate.id }), params);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, gate: null });
    expect((await store.getGate(gate.id))?.status).toBe("cancelled");
  });

  it("gateId diferente → 409 GATE_MISMATCH e nada cancela", async () => {
    const { gate } = await seedGate();
    const res = await POST(
      postReq({ action: "cancel", gateId: "outro-gate" }),
      params
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("GATE_MISMATCH");
    expect((await store.getGate(gate.id))?.status).toBe("pending");
  });

  it("sem gate pendente → 409 NO_PENDING_GATE (decisão documentada)", async () => {
    const res = await POST(
      postReq({ action: "cancel", gateId: "qualquer" }),
      params
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("NO_PENDING_GATE");
  });

  it("action/gateId inválidos → 400", async () => {
    expect(
      (await POST(postReq({ action: "resolve", gateId: "x" }), params)).status
    ).toBe(400);
    expect((await POST(postReq({ action: "cancel" }), params)).status).toBe(400);
  });
});
