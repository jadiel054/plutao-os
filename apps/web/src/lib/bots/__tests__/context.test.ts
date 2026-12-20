/**
 * Contexto de bots no pipeline do Chat.
 *
 * Cobre as três garantias que sustentam a frente:
 *  1. isolamento por usuário — um bot só é carregado pelo dono e com kind="bot";
 *  2. a conversa é a fonte de verdade do bot (pedido não troca o bot no meio);
 *  3. composição do system prompt — identidade, instruções, ferramentas
 *     permitidas/desabilitadas, memória, conhecimento com orçamento e abertura.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  rows: [] as unknown[],
  whereArgs: [] as unknown[],
  fail: false,
}));

vi.mock("drizzle-orm", () => ({
  eq: (col: unknown, val: unknown) => ({ op: "eq", col, val }),
  and: (...parts: unknown[]) => ({ op: "and", parts }),
}));

vi.mock("@plutao/db", () => ({
  agents: { __table: "agents", id: "id", userId: "userId", kind: "kind" },
}));

vi.mock("@/lib/db", () => ({
  getDb: () => {
    if (h.fail) throw new Error("Neon Database Connection Error");
    return {
      select: () => ({
        from: () => ({
          where: (cond: unknown) => {
            h.whereArgs.push(cond);
            return { limit: async () => h.rows };
          },
        }),
      }),
    };
  },
}));

import { BOT_LIMITS, DEFAULT_BOT_TOOLS } from "../constants";
import {
  botAllowsBuildFlow,
  botAllowsTool,
  botDisabledTools,
  buildBotConnectorBlock,
  buildBotContextBlock,
  loadOwnedBot,
  parseBotKnowledge,
  parseBotTools,
  resolveConversationBot,
  toBotSummary,
  type BotRecord,
  type ConnectorBotSnapshot,
} from "../context";

function makeBot(over: Partial<BotRecord> = {}): BotRecord {
  return {
    id: "bot-1",
    userId: "user-1",
    kind: "bot",
    name: "Atlas",
    description: "Mentor de produto.",
    avatar: "🧭",
    instructions: "Responda como um mentor direto, com passos acionáveis.",
    tools: [...DEFAULT_BOT_TOOLS],
    knowledge: [],
    model: null,
    memoryEnabled: true,
    welcomeMessage: "Vamos mapear o problema antes da solução.",
    status: "active",
    isArchived: false,
    isFavorite: false,
    ...over,
  };
}

function eqPairs(cond: unknown): Array<[unknown, unknown]> {
  const node = cond as { op?: string; col?: unknown; val?: unknown; parts?: unknown[] };
  if (node.op === "eq") return [[node.col, node.val]];
  if (node.op === "and") return (node.parts ?? []).flatMap(eqPairs);
  return [];
}

const SNAPSHOT: ConnectorBotSnapshot = {
  githubConnected: true,
  githubLogin: "octocat",
  vercelConnected: false,
  supabaseConnected: true,
  telegramConnected: false,
  cloudflareConnected: false,
  renderConnected: false,
};

beforeEach(() => {
  h.rows = [];
  h.whereArgs = [];
  h.fail = false;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("loadOwnedBot — isolamento por usuário", () => {
  it("filtra por id, dono e kind='bot' (nunca o agente principal)", async () => {
    h.rows = [makeBot()];
    const bot = await loadOwnedBot("bot-1", "user-1");
    expect(bot?.id).toBe("bot-1");

    const pairs = eqPairs(h.whereArgs[0]);
    expect(pairs).toEqual(
      expect.arrayContaining([
        ["id", "bot-1"],
        ["userId", "user-1"],
        ["kind", "bot"],
      ])
    );
  });

  it("retorna null quando a linha não pertence ao usuário", async () => {
    h.rows = [];
    await expect(loadOwnedBot("bot-1", "intruso")).resolves.toBeNull();
  });

  it("bot arquivado não conduz novas mensagens, mas aparece com includeArchived", async () => {
    h.rows = [makeBot({ isArchived: true, status: "archived" })];
    await expect(loadOwnedBot("bot-1", "user-1")).resolves.toBeNull();
    await expect(loadOwnedBot("bot-1", "user-1", { includeArchived: true })).resolves.toMatchObject({
      id: "bot-1",
    });
  });

  it("falha de banco não quebra o Chat (cai no comportamento padrão)", async () => {
    h.fail = true;
    await expect(loadOwnedBot("bot-1", "user-1")).resolves.toBeNull();
    expect(console.error).toHaveBeenCalled();
  });
});

describe("resolveConversationBot — a conversa manda", () => {
  it("sem bot pedido e sem bot na conversa → Nix", async () => {
    const load = vi.fn();
    const res = await resolveConversationBot({
      requestedBotId: null,
      conversationBotId: null,
      userId: "user-1",
      loadBot: load,
    });
    expect(res.status).toBe("none");
    expect(load).not.toHaveBeenCalled();
  });

  it("primeira mensagem com bot: usa o bot e pede persistência", async () => {
    const bot = makeBot();
    const load = vi.fn(async () => bot);
    const res = await resolveConversationBot({
      requestedBotId: "bot-1",
      conversationBotId: null,
      userId: "user-1",
      loadBot: load,
    });
    expect(res).toMatchObject({ status: "ok", botId: "bot-1", persist: true });
    expect(load).toHaveBeenCalledWith("bot-1", "user-1");
  });

  it("conversa já vinculada mantém o bot mesmo se outro for pedido", async () => {
    const bot = makeBot({ id: "bot-1" });
    const load = vi.fn(async () => bot);
    const res = await resolveConversationBot({
      requestedBotId: "bot-2",
      conversationBotId: "bot-1",
      userId: "user-1",
      loadBot: load,
    });
    expect(res).toMatchObject({ status: "ok", botId: "bot-1", persist: false });
    expect(load).toHaveBeenCalledWith("bot-1", "user-1");
  });

  it("bot de outro usuário ou inexistente → not_found (nunca cai no bot alheio)", async () => {
    const res = await resolveConversationBot({
      requestedBotId: "bot-alheio",
      conversationBotId: null,
      userId: "user-1",
      loadBot: async () => null,
    });
    expect(res.status).toBe("not_found");
  });

  it("conversa apontando para bot removido → segue como Nix, sem persistir", async () => {
    const res = await resolveConversationBot({
      requestedBotId: null,
      conversationBotId: "bot-apagado",
      userId: "user-1",
      loadBot: async () => null,
    });
    expect(res).toEqual({ status: "none", bot: null, botId: null });
  });
});

describe("buildBotContextBlock — composição do system prompt", () => {
  it("declara o bot como independente do Nix e injeta instruções", () => {
    const block = buildBotContextBlock(makeBot());
    expect(block).toContain('BOT ATIVO: "Atlas"');
    expect(block).toContain("Não se apresente como Nix");
    expect(block).toContain("PROPÓSITO DO BOT:\nMentor de produto.");
    expect(block).toContain("Responda como um mentor direto");
  });

  it("usa instruções padrão quando o usuário não definiu nenhuma", () => {
    const block = buildBotContextBlock(makeBot({ instructions: null }));
    expect(block).toContain("O usuário não definiu instruções extras para este bot.");
  });

  it("lista ferramentas habilitadas e desabilitadas pelo rótulo humano", () => {
    const block = buildBotContextBlock(makeBot({ tools: ["note", "github"] }));
    expect(block).toContain("FERRAMENTAS HABILITADAS NESTE BOT: Notas de trabalho, GitHub.");
    expect(block).toContain("FERRAMENTAS DESABILITADAS NESTE BOT:");
    expect(block).toContain("Terminal sandbox");
    expect(block).toContain("nunca simule a execução");
  });

  it("bot sem ferramentas diz 'nenhuma' e não promete execução", () => {
    const block = buildBotContextBlock(makeBot({ tools: [] }));
    expect(block).toContain("FERRAMENTAS HABILITADAS NESTE BOT: nenhuma.");
  });

  it("reflete a chave de memória de conversa", () => {
    expect(buildBotContextBlock(makeBot({ memoryEnabled: true }))).toContain(
      "MEMÓRIA DE CONVERSA: ativada"
    );
    expect(buildBotContextBlock(makeBot({ memoryEnabled: false }))).toContain(
      "MEMÓRIA DE CONVERSA: desativada"
    );
  });

  it("injetar conhecimento com título e conteúdo", () => {
    const block = buildBotContextBlock(
      makeBot({
        knowledge: [{ id: "kb-1", title: "Preços", content: "Plano base custa R$ 29." }],
      })
    );
    expect(block).toContain("BASE DE CONHECIMENTO DO BOT");
    expect(block).toContain("[Preços]\nPlano base custa R$ 29.");
  });

  it("trunca instruções gigantes e não estoura o orçamento de contexto", () => {
    const block = buildBotContextBlock(
      makeBot({
        instructions: "i".repeat(BOT_LIMITS.chatContextChars + 2000),
        knowledge: [{ id: "kb-1", title: "Extras", content: "k".repeat(600) }],
      })
    );
    expect(block).toContain("conteúdo do bot truncado");
    // Sem orçamento restante, o conhecimento não pode ser injetado pela metade.
    expect(block).not.toContain("k".repeat(600));
  });

  it("inclui a mensagem de abertura como referência de tom", () => {
    const block = buildBotContextBlock(makeBot());
    expect(block).toContain("MENSAGEM DE ABERTURA");
    expect(block).toContain("Vamos mapear o problema antes da solução.");
  });

  it("jsonb corrompido não quebra o prompt", () => {
    const block = buildBotContextBlock(
      makeBot({ tools: "note", knowledge: { title: "x", content: "y" } as unknown })
    );
    expect(block).toContain("FERRAMENTAS HABILITADAS NESTE BOT: nenhuma.");
    expect(block).not.toContain("BASE DE CONHECIMENTO");
  });
});

describe("buildBotConnectorBlock — publicidade honesta de conectores", () => {
  it("só anuncia conectores conectados e marca os desabilitados no bot", () => {
    const block = buildBotConnectorBlock("Atlas", ["note", "github"], SNAPSHOT);
    expect(block).toContain('CONECTORES DO BOT "Atlas"');
    expect(block).toContain("- GitHub (octocat): habilitado neste bot.");
    expect(block).toContain("- Supabase: conectado na conta, mas DESABILITADO neste bot");
    expect(block).not.toContain("Vercel");
    expect(block).not.toContain("Telegram");
  });

  it("MCP conectado do snapshot entra no bloco (Kiwify não é invisível)", () => {
    const block = buildBotConnectorBlock("Bot Loja", ["note"], {
      ...SNAPSHOT,
      connectors: [
        {
          id: "mcp-1",
          displayName: "Kiwify",
          provider: "mcp:kiwify",
          status: "connected",
          capabilities: Array.from({ length: 135 }, (_, i) => ({ name: `tool_${i}` })),
        },
        {
          id: "mcp-2",
          displayName: "Desligado",
          provider: "mcp:desligado",
          status: "disconnected",
          capabilities: [],
        },
        // Hardcoded já coberto pelas flags: não duplica.
        { displayName: "GitHub", provider: "github", status: "connected", capabilities: [] },
      ],
    });
    expect(block).toContain("- Kiwify (MCP, 135 ferramentas): conectado na conta.");
    expect(block).toContain("não prometa executar por ele");
    expect(block).not.toContain("Desligado");
    expect(block.match(/GitHub/g)).toHaveLength(1);
  });

  it("sem conectores ativos informa explicitamente", () => {
    const empty: ConnectorBotSnapshot = {
      githubConnected: false,
      vercelConnected: false,
      supabaseConnected: false,
      telegramConnected: false,
      cloudflareConnected: false,
      renderConnected: false,
    };
    expect(buildBotConnectorBlock("Atlas", [], empty)).toContain("Nenhum conector ativo.");
  });
});

describe("ferramentas permitidas", () => {
  it("botAllowsTool segue a allowlist e ignora ids desconhecidos no jsonb", () => {
    const bot = makeBot({ tools: ["note", "github", "hack"] });
    expect(parseBotTools(bot.tools)).toEqual(["note", "github"]);
    expect(botAllowsTool(bot, "github")).toBe(true);
    expect(botAllowsTool(bot, "hack")).toBe(false);
    expect(botDisabledTools(bot)).toContain("process");
  });

  it("fluxo de criação só existe quando o bot permite arquivos", () => {
    expect(botAllowsBuildFlow(null)).toBe(true);
    expect(botAllowsBuildFlow(makeBot({ tools: ["filesystem"] }))).toBe(true);
    expect(botAllowsBuildFlow(makeBot({ tools: ["note"] }))).toBe(false);
  });
});

describe("toBotSummary", () => {
  it("expõe só o necessário ao Chat (sem instruções nem conhecimento)", () => {
    const summary = toBotSummary(
      makeBot({ knowledge: [{ id: "kb-1", title: "T", content: "C" }] })
    );
    expect(summary).toEqual({
      id: "bot-1",
      name: "Atlas",
      avatar: "🧭",
      description: "Mentor de produto.",
      model: null,
      tools: [...DEFAULT_BOT_TOOLS],
      memoryEnabled: true,
      welcomeMessage: "Vamos mapear o problema antes da solução.",
    });
    expect(summary).not.toHaveProperty("instructions");
    expect(summary).not.toHaveProperty("knowledge");
  });
});

describe("parseBotKnowledge", () => {
  it("descarta entradas que não têm título e conteúdo textuais", () => {
    expect(
      parseBotKnowledge([
        { id: "1", title: "Ok", content: "Texto" },
        { title: "Sem conteúdo" },
        null,
        "texto",
      ])
    ).toEqual([{ id: "1", title: "Ok", content: "Texto" }]);
  });
});
