/**
 * E1+E2 ARTEMIS: status honesto por executor — presença/ausência sem
 * nunca devolver valor de segredo; androidworld configurado mas não
 * criável pela tela até a trava da E3.
 */
import { describe, expect, it } from "vitest";
import { buildExecutorsHealth, buildExecutorsStatus, taskStatusLabel } from "../status";

describe("buildExecutorsStatus", () => {
  it("sem configuração, ARTEMIS indisponível nomeando o que falta", () => {
    const status = buildExecutorsStatus({});
    const artemis = status.find((executor) => executor.id === "artemis");
    expect(artemis?.available).toBe(false);
    expect(artemis?.creatable).toBe(false);
    expect(artemis?.reason).toContain("ARTEMIS ligado");
    expect(artemis?.reason).toContain("aparelho Android declarado");
  });

  it("nunca devolve valor de segredo, só presença", () => {
    const status = buildExecutorsStatus({
      ARTEMIS_ENABLED: "true",
      ARTEMIS_GH_PAT: "ghp_segredo-que-nao-pode-vazar",
      ARTEMIS_DEFAULT_DEVICE: "celular-do-jadiel",
    });
    expect(JSON.stringify(status)).not.toContain("ghp_");
    expect(JSON.stringify(status)).not.toContain("celular-do-jadiel");
    const artemis = status.find((executor) => executor.id === "artemis");
    expect(artemis?.available).toBe(true);
    expect(artemis?.creatable).toBe(true);
    expect(artemis?.reason).toBeNull();
  });

  it("playwright pronto só com token; maestro exige aparelho", () => {
    const status = buildExecutorsStatus({ ARTEMIS_GH_PAT: "x" });
    expect(status.find((e) => e.id === "playwright")?.creatable).toBe(true);
    expect(status.find((e) => e.id === "maestro")?.creatable).toBe(false);
  });

  it("androidworld configurado não é criável pela tela (aguarda gate E3)", () => {
    const status = buildExecutorsStatus({ ARTEMIS_GH_PAT: "x" });
    const aw = status.find((e) => e.id === "androidworld");
    expect(aw?.available).toBe(true);
    expect(aw?.creatable).toBe(false);
    expect(aw?.reason).toContain("E3");
  });

  it("automação desligada derruba os executores de automação", () => {
    const status = buildExecutorsStatus({ ARTEMIS_GH_PAT: "x", AUTOMATION_ENABLED: "false" });
    expect(status.find((e) => e.id === "playwright")?.available).toBe(false);
  });
});

describe("buildExecutorsHealth", () => {
  it("deriva último disparo, atividade e ativas sem inventar", () => {
    const health = buildExecutorsHealth([
      { status: "done", githubRunId: "10", createdAt: "2026-12-14T01:00:00Z", updatedAt: "2026-12-14T01:10:00Z" },
      { status: "running", githubRunId: "11", createdAt: "2026-12-14T02:00:00Z", updatedAt: "2026-12-14T02:05:00Z" },
      { status: "pending", githubRunId: null, createdAt: "2026-12-14T03:00:00Z", updatedAt: "2026-12-14T03:00:00Z" },
    ]);
    expect(health.lastDispatchAt).toBe("2026-12-14T02:00:00Z");
    expect(health.lastActivityAt).toBe("2026-12-14T03:00:00Z");
    expect(health.activeCount).toBe(2);
  });

  it("sem execuções, tudo null/zero", () => {
    expect(buildExecutorsHealth([])).toEqual({ lastDispatchAt: null, lastActivityAt: null, activeCount: 0 });
  });
});

describe("taskStatusLabel", () => {
  it("traduz os estados conhecidos", () => {
    expect(taskStatusLabel("pending")).toBe("Pendente");
    expect(taskStatusLabel("done")).toBe("Concluída");
    expect(taskStatusLabel("timeout")).toBe("Expirou");
  });
});
