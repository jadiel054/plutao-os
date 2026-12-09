import { describe, expect, it } from "vitest";
import {
  deriveComputerSessionKindStatus,
  describeComputerSessionKind,
  parseComputerSessionsBody,
  parseComputerSessionsErrorBody,
  type ComputerSessionKindHealth,
} from "../computerSessionHealthView";

function kindHealth(
  overrides: Partial<ComputerSessionKindHealth> & { kind: "browser" | "terminal" }
): ComputerSessionKindHealth {
  return { tableExists: true, readError: false, sessions: [], ...overrides };
}

const ROW = { scope: "store", updatedAt: "2026-12-09T06:00:00.000Z", sizeBytes: 1234 };

describe("deriveComputerSessionKindStatus", () => {
  it("erro de leitura vence tudo (não finge 'inativo')", () => {
    expect(
      deriveComputerSessionKindStatus(
        kindHealth({ kind: "browser", tableExists: false, readError: true })
      )
    ).toBe("error");
  });

  it("tabela ausente é 'inactive'", () => {
    expect(
      deriveComputerSessionKindStatus(kindHealth({ kind: "terminal", tableExists: false }))
    ).toBe("inactive");
  });

  it("tabela pronta sem sessões é 'empty'", () => {
    expect(deriveComputerSessionKindStatus(kindHealth({ kind: "browser" }))).toBe("empty");
  });

  it("ao menos uma sessão é 'active'", () => {
    expect(
      deriveComputerSessionKindStatus(kindHealth({ kind: "terminal", sessions: [ROW] }))
    ).toBe("active");
  });
});

describe("describeComputerSessionKind", () => {
  it("cita a migration certa por tipo quando inativo", () => {
    expect(describeComputerSessionKind("browser", "inactive")).toContain("0046");
    expect(describeComputerSessionKind("terminal", "inactive")).toContain("0047");
  });

  it("ativo fala em continuar logado / sobreviver", () => {
    expect(describeComputerSessionKind("browser", "active")).toContain("continua logado");
    expect(describeComputerSessionKind("terminal", "active")).toContain("sobrevivem");
  });

  it("vazio fala em próxima coleta / próximo comando", () => {
    expect(describeComputerSessionKind("browser", "empty")).toContain("próxima coleta");
    expect(describeComputerSessionKind("terminal", "empty")).toContain("próximo comando");
  });

  it("erro pede nova tentativa, sem inventar estado", () => {
    expect(describeComputerSessionKind("browser", "error")).toContain("tente atualizar");
    expect(describeComputerSessionKind("terminal", "error")).toContain("tente atualizar");
  });
});

describe("parseComputerSessionsBody", () => {
  it("aceita payload válido dos dois tipos", () => {
    const body = {
      ok: true,
      sessions: {
        checkedAt: "2026-12-09T06:00:00.000Z",
        browser: { kind: "browser", tableExists: true, readError: false, sessions: [ROW] },
        terminal: { kind: "terminal", tableExists: false, readError: false, sessions: [] },
      },
    };
    const parsed = parseComputerSessionsBody(body);
    expect(parsed?.browser.sessions).toEqual([ROW]);
    expect(parsed?.terminal.tableExists).toBe(false);
    expect(parsed?.checkedAt).toBe("2026-12-09T06:00:00.000Z");
  });

  it("rejeita sem sessions, tipo errado ou linha inválida", () => {
    expect(parseComputerSessionsBody(null)).toBeNull();
    expect(parseComputerSessionsBody({})).toBeNull();
    expect(
      parseComputerSessionsBody({
        sessions: {
          browser: { kind: "browser", tableExists: true, readError: false, sessions: [] },
        },
      })
    ).toBeNull();
    expect(
      parseComputerSessionsBody({
        sessions: {
          browser: { kind: "other", tableExists: true, readError: false, sessions: [] },
          terminal: { kind: "terminal", tableExists: true, readError: false, sessions: [] },
        },
      })
    ).toBeNull();
    expect(
      parseComputerSessionsBody({
        sessions: {
          browser: {
            kind: "browser",
            tableExists: true,
            readError: false,
            sessions: [{ scope: "", updatedAt: null, sizeBytes: 1 }],
          },
          terminal: { kind: "terminal", tableExists: true, readError: false, sessions: [] },
        },
      })
    ).toBeNull();
    expect(
      parseComputerSessionsBody({
        sessions: {
          browser: {
            kind: "browser",
            tableExists: true,
            readError: false,
            sessions: [{ scope: "store", updatedAt: null, sizeBytes: -1 }],
          },
          terminal: { kind: "terminal", tableExists: true, readError: false, sessions: [] },
        },
      })
    ).toBeNull();
    expect(
      parseComputerSessionsBody({
        sessions: {
          browser: {
            kind: "browser",
            tableExists: true,
            readError: false,
            sessions: [{ scope: "store", updatedAt: 123, sizeBytes: 1 }],
          },
          terminal: { kind: "terminal", tableExists: true, readError: false, sessions: [] },
        },
      })
    ).toBeNull();
  });

  it("checkedAt ausente vira ISO válido (não quebra o painel)", () => {
    const parsed = parseComputerSessionsBody({
      sessions: {
        browser: { kind: "browser", tableExists: true, readError: false, sessions: [] },
        terminal: { kind: "terminal", tableExists: true, readError: false, sessions: [] },
      },
    });
    expect(parsed).not.toBeNull();
    expect(Number.isNaN(Date.parse(parsed!.checkedAt))).toBe(false);
  });
});

describe("parseComputerSessionsErrorBody", () => {
  it("repassa code/message/retryable/reference do servidor", () => {
    const parsed = parseComputerSessionsErrorBody(500, {
      code: "COMPUTER_SESSIONS_UNAVAILABLE",
      message: "Não foi possível ler.",
      retryable: true,
      reference: "r_abc",
    });
    expect(parsed).toEqual({
      code: "COMPUTER_SESSIONS_UNAVAILABLE",
      message: "Não foi possível ler.",
      retryable: true,
      reference: "r_abc",
    });
  });

  it("fallback 500 é retryable; 404 não é", () => {
    expect(parseComputerSessionsErrorBody(500, null).code).toBe("COMPUTER_SESSIONS_UNAVAILABLE");
    expect(parseComputerSessionsErrorBody(500, null).retryable).toBe(true);
    expect(parseComputerSessionsErrorBody(404, null).code).toBe("UNEXPECTED");
    expect(parseComputerSessionsErrorBody(404, null).retryable).toBe(false);
  });
});
