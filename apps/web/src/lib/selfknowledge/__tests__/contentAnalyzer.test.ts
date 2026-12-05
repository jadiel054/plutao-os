import { describe, expect, it } from "vitest";
import { analyzeContent, isAnalyzablePath } from "../contentAnalyzer";

describe("contentAnalyzer — análise de CONTEÚDO (não heurística de nome)", () => {
  it("extrai exports, rotas HTTP, tabelas e tools do conteúdo real", () => {
    const source = `
import { pgTable } from "@plutao/db";
export const missions = pgTable("missions", {});
export const users2 = pgTable("users", {});
export async function GET() { return fetch("https://x"); }
export async function POST() { await enqueueMissionExecutionJob({}); }
export function helper() { getDb(); }
export type Foo = { a: string };
`;
    const analysis = analyzeContent("src/app/api/test/route.ts", source);
    expect(analysis.facts.dbTables).toContain("missions");
    expect(analysis.facts.dbTables).toContain("users");
    expect(analysis.facts.httpRoutes.some((r) => r.startsWith("GET "))).toBe(true);
    expect(analysis.facts.httpRoutes.some((r) => r.startsWith("POST "))).toBe(true);
    expect(analysis.facts.exports).toContain("helper");
    expect(analysis.facts.flows).toContain("http.fetch");
    expect(analysis.facts.flows).toContain("queue.enqueue");
    expect(analysis.facts.flows).toContain("db.query");
    expect(analysis.summary).toContain("src/app/api/test/route.ts");
  });

  it("extrai tools do runtime despachadas e env usadas", () => {
    const source = `
switch (name) {
  case "github":
    return runGithub(process.env.GITHUB_TOKEN);
  case "self.repo.query":
    return runQuery();
}
`;
    const analysis = analyzeContent("src/lib/dispatcher.ts", source);
    expect(analysis.facts.runtimeTools).toContain("github");
    expect(analysis.facts.runtimeTools).toContain("self.repo.query");
    expect(analysis.facts.envUsed).toContain("GITHUB_TOKEN");
  });

  it("SQL detecta tabelas e constraints; YAML detecta cron e secrets", () => {
    const sql = analyzeContent("0001_x.sql", `CREATE TABLE IF NOT EXISTS "foo" (
  id uuid PRIMARY KEY REFERENCES "users"("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "foo_uidx" ON "foo" ("id");`);
    expect(sql.facts.dbTables).toContain("foo");
    expect(sql.facts.flows).toContain("constraint.fk");
    expect(sql.facts.flows).toContain("constraint.unique");

    const yaml = analyzeContent(".github/workflows/ci.yml", `
on:
  schedule:
    - cron: "13 * * * *"
  workflow_dispatch:
env:
  KEY: \${{ secrets.CRON_SECRET }}
`);
    expect(yaml.facts.flows).toContain("cron.schedule");
    expect(yaml.facts.flows).toContain("ci.manual");
    expect(yaml.facts.envUsed).toContain("CRON_SECRET");
  });

  it("caminhos binários/gerados/lockfiles NÃO são analisáveis (sem desperdício)", () => {
    expect(isAnalyzablePath("apps/android/app.apk")).toBe(false);
    expect(isAnalyzablePath("src/logo.png")).toBe(false);
    expect(isAnalyzablePath("node_modules/x/index.js")).toBe(false);
    expect(isAnalyzablePath(".next/server/app.js")).toBe(false);
    expect(isAnalyzablePath("package-lock.json")).toBe(false);
    expect(isAnalyzablePath("bundle.min.js")).toBe(false);
    expect(isAnalyzablePath("src/lib/cycle.ts")).toBe(true);
    expect(isAnalyzablePath("docs/README.md")).toBe(true);
  });

  it("arquivo vazio produz análise honesta (arquivo vazio), nunca exceção", () => {
    const analysis = analyzeContent("src/lib/empty.ts", "");
    expect(analysis.facts.exports).toHaveLength(0);
    expect(analysis.summary).toContain("arquivo vazio");
  });
});
