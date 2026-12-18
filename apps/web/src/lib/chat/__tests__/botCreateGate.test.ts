/**
 * F3 do teste de fogo — gate de criação de bot pelo chat.
 * Abrir o card não cria nada; aprovar cria de verdade e anuncia;
 * recusar/falhar anuncia sem fingir sucesso; card igual não duplica.
 */
import { describe, expect, it, vi } from "vitest";
import type { WriteGateRow } from "@plutao/db";
import {
  announceBotCreateRejection,
  executeBotCreateGate,
  isBotCreateGate,
  requestBotCreationGate,
  type BotCreateGateDeps,
} from "@/lib/chat/botCreateGate";

function gateRow(over: Partial<WriteGateRow> = {}): WriteGateRow {
  return {
    id: "gate-1",
    userId: "user-1",
    missionId: null,
    executionId: null,
    provider: "system",
    capability: "bots.create",
    target: "Atlas",
    summary: 'Criar o bot "Atlas" para cuidar da loja',
    payload: { name: "Atlas", purpose: "cuidar da loja", conversationId: "conv-1" },
    payloadHash: "hash",
    contentPreview: "prévia",
    status: "pending",
    decision: null,
    decidedAt: null,
    consumedAt: null,
    consumedBy: null,
    executedAt: null,
    result: null,
    error: null,
    expiresAt: new Date(Date.now() + 60_000),
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  } as WriteGateRow;
}

function deps(over: Partial<BotCreateGateDeps> = {}): BotCreateGateDeps {
  return {
    listPendingGates: vi.fn(async () => []),
    createWriteGate: vi.fn(async (input) =>
      gateRow({
        provider: input.provider,
        capability: input.capability,
        target: input.target,
        summary: input.summary,
        payload: input.payload,
        contentPreview: input.contentPreview ?? null,
        executionId: input.executionId ?? null,
        missionId: input.missionId ?? null,
      })
    ),
    createBotForUser: vi.fn(async () => ({
      ok: true as const,
      bot: { id: "bot-9", name: "Atlas" } as never,
    })),
    finalizeGateExecution: vi.fn(async () => gateRow({ status: "executed" })),
    persistAssistantMessage: vi.fn(async () => undefined),
    ...over,
  };
}

describe("requestBotCreationGate — abrir o card não cria bot", () => {
  it("cria gate system/bots.create com payload e sem executionId", async () => {
    const d = deps();
    const result = await requestBotCreationGate(
      { userId: "user-1", conversationId: "conv-1", name: "Atlas", purpose: "cuidar da loja" },
      d
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.duplicate).toBe(false);
    expect(d.createWriteGate).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        missionId: null,
        executionId: null,
        provider: "system",
        capability: "bots.create",
        target: "Atlas",
        payload: { name: "Atlas", purpose: "cuidar da loja", conversationId: "conv-1" },
      })
    );
    expect(d.createBotForUser).not.toHaveBeenCalled();
  });

  it("dedup: card pendente com o mesmo nome não duplica", async () => {
    const existing = gateRow({ id: "gate-existente" });
    const d = deps({ listPendingGates: vi.fn(async () => [existing]) });
    const result = await requestBotCreationGate(
      { userId: "user-1", conversationId: "conv-2", name: "atlas", purpose: "outra missão" },
      d
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.duplicate).toBe(true);
    expect(result.gate.id).toBe("gate-existente");
    expect(d.createWriteGate).not.toHaveBeenCalled();
  });

  it("card pendente de outro nome/provedor não bloqueia", async () => {
    const d = deps({
      listPendingGates: vi.fn(async () => [
        gateRow({ id: "g1", payload: { name: "Bia", purpose: null, conversationId: "c" } }),
        gateRow({ id: "g2", provider: "github", capability: "repo_create" }),
      ]),
    });
    const result = await requestBotCreationGate(
      { userId: "user-1", conversationId: "conv-1", name: "Atlas", purpose: null },
      d
    );
    expect(result.ok && result.duplicate).toBe(false);
    expect(d.createWriteGate).toHaveBeenCalledTimes(1);
  });

  it("nome inválido não abre card", async () => {
    const d = deps();
    const result = await requestBotCreationGate(
      { userId: "user-1", conversationId: "conv-1", name: "A", purpose: null },
      d
    );
    expect(result.ok).toBe(false);
    expect(d.createWriteGate).not.toHaveBeenCalled();
  });
});

