import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Restos pós-Fatia E (streaming): primária que falha de rota não pode
 * repetir toast genérico a cada envio — contingência real responde;
 * esgotou, UMA falha nomeada em `done`, sem evento error e sem vazio.
 * Pós-stop: turno novo não herda o contexto da Wikipedia parada.
 */
vi.mock("@/lib/auth/session", () => ({
  getAuthOrGuestUser: vi.fn().mockResolvedValue({
    id: "user-123",
    email: "test@plutao.app",
    isGuest: false,
  }),
}));

vi.mock("@/lib/db", () => {
  const mockDb = {
    select: vi.fn().mockReturnThis(),
    from: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(),
    limit: vi.fn().mockImplementation(() => Promise.resolve([])),
    insert: vi.fn().mockReturnThis(),
    values: vi.fn().mockReturnThis(),
    returning: vi.fn().mockImplementation(() => Promise.resolve([{ id: "conv-123" }])),
    update: vi.fn().mockReturnThis(),
    set: vi.fn().mockReturnThis(),
  };
  return { getDb: () => mockDb };
});

vi.mock("@/lib/chat/connectorRuntime", () => ({
  loadConnectorRuntime: vi.fn().mockResolvedValue({
    connectors: [],
    systemBlock: "CONECTORES: nenhum",
    githubConnected: false,
    githubLogin: null,
    vercelConnected: false,
    vercelLogin: null,
    vercelToken: null,
    supabaseConnected: false,
    telegramConnected: false,
    cloudflareConnected: false,
    renderConnected: false,
  }),
  runConnectedConnectorTools: vi.fn().mockResolvedValue({
    contextBlocks: [],
    github: { executed: false },
    vercel: { executed: false },
    suggestedFollowUps: [],
  }),
}));

const streamCalls: Array<{ model: string; messages: Array<{ role: string; content: unknown }> }> =
  [];
let primaryFails = true;
let fallbackFails = false;
let primaryStatus = 404;

vi.mock("@/lib/runtime/model/client", () => ({
  chatCompletion: vi.fn(async () => ({
    provider: "xai",
    model: "grok-4.3",
    content: "resposta do retry",
    toolProposal: null,
    latencyMs: 1,
  })),
  streamChatCompletion: vi.fn(async function* (
    config: { model: string },
    messages: Array<{ role: string; content: unknown }>
  ) {
    streamCalls.push({ model: config.model, messages });
    if (config.model === "grok-4.6" && primaryFails) {
      throw Object.assign(new Error("primary route failure"), {
        httpStatus: primaryStatus,
      });
    }
    if (config.model === "grok-4.3" && fallbackFails) {
      throw Object.assign(new Error("provider down"), { httpStatus: 503 });
    }
    yield "Resposta da contingência.";
  }),
}));

vi.mock("@/lib/runtime/model/config", () => ({
  getModelConfig: () => ({
    provider: "xai",
    apiKey: "k-global",
    model: "grok-4.6",
    baseUrl: "https://api.x.ai/v1",
  }),
}));

import { POST } from "../route";
import { NextRequest } from "next/server";

function streamReq(body: Record<string, unknown>) {
  return new NextRequest("http://localhost:3000/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({ stream: true, ...body }),
  });
}

describe("POST /api/chat streaming — fallback real e falha nomeada única", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    streamCalls.length = 0;
    primaryFails = true;
    fallbackFails = false;
    primaryStatus = 404;
    for (const key of [
      "GROQ_API_KEY",
      "GEMINI_API_KEY",
      "XAI_API_KEY",
      "OPENAI_API_KEY",
      "OPENROUTER_API_KEY",
    ]) {
      vi.stubEnv(key, "");
    }
  });

  it("primária 404 -> contingência grok-4.3 responde, modelFallback true, sem evento error", async () => {
    const res = await POST(streamReq({ message: "oi, tudo bem?" }));
    const text = await res.text();
    expect(streamCalls.map((c) => c.model)).toEqual(["grok-4.6", "grok-4.3"]);
    expect(text).toContain("event: done");
    expect(text).toContain("Resposta da contingência.");
    expect(text).toContain('"modelFallback":true');
    expect(text).not.toContain("event: error");
    expect(text).not.toContain("Erro no streaming de resposta");
  });

  it("primária e contingência falham -> done com falha nomeada e modelFallback false", async () => {
    fallbackFails = true;
    const res = await POST(streamReq({ message: "oi, tudo bem?" }));
    const text = await res.text();
    expect(streamCalls.map((c) => c.model)).toEqual(["grok-4.6", "grok-4.3"]);
    expect(text).toContain("event: done");
    expect(text).toContain("O modelo não respondeu neste turno");
    // Tentativa de contingência que falhou não promete contingência:
    // a flag do done (toast do cliente) só nasce com o sucesso.
    expect(text).toContain('"modelFallback":false');
    expect(text).not.toContain('"modelFallback":true');
    expect(text).not.toContain("event: error");
    expect(text).not.toContain('"full":""');
  });


  it("primária 402 sem saldo -> pula irmão mesma chave e a Groq responde", async () => {
    primaryStatus = 402;
    vi.stubEnv("GROQ_API_KEY", "gk-teste");
    const res = await POST(streamReq({ message: "oi, tudo bem?" }));
    const text = await res.text();
    // Irmão grok-4.3 (mesma base+chave condenada pelo 402) nem é
    // tentado; a cadeia chega direto à Groq.
    expect(streamCalls.map((c) => c.model)).toEqual([
      "grok-4.6",
      "openai/gpt-oss-120b",
    ]);
    expect(text).toContain("Resposta da contingência.");
    expect(text).toContain('"modelFallback":true');
    expect(text).not.toContain("event: error");
  });

  it("pós-stop: pedido novo não leva o contexto da Wikipedia ao modelo", async () => {
    primaryFails = false;
    const res = await POST(
      streamReq({
        messages: [
          { role: "user", content: "abra a Wikipedia e me diga o título da página" },
          {
            role: "assistant",
            content:
              "Parei porque você pediu para parar. Nada mais foi executado depois do seu pedido.",
          },
          { role: "user", content: "qual a capital da França?" },
        ],
      })
    );
    await res.text();
    expect(streamCalls.length).toBeGreaterThan(0);
    const payload = JSON.stringify(streamCalls[0].messages.filter((m) => m.role !== "system"));
    expect(payload).toContain("capital da França");
    expect(payload).not.toContain("Wikipedia");
    const system = JSON.stringify(streamCalls[0].messages.find((m) => m.role === "system"));
    expect(system).toContain("FRONTEIRA DE TURNO");
  });
});
