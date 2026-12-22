import { afterEach, describe, expect, it, vi } from "vitest";
import {
  estimateMessagesTokens,
  fitMessagesToBudget,
  routeInputTokenBudget,
} from "../budget";
import { chatCompletion, resetModelCircuitBreaker } from "../client";
import { callModelWithContingency, resolvePrimaryModelConfig } from "../path";
import {
  buildDailyLimitNotice,
  buildPremiumLimitNotice,
  buildProviderLimitNotice,
  isModelLimitError,
  providerLimitChatMessage,
} from "@/lib/chat/modelLimitMessage";
import type { ModelConfig, ModelMessage } from "../types";

const groq120: ModelConfig = {
  provider: "openai",
  apiKey: "k-test",
  model: "openai/gpt-oss-120b",
  baseUrl: "https://api.groq.com/openai/v1",
};

function okJson(content: string) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => ({ choices: [{ message: { content } }] }),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetModelCircuitBreaker();
  delete process.env.GROQ_API_KEY;
  delete process.env.GEMINI_API_KEY;
});

describe("orçamento de payload por rota (causa provada: 20,8k > 8k TPM)", () => {
  it("payload gigante do chat principal cabe no orçamento Groq preservando system e pedido", () => {
    const messages: ModelMessage[] = [
      { role: "system", content: "IDENTIDADE ".repeat(4000) },
      ...Array.from({ length: 10 }, (_, i) => ({
        role: (i % 2 ? "assistant" : "user") as "user" | "assistant",
        content: `histórico ${i} `.repeat(300),
      })),
      { role: "user", content: "responda somente OK" },
    ];
    const budget = routeInputTokenBudget(groq120, 3072);
    const fit = fitMessagesToBudget(messages, budget);
    expect(fit.originalTokens).toBeGreaterThan(15_000);
    expect(fit.reduced).toBe(true);
    expect(fit.fittedTokens).toBeLessThanOrEqual(budget);
    expect(fit.messages[0].role).toBe("system");
    expect(fit.messages[fit.messages.length - 1].content).toBe("responda somente OK");
    // Entrada + conclusão limitada cabem nos 8.000 TPM da Groq.
    expect(budget + 2048).toBeLessThanOrEqual(8000);
  });

  it("payload pequeno passa intacto (cenário que já passava: sala do bot)", () => {
    const messages: ModelMessage[] = [
      { role: "system", content: "Você é o Bot Loja." },
      { role: "user", content: "oi" },
    ];
    const fit = fitMessagesToBudget(messages, routeInputTokenBudget(groq120));
    expect(fit.reduced).toBe(false);
    expect(fit.messages).toBe(messages);
    expect(estimateMessagesTokens(messages)).toBeLessThan(100);
  });

  it("cliente envia payload reduzido e conclusão limitada à Groq", async () => {
    let sent: { messages: Array<{ content: string }>; max_completion_tokens: number } | null =
      null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body?: string }) => {
        sent = JSON.parse(init.body ?? "{}");
        return okJson("OK");
      })
    );
    const res = await chatCompletion(
      groq120,
      [
        { role: "system", content: "SISTEMA ".repeat(6000) },
        { role: "user", content: "responda somente OK" },
      ],
      { maxCompletionTokens: 3072 }
    );
    expect(res.content).toBe("OK");
    expect(sent!.max_completion_tokens).toBe(2048);
    const sentTokens = estimateMessagesTokens(
      sent!.messages.map((m) => ({ role: "user" as const, content: m.content }))
    );
    expect(sentTokens + sent!.max_completion_tokens).toBeLessThanOrEqual(8000);
  });
});

