import { describe, expect, it } from "vitest";
import {
  classifyPathRisk,
  classifyPlanRisk,
  isCriticalPath,
  normalizeRepoPath,
} from "../riskPolicy";

describe("riskPolicy — classificação por caminho", () => {
  it("caminhos críticos de identidade/bootstrap/credenciais são CRITICAL", () => {
    const criticals = [
      "apps/web/src/lib/connectors/crypto.ts",
      "apps/web/src/lib/connectors/service.ts",
      "apps/web/src/lib/security/sanitize.ts",
      "apps/web/src/lib/connectors/writeGateGuard.ts",
      "apps/web/src/lib/capabilities/registry.ts",
      "apps/web/src/lib/agente/autonomy.ts",
      "packages/db/src/schema.ts",
      "packages/db/drizzle/0044_nix_self_knowledge.sql",
      "apps/web/src/lib/db.ts",
      "apps/web/middleware.ts",
      "apps/web/instrumentation.ts",
      ".github/workflows/runtime_worker.yml",
      "apps/web/.env.local",
      "apps/android/native/NixVoicePlugin.java",
    ];
    for (const p of criticals) {
      expect(classifyPathRisk(p).tier, p).toBe("critical");
    }
  });

  it("código executável não-crítico é RELEVANT (isolamento via branch/PR)", () => {
    const relevants = [
      "apps/web/src/lib/runtime/tools/dispatcher.ts",
      "apps/web/src/lib/runtime/durableJobs.ts",
      "apps/web/src/lib/bots/network.ts",
      "apps/web/src/app/api/cron/self-evolution/route.ts",
      "apps/web/src/lib/evolution/cycle.ts",
      "apps/web/src/components/chat/NixVoiceOrb.tsx",
    ];
    for (const p of relevants) {
      expect(classifyPathRisk(p).tier, p).toBe("relevant");
    }
  });

  it("documentação e assets são NORMAL (autonomia sem burocracia)", () => {
    expect(classifyPathRisk("docs/CURRENT_STATE.md").tier).toBe("normal");
    expect(classifyPathRisk("README.md").tier).toBe("normal");
    expect(classifyPathRisk("apps/web/public/icon.svg").tier).toBe("normal");
  });

  it("fail-closed: caminho de código desconhecido nunca é normal", () => {
    expect(classifyPathRisk("some/unknown/module.kt").tier).toBe("relevant");
  });

  it("caminho vazio é crítico (não é possível avaliar impacto)", () => {
    expect(classifyPathRisk("").tier).toBe("critical");
  });

  it("normaliza separadores e prefixos antes de classificar", () => {
    expect(normalizeRepoPath("./apps\\web/src/lib/db.ts")).toBe("apps/web/src/lib/db.ts");
    expect(isCriticalPath("apps/web/src/lib/db.ts")).toBe(true);
  });

  it("o tier do PLANO é o maior entre os caminhos (um crítico torna tudo crítico)", () => {
    const plan = classifyPlanRisk([
      "docs/CURRENT_STATE.md",
      "apps/web/src/lib/evolution/cycle.ts",
      "apps/web/src/lib/connectors/crypto.ts",
    ]);
    expect(plan.tier).toBe("critical");
    expect(classifyPlanRisk(["docs/x.md", "apps/web/src/lib/bots/network.ts"]).tier).toBe("relevant");
    expect(classifyPlanRisk([]).tier).toBe("normal");
  });

  it("criticidade independe de maiúsculas no sufixo de config", () => {
    expect(classifyPathRisk("apps/web/next.config.mjs").tier).toBe("critical");
    expect(classifyPathRisk("apps/web/vercel.json").tier).toBe("normal");
  });
});
