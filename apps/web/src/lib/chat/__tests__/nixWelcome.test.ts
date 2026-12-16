import { describe, expect, it } from "vitest";
import {
  greetingPeriod,
  greetingFor,
  buildQuickActions,
  continuityLine,
  continuityTarget,
  type WelcomeContext,
} from "../nixWelcome";

const baseCtx: WelcomeContext = {
  missions: [{ id: "m1", objective: "Publicar landing page", status: "running" }],
  conversations: [
    { id: "c2", title: "Planejamento trimestral", updatedAt: "2026-11-20T10:00:00Z" },
    { id: "c1", title: "Ideias iniciais", updatedAt: "2026-11-10T10:00:00Z" },
  ],
  projects: [{ id: "p1", name: "Comercial" }],
};

describe("greetingPeriod", () => {
  it("classifica os periodos do dia", () => {
    expect(greetingPeriod(0)).toBe("madrugada");
    expect(greetingPeriod(4)).toBe("madrugada");
    expect(greetingPeriod(5)).toBe("manha");
    expect(greetingPeriod(11)).toBe("manha");
    expect(greetingPeriod(12)).toBe("tarde");
    expect(greetingPeriod(17)).toBe("tarde");
    expect(greetingPeriod(18)).toBe("noite");
    expect(greetingPeriod(23)).toBe("noite");
  });

  it("normaliza horas fora do range", () => {
    expect(greetingPeriod(24)).toBe("madrugada");
    expect(greetingPeriod(-1)).toBe("noite");
  });
});

describe("greetingFor", () => {
  it("usa o nome do agente em cada periodo", () => {
    expect(greetingFor(8, "Nix")).toBe("Bom dia! Eu sou Nix.");
    expect(greetingFor(2, "Nix")).toBe("Boa madrugada! Eu sou Nix.");
    expect(greetingFor(13, "Nix")).toBe("Boa tarde! Eu sou Nix.");
    expect(greetingFor(21, "Nix")).toBe("Boa noite! Eu sou Nix.");
  });
});

describe("buildQuickActions", () => {
  it("sempre os quatro cards da referencia, funcionais", () => {
    const actions = buildQuickActions(baseCtx);
    expect(actions.map((a) => a.label)).toEqual([
      "Explorar arquivos",
      "Ver tarefas",
      "Analisar dados",
      "O que podemos fazer?",
    ]);
    expect(actions.every((a) => a.prompt.length > 0)).toBe(true);
  });

  it("sem contexto real os mesmos quatro cards (nada inventado)", () => {
    const actions = buildQuickActions({ missions: [], conversations: [], projects: [] });
    expect(actions.map((a) => a.kind)).toEqual(["files", "tasks", "data", "what"]);
  });

  it("respeita o limite e evita duplicatas de id", () => {
    const actions = buildQuickActions(baseCtx, 2);
    expect(actions.length).toBe(2);
    const ids = actions.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("continuityLine", () => {
  it("prefere a conversa mais recente", () => {
    expect(continuityLine(baseCtx)).toContain("Planejamento trimestral");
  });

  it("usa a missao quando nao ha conversas", () => {
    const ctx: WelcomeContext = { missions: baseCtx.missions, conversations: [], projects: [] };
    expect(continuityLine(ctx)).toContain("Publicar landing page");
  });

  it("retorna null sem contexto real (nada inventado)", () => {
    expect(continuityLine({ missions: [], conversations: [], projects: [] })).toBeNull();
  });
});

describe("continuityTarget — pílula clicável na conversa certa", () => {
  it("ignora a conversa interna do computador do bot, mesmo mais recente", () => {
    const ctx: WelcomeContext = {
      missions: [],
      conversations: [
        { id: "pc", title: "Computador de Bot Loja", updatedAt: "2026-12-15T10:00:00Z" },
        { id: "c2", title: "Planejamento trimestral", updatedAt: "2026-11-20T10:00:00Z" },
      ],
      projects: [],
    };
    const target = continuityTarget(ctx);
    expect(target?.conversationId).toBe("c2");
    expect(target?.line).toContain("Planejamento trimestral");
  });
});
