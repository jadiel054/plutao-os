import { describe, expect, it, vi } from "vitest";
import {
  attemptWithModelFallback,
  resolveEmptyAnswer,
  stripReasoningTags,
} from "../emptyAnswer";
import { isStopAbort } from "../stopAbort";
import { mcpServerToConnectorView } from "../connectorRuntime";
import { inventoryActivityStep } from "../evidenceGuard";

describe("stripReasoningTags", () => {
  it("só raciocínio vira vazio (dispara retry, não vira resposta)", () => {
    expect(stripReasoningTags("<raciocinio>pensando…</raciocinio>")).toBe("");
    expect(stripReasoningTags("<raciocinio>x</raciocinio><resposta>Oi</resposta>")).toBe("Oi");
  });
});

describe("isStopAbort", () => {
  it("network error após stop é cancelamento, não erro cru", () => {
    expect(isStopAbort(new TypeError("network error"), true)).toBe(true);
    expect(isStopAbort(new TypeError("network error"), false)).toBe(false);
    const abort = new Error("aborted");
    abort.name = "AbortError";
    expect(isStopAbort(abort, false)).toBe(true);
  });
});

describe("mcpServerToConnectorView", () => {
  it("Kiwify MCP conectado aparece na timeline de conectadas", () => {
    const view = mcpServerToConnectorView({
      id: "srv-1",
      name: "Kiwify",
      url: "https://mcp.kiwify.example/mcp",
      transport: "streamable_http",
      state: "connected",
      hasSecret: false,
      oauthStatus: "authorized",
      oauthScope: null,
      oauthTokenExpiresAt: null,
      tools: [{ name: "products_list", description: "lista produtos", readOnly: true }],
      lastError: null,
      lastTestedAt: "2026-12-19T00:00:00.000Z",
      createdAt: "2026-12-19T00:00:00.000Z",
      updatedAt: "2026-12-19T00:00:00.000Z",
    } as never);
    expect(view.status).toBe("connected");
    expect(view.displayName).toBe("Kiwify");
    expect(inventoryActivityStep([view])).toContain("Kiwify");
  });
});

describe("resolveEmptyAnswer — retry mesmo modelo + fallback uma vez (Fatia E)", () => {
  it("não-vazio nem chama retry/fallback", async () => {
    const retry = vi.fn(async () => "retry");
    const fallback = vi.fn(async () => "fallback");
    await expect(
      resolveEmptyAnswer({ initial: "resposta", retrySameModel: retry, fallbackModel: fallback })
    ).resolves.toEqual({ answer: "resposta", fallbackAttempted: false, usedFallback: false });
    expect(retry).not.toHaveBeenCalled();
    expect(fallback).not.toHaveBeenCalled();
  });

  it("vazio -> retry no mesmo modelo resolve sem fallback", async () => {
    const fallback = vi.fn(async () => "fallback");
    await expect(
      resolveEmptyAnswer({
        initial: "",
        retrySameModel: async () => "do retry",
        fallbackModel: fallback,
      })
    ).resolves.toEqual({ answer: "do retry", fallbackAttempted: false, usedFallback: false });
    expect(fallback).not.toHaveBeenCalled();
  });

  it("retry vazio -> um fallback de modelo", async () => {
    await expect(
      resolveEmptyAnswer({
        initial: "",
        retrySameModel: async () => "",
        fallbackModel: async () => "do fallback",
      })
    ).resolves.toEqual({ answer: "do fallback", fallbackAttempted: true, usedFallback: true });
  });

  it("retry e fallback vazios/quebrados -> vazio para a falha nomeada", async () => {
    const stages: string[] = [];
    await expect(
      resolveEmptyAnswer({
        initial: "",
        retrySameModel: async () => {
          throw new Error("retry quebrou");
        },
        fallbackModel: async () => "",
        onStageError: (stage) => stages.push(stage),
      })
    ).resolves.toEqual({ answer: "", fallbackAttempted: true, usedFallback: false });
    expect(stages).toEqual(["retry"]);
  });

  it("sem fallback disponível, retry vazio esgota", async () => {
    await expect(
      resolveEmptyAnswer({ initial: "", retrySameModel: async () => "", fallbackModel: null })
    ).resolves.toEqual({ answer: "", fallbackAttempted: false, usedFallback: false });
  });
});

describe("attemptWithModelFallback — contingência real + falha única", () => {
  it("primária falha de rota -> contingência responde", async () => {
    const attempt = await attemptWithModelFallback({
      primary: async () => {
        throw Object.assign(new Error("model not found"), { httpStatus: 404 });
      },
      fallback: async () => "resposta da contingência",
      shouldFallback: () => true,
    });
    expect(attempt).toEqual({
      ok: true,
      value: "resposta da contingência",
      usedFallback: true,
    });
  });

  it("primária e contingência falham -> falha devolvida, sem propagar", async () => {
    const attempt = await attemptWithModelFallback({
      primary: async () => {
        throw new Error("primária caiu");
      },
      fallback: async () => {
        throw new Error("contingência caiu");
      },
      shouldFallback: () => true,
    });
    expect(attempt.ok).toBe(false);
    if (!attempt.ok) expect(attempt.fallbackAttempted).toBe(true);
  });

  it("sem contingência ou falha não-de-rota não tenta fallback", async () => {
    const fallback = vi.fn(async () => "x");
    const attempt = await attemptWithModelFallback({
      primary: async () => {
        throw new Error("recusa de conteúdo");
      },
      fallback,
      shouldFallback: () => false,
    });
    expect(attempt.ok).toBe(false);
    expect(fallback).not.toHaveBeenCalled();
  });

  it("abort do usuário relança e nunca dispara contingência", async () => {
    const fallback = vi.fn(async () => "x");
    await expect(
      attemptWithModelFallback({
        primary: async () => {
          throw new Error("aborted");
        },
        fallback,
        shouldFallback: () => true,
        isAbort: () => true,
      })
    ).rejects.toThrow("aborted");
    expect(fallback).not.toHaveBeenCalled();
  });

  it("raciocínio truncado sem fechamento é vazio, não resposta", () => {
    expect(stripReasoningTags("<raciocinio>pensando sem fechar")).toBe("");
  });
});
