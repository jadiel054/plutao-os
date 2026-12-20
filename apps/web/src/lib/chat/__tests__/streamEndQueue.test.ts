import { describe, expect, it } from "vitest";
import { decideStreamEnd } from "../streamEnd";
import {
  parsePersistedComposerQueue,
  serializeComposerQueue,
} from "../composerQueue";
import { credentialCardStateFromGate } from "../credentialCardView";

describe("decideStreamEnd — EOF sem done (bateria C)", () => {
  it("resposta entregue não vira erro falso", () => {
    expect(
      decideStreamEnd({
        receivedDone: false,
        receivedError: false,
        contentLength: 120,
        toolSucceeded: true,
        sawStep: true,
      }).kind
    ).toBe("delivered_without_confirmation");
    expect(
      decideStreamEnd({
        receivedDone: false,
        receivedError: false,
        contentLength: 0,
        toolSucceeded: true,
        sawStep: true,
      }).kind
    ).toBe("delivered_without_confirmation");
  });

  it("nada entregue = interrupção nomeada com recuperação", () => {
    const decision = decideStreamEnd({
      receivedDone: false,
      receivedError: false,
      contentLength: 0,
      toolSucceeded: false,
      sawStep: true,
    });
    expect(decision.kind).toBe("interrupted");
    if (decision.kind === "interrupted") {
      expect(decision.message).toContain("peça para continuar");
      expect(decision.message).not.toMatch(/checkpoint|streaming/i);
    }
  });

  it("done com conteúdo e erro nomeado não duplicam aviso", () => {
    expect(
      decideStreamEnd({
        receivedDone: true,
        receivedError: false,
        contentLength: 42,
        toolSucceeded: false,
        sawStep: false,
      }).kind
    ).toBe("completed");
    expect(
      decideStreamEnd({
        receivedDone: false,
        receivedError: true,
        contentLength: 0,
        toolSucceeded: false,
        sawStep: false,
      }).kind
    ).toBe("completed");
  });
});

describe("decideStreamEnd — done vazio (Fatia E)", () => {
  it("done com texto vazio não é sucesso silencioso, mesmo com ferramenta ok", () => {
    for (const toolSucceeded of [false, true]) {
      const decision = decideStreamEnd({
        receivedDone: true,
        receivedError: false,
        contentLength: 0,
        toolSucceeded,
        sawStep: true,
      });
      expect(decision.kind).toBe("empty_done");
      if (decision.kind === "empty_done") {
        expect(decision.message).toContain("sem devolver resposta");
        expect(decision.message).toContain("peça para continuar");
      }
    }
  });
});

describe("fila persistida na aba — não se perde", () => {
  it("serializa e restaura texto + conversa de origem", () => {
    const raw = serializeComposerQueue([
      { id: "1", text: "FILA-FATIA-C-PRINCIPAL", context: { conversationId: "conv-1" } },
      { id: "2", text: "  " },
    ]);
    expect(parsePersistedComposerQueue(raw)).toEqual([
      { id: "1", text: "FILA-FATIA-C-PRINCIPAL", conversationId: "conv-1" },
    ]);
    expect(parsePersistedComposerQueue("lixo")).toEqual([]);
    expect(parsePersistedComposerQueue(null)).toEqual([]);
  });
});

describe("retomada sem fantasma (bateria C)", () => {
  const now = Date.parse("2026-12-20T08:00:00Z");
  const base = {
    gate: null,
    run: {
      id: "run-1",
      status: "running",
      objective: "ver produtos na Kiwify",
      botId: "bot-1",
      conversationId: "conv-1",
    },
  };

  it("gate resolvido há pouco + run executando = retomando", () => {
    const state = credentialCardStateFromGate(
      { ...base, lastGateClosed: { outcome: "resolved", at: "2026-12-20T07:59:00Z" } },
      now
    );
    expect(state.resuming).toBe(true);
  });

  it("cancelado/expirado nunca é retomada (reload pós-cancelamento)", () => {
    for (const outcome of ["cancelled", "expired"]) {
      const state = credentialCardStateFromGate(
        { ...base, lastGateClosed: { outcome, at: "2026-12-20T07:59:00Z" } },
        now
      );
      expect(state.resuming).toBe(false);
    }
  });

  it("run ativo sem gate nenhum não é retomada; resolvido velho também não", () => {
    expect(credentialCardStateFromGate({ ...base }, now).resuming).toBe(false);
    expect(
      credentialCardStateFromGate(
        { ...base, lastGateClosed: { outcome: "resolved", at: "2026-12-20T07:00:00Z" } },
        now
      ).resuming
    ).toBe(false);
  });

  it("supersede visível no estado do card", () => {
    const state = credentialCardStateFromGate(
      {
        ...base,
        gate: {
          id: "gate-1",
          kind: "login_password",
          platform: "kiwify",
          origin: "https://dashboard.kiwify.com",
          accountLabel: null,
          expiresAt: null,
          createdAt: null,
          reason: null,
        },
        superseded: { objective: "abrir o Mercado Livre", finishedAt: null },
      },
      now
    );
    expect(state.visible).toBe(true);
    expect(state.supersededObjective).toBe("abrir o Mercado Livre");
  });
});

describe("decideStreamEnd — terminal duplicado não duplica toast", () => {
  it("error nomeado + done vazio = um aviso só (completed)", () => {
    expect(
      decideStreamEnd({
        receivedDone: true,
        receivedError: true,
        contentLength: 0,
        toolSucceeded: false,
        sawStep: true,
      }).kind
    ).toBe("completed");
  });
});
