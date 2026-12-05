import { describe, expect, it } from "vitest";
import {
  contentHashOf,
  createMemoryResearchSessionStore,
  diffAgainstPrevious,
  questionHashOf,
  type ResearchSourceRecord,
} from "../researchStore";

function source(url: string, text: string): ResearchSourceRecord {
  return {
    url,
    title: url,
    fetched: true,
    bytes: text.length,
    contentHash: contentHashOf(text),
    fetchedAt: "2026-01-01T00:00:00Z",
  };
}

describe("researchStore — memória de pesquisa (0045)", () => {
  it("questionHashOf é determinístico e sensível", () => {
    expect(questionHashOf("Como funciona MCP?")).toBe(questionHashOf("  como funciona mcp? "));
    expect(questionHashOf("Como funciona MCP?")).not.toBe(questionHashOf("Como funciona LLM?"));
  });

  it("findLatestByQuestion retorna a sessão mais recente da MESMA pergunta", async () => {
    const store = createMemoryResearchSessionStore();
    const h = questionHashOf("o que é MCP");
    const first = await store.save("u1", { question: "o que é MCP", topic: "mcp", status: "succeeded" });
    const second = await store.save("u1", { question: "o que é MCP", topic: "mcp", status: "succeeded" });
    const latest = await store.findLatestByQuestion("u1", h);
    expect(latest?.id).toBe(second.id);
    expect(latest?.id).not.toBe(first.id);
    // isolamento por usuário
    expect(await store.findLatestByQuestion("u2", h)).toBeNull();
  });

  it("listByTopic devolve histórico do tópico (base da detecção de evolução tecnológica)", async () => {
    const store = createMemoryResearchSessionStore();
    await store.save("u1", { question: "q1", topic: "playwright" });
    await store.save("u1", { question: "q2", topic: "playwright" });
    await store.save("u1", { question: "q3", topic: "outro" });
    const history = await store.listByTopic("u1", "playwright");
    expect(history).toHaveLength(2);
  });

  it("diffAgainstPrevious detecta fontes novas, alteradas e ausentes", () => {
    const previous = {
      id: "s1",
      userId: "u1",
      questionHash: "h",
      question: "q",
      topic: "t",
      status: "succeeded" as const,
      sources: [source("https://a.example.com", "conteúdo A"), source("https://gone.example.com", "conteúdo G")],
      findings: [],
      alternatives: [],
      conclusions: "conclusão antiga",
      previousSessionId: null,
      changedSinceLast: null,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      completedAt: "2026-01-01T00:00:00Z",
    };

    const same = diffAgainstPrevious(previous, {
      sources: [source("https://a.example.com", "conteúdo A"), source("https://gone.example.com", "conteúdo G")],
      conclusions: "conclusão antiga",
    });
    expect(same.changed).toBe(false);

    const changed = diffAgainstPrevious(previous, {
      sources: [source("https://a.example.com", "conteúdo A ATUALIZADO"), source("https://new.example.com", "novo")],
      conclusions: "conclusão nova",
    });
    expect(changed.changed).toBe(true);
    expect(changed.changes.some((c) => c.includes("conteúdo alterado"))).toBe(true);
    expect(changed.changes.some((c) => c.includes("nova fonte"))).toBe(true);
    expect(changed.changes.some((c) => c.includes("não mais acessível"))).toBe(true);
    expect(changed.changes.some((c) => c.includes("conclusão"))).toBe(true);
  });

  it("primeira pesquisa sempre marca 'changed' (primeira leitura do tópico)", () => {
    const d = diffAgainstPrevious(null, { sources: [], conclusions: null });
    expect(d.changed).toBe(true);
    expect(d.changes[0]).toContain("primeira pesquisa");
  });
});
