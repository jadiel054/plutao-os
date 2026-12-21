import { describe, expect, it, vi } from "vitest";
import {
  attemptWithModelFallback,
  resolveEmptyAnswer,
  stripReasoningTags,
} from "../emptyAnswer";
import { isStopAbort } from "../stopAbort";
import { shouldAttemptModelFallback } from "../../runtime/model/resolveConfig";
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

describe("resolveEmptyAnswer — retry mesmo modelo + cadeia de contingência (Fatia E)", () => {
  it("não-vazio nem chama retry/fallback", async () => {
    const retry = vi.fn(async () => "retry");
    const fallback = vi.fn(async () => "fallback");
    await expect(
      resolveEmptyAnswer({ initial: "resposta", retrySameModel: retry, fallbackModel: fallback })
    ).resolves.toEqual({ answer: "resposta", fallbackAttempted: false, usedFallback: false, fallbackIndex: null });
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
    ).resolves.toEqual({ answer: "do retry", fallbackAttempted: false, usedFallback: false, fallbackIndex: null });
    expect(fallback).not.toHaveBeenCalled();
  });

  it("retry vazio -> contingência responde", async () => {
    await expect(
      resolveEmptyAnswer({
        initial: "",
        retrySameModel: async () => "",
        fallbackModel: async () => "do fallback",
      })
    ).resolves.toEqual({ answer: "do fallback", fallbackAttempted: true, usedFallback: true, fallbackIndex: 0 });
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
    ).resolves.toEqual({ answer: "", fallbackAttempted: true, usedFallback: false, fallbackIndex: null });
    expect(stages).toEqual(["retry"]);
  });

  it("sem fallback disponível, retry vazio esgota", async () => {
    await expect(
      resolveEmptyAnswer({ initial: "", retrySameModel: async () => "", fallbackModel: null })
    ).resolves.toEqual({ answer: "", fallbackAttempted: false, usedFallback: false, fallbackIndex: null });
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
      fallbackIndex: 0,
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

describe("attemptWithModelFallback — cadeia pula morto e chega à Groq", () => {
  const cfg = (baseUrl: string, apiKey: string) => ({ baseUrl, apiKey });
  const err = (status: number) =>
    Object.assign(new Error(`http ${status}`), { httpStatus: status });

  it("primária 402 -> global morto -> Gemini morto -> Groq responde", async () => {
    const calls: string[] = [];
    const attempt = await attemptWithModelFallback({
      primary: async () => {
        calls.push("primaria");
        throw err(402);
      },
      primaryConfig: cfg("https://api.x.ai/v1", "k-primaria"),
      fallbacks: [
        {
          config: cfg("https://api.groq.com/openai/v1", "k-groq"),
          run: async () => {
            calls.push("groq");
            return "resposta da Groq";
          },
        },
      ],
      shouldFallback: shouldAttemptModelFallback,
    });
    // 402 dispara a cadeia (antes caía fora da política).
    expect(attempt).toEqual({
      ok: true,
      value: "resposta da Groq",
      usedFallback: true,
      fallbackIndex: 0,
    });
    expect(calls).toEqual(["primaria", "groq"]);
  });

  it("candidatos mortos avançam na cadeia até quem responde", async () => {
    const calls: string[] = [];
    const dead = (name: string, status: number) => async () => {
      calls.push(name);
      throw err(status);
    };
    const attempt = await attemptWithModelFallback({
      primary: dead("primaria", 503),
      primaryConfig: cfg("https://primaria.example/v1", "k1"),
      fallbacks: [
        { config: cfg("https://global.example/v1", "k2"), run: dead("global", 401) },
        {
          config: cfg("https://generativelanguage.googleapis.com/v1beta/openai", "k3"),
          run: dead("gemini", 403),
        },
        {
          config: cfg("https://api.groq.com/openai/v1", "k4"),
          run: async () => {
            calls.push("groq");
            return "resposta da Groq";
          },
        },
      ],
      shouldFallback: shouldAttemptModelFallback,
    });
    expect(calls).toEqual(["primaria", "global", "gemini", "groq"]);
    expect(attempt).toEqual({
      ok: true,
      value: "resposta da Groq",
      usedFallback: true,
      fallbackIndex: 2,
    });
  });

  it("401/402/403 pula irmão de mesma base+chave sem gastar vaga", async () => {
    const sibling = vi.fn(async () => "irmão condenado");
    const attempt = await attemptWithModelFallback({
      primary: async () => {
        throw err(402);
      },
      primaryConfig: cfg("https://api.x.ai/v1", "mesma-chave"),
      fallbacks: [
        // Irmão da primária: mesma base+chave, saldo condenado pelo 402.
        { config: cfg("https://api.x.ai/v1", "mesma-chave"), run: sibling },
        {
          config: cfg("https://api.groq.com/openai/v1", "k-groq"),
          run: async () => "resposta da Groq",
        },
      ],
      shouldFallback: shouldAttemptModelFallback,
    });
    expect(sibling).not.toHaveBeenCalled();
    expect(attempt).toEqual({
      ok: true,
      value: "resposta da Groq",
      usedFallback: true,
      fallbackIndex: 1,
    });
  });

  it("candidato 401 condena o próximo de mesma base+chave", async () => {
    const sibling = vi.fn(async () => "irmão condenado");
    const attempt = await attemptWithModelFallback({
      primary: async () => {
        throw err(503);
      },
      primaryConfig: cfg("https://primaria.example/v1", "k1"),
      fallbacks: [
        {
          config: cfg("https://morta.example/v1", "k-morta"),
          run: async () => {
            throw err(401);
          },
        },
        { config: cfg("https://morta.example/v1", "k-morta"), run: sibling },
        {
          config: cfg("https://api.groq.com/openai/v1", "k-groq"),
          run: async () => "resposta da Groq",
        },
      ],
      shouldFallback: shouldAttemptModelFallback,
    });
    expect(sibling).not.toHaveBeenCalled();
    expect(attempt.ok && attempt.fallbackIndex).toBe(2);
  });

  it("teto de 3 candidatos tentados; todos falham -> sem usedFallback", async () => {
    const runs = Array.from({ length: 5 }, () =>
      vi.fn(async () => {
        throw err(503);
      })
    );
    const attempt = await attemptWithModelFallback({
      primary: async () => {
        throw err(503);
      },
      fallbacks: runs.map((run, i) => ({
        config: cfg(`https://rota-${i}.example/v1`, `k${i}`),
        run,
      })),
      shouldFallback: shouldAttemptModelFallback,
    });
    expect(runs.map((r) => r.mock.calls.length)).toEqual([1, 1, 1, 0, 0]);
    expect(attempt.ok).toBe(false);
    if (!attempt.ok) {
      expect(attempt.fallbackAttempted).toBe(true);
      expect(attempt.fallbackAttempts).toBe(3);
    }
  });

  it("vazio na cadeia avança: candidato vazio/morto não encerra o turno", async () => {
    const resolved = await resolveEmptyAnswer({
      initial: "",
      retrySameModel: async () => "",
      fallbackModels: [
        async () => "",
        async () => {
          throw err(401);
        },
        async () => "resposta da Groq",
      ],
    });
    expect(resolved).toEqual({
      answer: "resposta da Groq",
      fallbackAttempted: true,
      usedFallback: true,
      fallbackIndex: 2,
    });
  });

  it("cadeia de vazio toda falha -> usedFallback false", async () => {
    const resolved = await resolveEmptyAnswer({
      initial: "",
      retrySameModel: async () => "",
      fallbackModels: [async () => "", async () => ""],
    });
    expect(resolved).toEqual({
      answer: "",
      fallbackAttempted: true,
      usedFallback: false,
      fallbackIndex: null,
    });
  });
});
