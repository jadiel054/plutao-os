import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ getDb: vi.fn() }));

import { getDb } from "@/lib/db";
import { getComputerSessionHealth } from "../computerSessionHealth";

/**
 * O mock devolve as linhas na ordem em que o módulo lê: navegador primeiro,
 * terminal depois (leituras sequenciais). `rows` pode ser um array de linhas
 * ou um Error a lançar naquela leitura.
 */
function makeDb(browser: unknown, terminal: unknown) {
  const orderBy = vi
    .fn()
    .mockImplementationOnce(async () => {
      if (browser instanceof Error) throw browser;
      return browser;
    })
    .mockImplementationOnce(async () => {
      if (terminal instanceof Error) throw terminal;
      return terminal;
    });
  const from = vi.fn().mockReturnValue({ orderBy });
  const select = vi.fn().mockReturnValue({ from });
  return { select, from, orderBy };
}

function pgError(code: string): Error & { code: string } {
  const error = new Error(`relation "browser_session_states" does not exist`) as Error & {
    code: string;
  };
  error.code = code;
  return error;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getComputerSessionHealth", () => {
  it("mapeia linhas dos dois tipos (só metadados — nunca o blob)", async () => {
    vi.mocked(getDb).mockReturnValue(
      makeDb(
        [{ scope: "store", updatedAt: new Date("2026-12-09T06:00:00.000Z"), sizeBytes: 1234 }],
        [
          { scope: "store", updatedAt: "2026-12-09T06:05:00.000Z", sizeBytes: 567 },
          { scope: "bot:abc", updatedAt: new Date("2026-12-09T06:06:00.000Z"), sizeBytes: 89 },
        ]
      ) as never
    );
    const health = await getComputerSessionHealth();
    expect(health.browser).toEqual({
      kind: "browser",
      tableExists: true,
      readError: false,
      sessions: [{ scope: "store", updatedAt: "2026-12-09T06:00:00.000Z", sizeBytes: 1234 }],
    });
    expect(health.terminal.sessions).toEqual([
      { scope: "store", updatedAt: "2026-12-09T06:05:00.000Z", sizeBytes: 567 },
      { scope: "bot:abc", updatedAt: "2026-12-09T06:06:00.000Z", sizeBytes: 89 },
    ]);
    // Nenhum campo além dos metadados — o blob cifrado nunca aparece.
    for (const row of [...health.browser.sessions, ...health.terminal.sessions]) {
      expect(Object.keys(row).sort()).toEqual(["scope", "sizeBytes", "updatedAt"]);
    }
    expect(Number.isNaN(Date.parse(health.checkedAt))).toBe(false);
  });

  it("tabelas vazias: tableExists true, sem sessões", async () => {
    vi.mocked(getDb).mockReturnValue(makeDb([], []) as never);
    const health = await getComputerSessionHealth();
    expect(health.browser.tableExists).toBe(true);
    expect(health.browser.sessions).toEqual([]);
    expect(health.terminal.tableExists).toBe(true);
    expect(health.terminal.sessions).toEqual([]);
  });

  it("42P01 direto é tabela ausente (não erro de leitura)", async () => {
    vi.mocked(getDb).mockReturnValue(makeDb(pgError("42P01"), []) as never);
    const health = await getComputerSessionHealth();
    expect(health.browser).toEqual({
      kind: "browser",
      tableExists: false,
      readError: false,
      sessions: [],
    });
    expect(health.terminal.tableExists).toBe(true);
  });

  it("42P01 embrulhado em cause também é tabela ausente", async () => {
    const wrapped = new Error("consulta falhou", { cause: pgError("42P01") });
    vi.mocked(getDb).mockReturnValue(makeDb([], wrapped) as never);
    const health = await getComputerSessionHealth();
    expect(health.terminal.tableExists).toBe(false);
    expect(health.terminal.readError).toBe(false);
  });

  it("outro erro de banco é readError (não 'tabela ausente')", async () => {
    vi.mocked(getDb).mockReturnValue(makeDb([], new Error("connection timeout")) as never);
    const health = await getComputerSessionHealth();
    expect(health.terminal.readError).toBe(true);
    expect(health.terminal.sessions).toEqual([]);
    expect(health.browser.tableExists).toBe(true);
  });

  it("linhas malformadas são ignoradas; tamanho inválido vira 0; timestamp inválido vira null", async () => {
    vi.mocked(getDb).mockReturnValue(
      makeDb(
        [
          { scope: 123, updatedAt: new Date(), sizeBytes: 10 },
          { scope: "store", updatedAt: "not-a-date", sizeBytes: "x" },
          { scope: "store2", updatedAt: null, sizeBytes: -5 },
        ],
        []
      ) as never
    );
    const health = await getComputerSessionHealth();
    expect(health.browser.sessions).toEqual([
      { scope: "store", updatedAt: null, sizeBytes: 0 },
      { scope: "store2", updatedAt: null, sizeBytes: 0 },
    ]);
  });
});