describe("executeBotCreateGate — aprovação cria de verdade", () => {
  const payload = { name: "Atlas", purpose: "cuidar da loja", conversationId: "conv-1" };

  it("cria o bot, finaliza o gate com nome e rota, anuncia na conversa", async () => {
    const d = deps();
    const result = await executeBotCreateGate(
      { userId: "user-1", gateId: "gate-1", payload },
      d
    );
    expect(result).toEqual({
      ok: true,
      output: 'Bot "Atlas" criado. Espaço do bot: /bots/bot-9',
      botId: "bot-9",
      botName: "Atlas",
      botPath: "/bots/bot-9",
    });
    expect(d.createBotForUser).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({ name: "Atlas", description: "cuidar da loja" })
    );
    expect(d.finalizeGateExecution).toHaveBeenCalledWith("gate-1", "user-1", {
      ok: true,
      output: 'Bot "Atlas" criado. Espaço do bot: /bots/bot-9',
    });
    expect(d.persistAssistantMessage).toHaveBeenCalledWith(
      "conv-1",
      expect.stringContaining("/bots/bot-9")
    );
  });

  it("falha de limite finaliza como falha honesta e avisa na conversa", async () => {
    const d = deps({
      createBotForUser: vi.fn(async () => ({
        ok: false as const,
        status: 403 as const,
        error: "Você atingiu o limite de 50 bots.",
      })),
    });
    const result = await executeBotCreateGate(
      { userId: "user-1", gateId: "gate-1", payload },
      d
    );
    expect(result.ok).toBe(false);
    expect(d.finalizeGateExecution).toHaveBeenCalledWith("gate-1", "user-1", {
      ok: false,
      error: "Você atingiu o limite de 50 bots.",
    });
    expect(d.persistAssistantMessage).toHaveBeenCalledWith(
      "conv-1",
      expect.stringContaining("Nenhum bot novo foi criado")
    );
  });

  it("exceção do banco vira falha honesta, sem anunciar criação", async () => {
    const d = deps({
      createBotForUser: vi.fn(async () => {
        throw new Error("db down");
      }),
    });
    const result = await executeBotCreateGate(
      { userId: "user-1", gateId: "gate-1", payload },
      d
    );
    expect(result.ok).toBe(false);
    expect(d.finalizeGateExecution).toHaveBeenCalledWith(
      "gate-1",
      "user-1",
      expect.objectContaining({ ok: false })
    );
    const announced = vi.mocked(d.persistAssistantMessage).mock.calls[0]?.[1] ?? "";
    expect(announced).not.toContain("nasceu");
  });

  it("payload incompleto não cria nada", async () => {
    const d = deps();
    const result = await executeBotCreateGate(
      { userId: "user-1", gateId: "gate-1", payload: { purpose: "loja" } },
      d
    );
    expect(result.ok).toBe(false);
    expect(d.createBotForUser).not.toHaveBeenCalled();
  });
});

describe("rejeição e identificação do gate", () => {
  it("rejeitar anuncia que nada foi criado", async () => {
    const persistAssistantMessage = vi.fn(async () => undefined);
    await announceBotCreateRejection(
      { payload: { name: "Atlas", purpose: null, conversationId: "conv-1" } },
      { persistAssistantMessage }
    );
    expect(persistAssistantMessage).toHaveBeenCalledWith(
      "conv-1",
      expect.stringContaining("nada foi criado")
    );
  });

  it("isBotCreateGate só reconhece system/bots.create", () => {
    expect(isBotCreateGate({ provider: "system", capability: "bots.create" })).toBe(true);
    expect(isBotCreateGate({ provider: "chat_build", capability: "build_plan" })).toBe(false);
    expect(isBotCreateGate({ provider: "system", capability: "bots.list" })).toBe(false);
  });
});
