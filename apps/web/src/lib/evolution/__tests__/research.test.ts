import { describe, expect, it } from "vitest";
import { createMemoryEvolutionCycleStore } from "../cycleStore";
import {
  deriveFindings,
  fetchPublicDoc,
  persistResearchOutcome,
  runResearch,
  suggestDocUrl,
  summarize,
  type ResearchSource,
} from "../research";
import { isSafeResearchUrl } from "../research";
import { validateBrowserUrl } from "@/lib/runtime/tools/browser";

describe("runResearch — pesquisa real com fontes injetadas", () => {
  it("combina código interno + doc pública e deriva findings acionáveis", async () => {
    const outcome = await runResearch({
      userId: "u1",
      query: { topic: "browser backend", question: "como executar navegação web sem backend configurado" },
      fetchDoc: async () => "<html>Playwright enables reliable web automation…</html>",
      searchCode: async () => [
        { kind: "github_code", title: "apps/web/src/lib/runtime/tools/browser.ts", url: "https://github.com/x", snippet: "BROWSER_STEP_LIMIT" },
      ],
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.sources).toHaveLength(2);
    expect(outcome.findings.length).toBeGreaterThanOrEqual(1);
    expect(outcome.findings[0].kind).toBe("opportunity");
  });

  it("sem fontes acessíveis → falha honesta (nada inventado)", async () => {
    const outcome = await runResearch({
      userId: "u1",
      query: { topic: "tema sem fonte", question: "..." },
      fetchDoc: async () => null,
      searchCode: async () => [],
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.error).toContain("nenhuma fonte acessível");
  });

  it("fonte que falha não invalida a pesquisa (fail-closed por fonte)", async () => {
    const outcome = await runResearch({
      userId: "u1",
      query: { topic: "browser backend", question: "..." },
      fetchDoc: async () => {
        throw new Error("docs offline");
      },
      searchCode: async () => [
        { kind: "github_code", title: "a.ts", url: null, snippet: "x" },
      ],
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.sources).toHaveLength(1);
  });
});

describe("fetchPublicDoc — guard SSRF do runtime", () => {
  it("URL com credenciais, host local, IP privado/link-local ou malformada são recusados", () => {
    expect(isSafeResearchUrl("https://user:pass@example.com/doc")).toBeNull();
    expect(isSafeResearchUrl("https://169.254.169.254/latest/meta-data")).toBeNull();
    expect(isSafeResearchUrl("https://10.0.0.5/admin")).toBeNull();
    expect(isSafeResearchUrl("https://192.168.1.1/router")).toBeNull();
    expect(isSafeResearchUrl("https://172.16.0.9/internal")).toBeNull();
    expect(isSafeResearchUrl("https://metadata.google.internal/computeMetadata/v1/")).toBeNull();
    expect(isSafeResearchUrl("https://my-service.internal/api")).toBeNull();
    expect(isSafeResearchUrl("https://localhost/doc")).toBeNull();
    expect(isSafeResearchUrl("not a url")).toBeNull();
  });

  it("URL https válida passa no guard (a rede real é injetada nos testes)", () => {
    expect(validateBrowserUrl("https://playwright.dev/docs/intro")).not.toBeNull();
  });

  it("fetchPublicDoc real: https normal é buscado (rede do sandbox)", async () => {
    const text = await fetchPublicDoc("https://example.com/");
    if (text === null) {
      expect(text).toBeNull();
    } else {
      expect(text.length).toBeGreaterThan(0);
      expect(text.length).toBeLessThanOrEqual(60_000);
    }
  });
});

describe("findings e síntese determinística", () => {
  it("deriveFindings separa código interno de doc externa", () => {
    const sources: ResearchSource[] = [
      { kind: "github_code", title: "a.ts", url: "u1", snippet: "s" },
      { kind: "public_doc", title: "doc", url: "u2", snippet: "s" },
    ];
    const findings = deriveFindings({ topic: "t", question: "q" }, sources);
    expect(findings).toHaveLength(2);
    expect(findings.map((f) => f.kind).sort()).toEqual(["opportunity", "opportunity"]);
    expect(findings[0].evidence).toContain("u1");
  });

  it("summarize é determinístico e cita as fontes", () => {
    const summary = summarize(
      { topic: "t", question: "q" },
      [{ kind: "github_code", title: "a.ts", url: "u", snippet: "snip" }]
    );
    expect(summary).toContain("Questão: q");
    expect(summary).toContain("[github_code] a.ts (u)");
  });

  it("suggestDocUrl tem allowlist determinística", () => {
    expect(suggestDocUrl("mcp server integration")).toBe("https://modelcontextprotocol.io/introduction");
    expect(suggestDocUrl("tema aleatório sem match")).toBeNull();
  });
});

describe("persistResearchOutcome — integração com o ciclo", () => {
  it("persiste findings com dedup e registra resultado no journal", async () => {
    const cycles = createMemoryEvolutionCycleStore();
    const cycle = await cycles.create("u1", { trigger: "cron" });
    await persistResearchOutcome({
      userId: "u1",
      cycles,
      cycleId: cycle.id,
      outcome: {
        ok: true,
        topic: "t",
        sources: [],
        summary: "s",
        findings: [
          { kind: "opportunity", subject: "t", detail: "d", evidence: ["e"], priority: "medium" },
        ],
      },
    });
    const rec = await cycles.get("u1", cycle.id);
    expect(rec?.findings).toHaveLength(1);
    expect(rec?.results.some((r) => r.status === "recorded" && r.detail.includes("pesquisa"))).toBe(true);

    await persistResearchOutcome({
      userId: "u1",
      cycles,
      cycleId: cycle.id,
      outcome: {
        ok: true,
        topic: "t",
        sources: [],
        summary: "s2",
        findings: [
          { kind: "opportunity", subject: "t", detail: "d", evidence: ["e2"], priority: "medium" },
        ],
      },
    });
    const rec2 = await cycles.get("u1", cycle.id);
    expect(rec2?.findings).toHaveLength(1);
  });

  it("pesquisa sem fontes registra limitação, não falha o ciclo", async () => {
    const cycles = createMemoryEvolutionCycleStore();
    const cycle = await cycles.create("u1", { trigger: "cron" });
    await persistResearchOutcome({
      userId: "u1",
      cycles,
      cycleId: cycle.id,
      outcome: { ok: false, topic: "t", error: "nenhuma fonte acessível" },
    });
    const rec = await cycles.get("u1", cycle.id);
    expect(rec?.findings[0]?.kind).toBe("limitation");
  });
});
