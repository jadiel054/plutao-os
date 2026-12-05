import { describe, expect, it } from "vitest";
import { askRepoKnowledge, questionKeywords } from "../repoAsk";
import { createMemoryRepoAnalysisStore } from "../analysisStore";
import { createMemoryRepoKnowledgeStore } from "../repoStore";

const REPO = "jadiel054/plutao-os";
const HEAD = "head-1";

async function seedAnalysis() {
  const store = createMemoryRepoAnalysisStore();
  await store.upsert("u1", REPO, HEAD, {
    path: "src/app/api/missions/route.ts",
    status: "analyzed",
    analysisKind: "ast",
    summary: "rota HTTP POST /api/missions que cria missão",
    facts: {
      httpRoutes: ["POST /api/missions"],
      imports: ["@/lib/missions/createMissionRecord"],
      exports: ["POST"],
    },
    relations: ["src/lib/missions/createMissionRecord.ts"],
  });
  await store.upsert("u1", REPO, HEAD, {
    path: "src/lib/missions/createMissionRecord.ts",
    status: "analyzed",
    analysisKind: "ast",
    summary: "cria registro da missão e enfileira execução",
    facts: {
      exports: ["createMissionRecord"],
      flows: ["queue.enqueue", "db.query"],
      imports: ["@/lib/runtime/durableJobs"],
    },
    relations: ["src/lib/runtime/durableJobs.ts"],
  });
  await store.upsert("u1", REPO, HEAD, {
    path: "src/lib/runtime/durableJobs.ts",
    status: "analyzed",
    analysisKind: "ast",
    summary: "fila durável de execução de missões no runtime",
    facts: { exports: ["enqueueMissionExecutionJob"], flows: ["queue.enqueue"] },
  });
  await store.upsert("u1", REPO, HEAD, {
    path: "packages/db/src/schema.ts",
    status: "analyzed",
    analysisKind: "ast",
    summary: "tabela missions define o contrato de dados das missões",
    facts: { dbTables: ["missions"] },
  });
  await store.upsert("u1", REPO, HEAD, {
    path: "docs/pendencias.md",
    status: "pending",
  });
  return store;
}

describe("repoAsk — consulta contextual com relações, fluxo e lacuna honesta", () => {
  it("pergunta sobre missões reúne evidências RELACIONADAS e reconstrói o fluxo por camada", async () => {
    const analysis = await seedAnalysis();
    const answer = await askRepoKnowledge({
      userId: "u1",
      question: "como a criação de missão funciona até a execução?",
      analysis,
      structure: createMemoryRepoKnowledgeStore(),
    });
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    const paths = answer.evidence.map((e) => e.path);
    expect(paths).toContain("src/app/api/missions/route.ts");
    expect(paths).toContain("packages/db/src/schema.ts");
    expect(answer.answer).toContain("Fluxo reconstruído");
    const routeIdx = paths.indexOf("src/app/api/missions/route.ts");
    const dbIdx = paths.indexOf("packages/db/src/schema.ts");
    expect(routeIdx).toBeGreaterThanOrEqual(0);
    expect(dbIdx).toBeGreaterThan(routeIdx);
  });

  it("cobertura INCOMPLETA ⇒ gap=true com ação sugerida (nunca certeza parcial)", async () => {
    const analysis = await seedAnalysis();
    const answer = await askRepoKnowledge({
      userId: "u1",
      question: "como a criação de missão funciona?",
      analysis,
      structure: createMemoryRepoKnowledgeStore(),
    });
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.gap).toBe(true);
    expect(answer.suggestedAction).toContain("self.repo.refresh");
    expect(answer.answer).toContain("ATENÇÃO");
  });

  it("pergunta sem NENHUMA evidência reconhece a lacuna e sugere investigação", async () => {
    const analysis = await seedAnalysis();
    const answer = await askRepoKnowledge({
      userId: "u1",
      question: "como funciona o faturamento stripe?",
      analysis,
      structure: createMemoryRepoKnowledgeStore(),
    });
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.gap).toBe(true);
    expect(answer.evidence).toHaveLength(0);
    expect(answer.suggestedAction).toContain("self.research.run");
  });

  it("expansão por RELAÇÕES inclui arquivo relacionado mesmo sem match de keywords", async () => {
    const analysis = await seedAnalysis();
    const answer = await askRepoKnowledge({
      userId: "u1",
      question: "rota de missões",
      analysis,
      structure: createMemoryRepoKnowledgeStore(),
      limit: 3,
    });
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    const paths = answer.evidence.map((e) => e.path);
    expect(paths).toContain("src/app/api/missions/route.ts");
    const relation = answer.evidence.find((e) => e.why.includes("relação de import"));
    expect(relation).toBeDefined();
  });

  it("questionKeywords remove stopwords e mantém termos técnicos", () => {
    expect(questionKeywords("Como funciona a delegação de missões para bots?")).toEqual(
      expect.arrayContaining(["delegacao", "missoes", "bots"])
    );
    expect(questionKeywords("a o e de para")).toEqual([]);
  });
});
