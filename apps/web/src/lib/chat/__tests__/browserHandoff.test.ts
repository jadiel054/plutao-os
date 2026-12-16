/**
 * Handoff do navegador (bugs do aparelho, 2026-12-16):
 * 1. com qualquer conversa/contexto selecionado → prossegue sozinho;
 * 2. sem seleção (conversa nova "Navegador", sem mensagens) → pergunta
 *    (needs_instruction), nunca inventa tarefa;
 * 3. pedido explícito do balão → executa o pedido.
 */
import { describe, expect, it } from "vitest";
import { decideBrowserHandoff, isDefaultConversationTitle } from "../browserHandoff";
import type { ComputerCheckpoint } from "../computerFlowView";

const genericCheckpoint: ComputerCheckpoint = {
  objective: "intervenção humana no navegador remoto",
  currentStep: "intervenção resolvida pelo usuário",
  completedActions: [],
  nextAction: "",
  pageUrl: null,
  browserSession: { sessionId: null, status: null },
  humanIntervention: { note: null, resolvedAt: 1 },
  updatedAt: 1,
};

describe("decideBrowserHandoff", () => {
  it("conversa selecionada com título (auditoria Plutão) → prossegue com esse contexto", () => {
    const decision = decideBrowserHandoff({
      conversationTitle: "auditoria Plutão",
      messages: [],
    });
    expect(decision.kind).toBe("conversation");
    expect(decision.directive).toContain("auditoria Plutão");
    expect(decision.directive).toContain("prossiga sozinho");
  });

  it("conversa com mensagens do usuário → contexto mesmo com título padrão", () => {
    const decision = decideBrowserHandoff({
      conversationTitle: "Nova conversa",
      messages: [{ role: "user", content: "compare preços de notebooks" }],
    });
    expect(decision.kind).toBe("conversation");
  });

  it("sem seleção: conversa nova Navegador, sem mensagens → pergunta (balão)", () => {
    const decision = decideBrowserHandoff({
      conversationTitle: "Navegador — 16/12/2026",
      messages: [],
      checkpoint: genericCheckpoint,
    });
    expect(decision.kind).toBe("needs_instruction");
    expect(decision.directive).toBeNull();
  });

  it("checkpoint genérico fabricado não conta como tarefa", () => {
    const decision = decideBrowserHandoff({ checkpoint: genericCheckpoint, messages: [] });
    expect(decision.kind).toBe("needs_instruction");
  });

  it("pedido do balão → executa o pedido, mesmo sem contexto prévio", () => {
    const decision = decideBrowserHandoff({
      instruction: "pesquise o preço deste produto",
      conversationTitle: "Navegador — 16/12/2026",
      messages: [],
    });
    expect(decision.kind).toBe("instruction");
    expect(decision.directive).toContain("pesquise o preço deste produto");
  });

  it("checkpoint real de tarefa → retoma do checkpoint", () => {
    const decision = decideBrowserHandoff({
      checkpoint: { ...genericCheckpoint, objective: "comprar licença no portal" },
      messages: [],
    });
    expect(decision.kind).toBe("checkpoint");
    expect(decision.directive).toContain("comprar licença no portal");
  });

  it("títulos padrão não são contexto", () => {
    expect(isDefaultConversationTitle("Nova conversa")).toBe(true);
    expect(isDefaultConversationTitle("Navegador — 16/12/2026")).toBe(true);
    expect(isDefaultConversationTitle("auditoria Plutão")).toBe(false);
  });
});