describe("timeout e circuit-breaker", () => {
  it("provedor pendurado vira MODEL_TIMEOUT nomeado, não espera eterna", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: { signal?: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => {
              const err = new Error("aborted");
              err.name = "AbortError";
              reject(err);
            });
          })
      )
    );
    await expect(
      chatCompletion(groq120, [{ role: "user", content: "oi" }], { timeoutMs: 20 })
    ).rejects.toMatchObject({ code: "MODEL_TIMEOUT" });
  });

  it("3 falhas seguidas abrem o circuito e a 4ª falha rápido sem chamar o provedor", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 503,
      headers: { get: () => null },
      json: async () => ({ error: { message: "down" } }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    for (let i = 0; i < 3; i++) {
      await expect(
        chatCompletion(groq120, [{ role: "user", content: "oi" }])
      ).rejects.toMatchObject({ httpStatus: 503 });
    }
    await expect(
      chatCompletion(groq120, [{ role: "user", content: "oi" }])
    ).rejects.toMatchObject({ code: "MODEL_CIRCUIT_OPEN" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe("primária única e contingência em todos os caminhos", () => {
  it("seletor vence bot e preferência; fora do plano cai para o próximo", () => {
    process.env.GROQ_API_KEY = "k-test";
    const resolved = resolvePrimaryModelConfig({
      candidates: [
        { modelId: "groq/gpt-oss-20b", source: "selector", allowed: false },
        { modelId: "groq/gpt-oss-120b", source: "bot", allowed: true },
        { modelId: "groq/gpt-oss-20b", source: "preference", allowed: true },
      ],
    });
    expect(resolved.source).toBe("bot");
    expect(resolved.config?.model).toBe("openai/gpt-oss-120b");
    expect(resolved.warnings.join(" ")).toContain("fora do plano");
  });

  it("primária morta (429 limite) cai para a contingência com payload reduzido", async () => {
    process.env.GROQ_API_KEY = "k-test";
    const bodies: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body?: string }) => {
        bodies.push(init.body ?? "");
        const parsed = JSON.parse(init.body ?? "{}") as { model: string };
        if (parsed.model === "openai/gpt-oss-120b") {
          return {
            ok: false,
            status: 429,
            headers: { get: () => "30" },
            json: async () => ({
              error: { message: "Request too large on tokens per minute (TPM): Limit 8000" },
            }),
          };
        }
        return okJson("resposta da contingência");
      })
    );
    const outcome = await callModelWithContingency({
      primary: groq120,
      messages: [
        { role: "system", content: "SISTEMA ".repeat(6000) },
        { role: "user", content: "oi" },
      ],
      pathLabel: "teste",
      requireContent: true,
    });
    expect(outcome.usedFallback).toBe(true);
    expect(outcome.result.content).toBe("resposta da contingência");
    expect(bodies.length).toBeGreaterThanOrEqual(2);
  });

  it("conteúdo vazio troca de candidato em vez de virar sucesso", async () => {
    process.env.GROQ_API_KEY = "k-test";
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls += 1;
        return okJson(calls === 1 ? "   " : "agora sim");
      })
    );
    const outcome = await callModelWithContingency({
      primary: groq120,
      messages: [{ role: "user", content: "oi" }],
      pathLabel: "teste",
      requireContent: true,
    });
    expect(outcome.result.content).toBe("agora sim");
    expect(outcome.usedFallback).toBe(true);
  });
});

describe("mensagem de limite profissional pt-BR", () => {
  const forbidden = /rate limit|tpm|quota|sonda|transmiss|cota|cloud|franquia/i;

  it("limite diário explica, diz quando volta e oferece os planos", () => {
    const notice = buildDailyLimitNotice({ planLabel: "Órbita Livre", maxPerDay: 30 });
    expect(notice.title).toContain("limite de mensagens de hoje");
    expect(notice.message).toContain("30 mensagens por dia");
    expect(notice.message).toContain("voltam amanhã");
    expect(notice.action).toEqual({
      label: "Conhecer os planos do Plutão",
      href: "/planos",
    });
    expect(notice.message).not.toMatch(forbidden);
  });

  it("limite premium oferece modelo padrão e planos, sem termo interno", () => {
    const notice = buildPremiumLimitNotice({ planLabel: "Órbita Livre", maxPerDay: 5 });
    expect(notice.message).toContain("modelos mais avançados");
    expect(notice.message).toContain("modelo padrão no seletor");
    expect(notice.action.href).toBe("/planos");
    expect(notice.message).not.toMatch(forbidden);
  });

  it("limite temporário do provedor não expõe erro cru e informa a espera", () => {
    const err = Object.assign(
      new Error("Request too large on tokens per minute (TPM): Limit 8000, Requested 20842"),
      { httpStatus: 429, retryAfter: "45" }
    );
    expect(isModelLimitError(err)).toBe(true);
    const notice = buildProviderLimitNotice(err);
    expect(notice.message).toContain("limite de uso deste momento");
    expect(notice.message).toContain("45 segundos");
    expect(notice.message).not.toMatch(forbidden);
    expect(notice.message).not.toContain("20842");
    expect(providerLimitChatMessage(err)).toContain("(/planos)");
  });

  it("erro que não é limite não vira mensagem de limite (cenário passando)", () => {
    expect(isModelLimitError(new Error("provider HTTP 503"))).toBe(false);
    expect(isModelLimitError(Object.assign(new Error("down"), { httpStatus: 503 }))).toBe(false);
  });
});
