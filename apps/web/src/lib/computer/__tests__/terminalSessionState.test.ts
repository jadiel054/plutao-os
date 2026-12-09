import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ getDb: vi.fn() }));

import { getDb } from "@/lib/db";
import {
  TERMINAL_SESSION_SCOPE_STORE,
  TerminalSessionStateError,
  appendTerminalHistory,
  canPersistTerminalState,
  clearTerminalSessionState,
  decryptTerminalState,
  emptyTerminalSessionState,
  encryptTerminalState,
  isValidTerminalCwd,
  isValidTerminalEnv,
  isValidTerminalSessionState,
  loadTerminalSessionState,
  saveTerminalSessionState,
} from "../terminalSessionState";

const TEST_KEY = "test-terminal-state-secret-123456";
const OTHER_KEY = "other-terminal-state-secret-654321";

const SAMPLE_STATE = {
  cwd: "apps/web",
  env: { NODE_ENV: "test" },
  history: [
    {
      cmd: "ls",
      args: ["-la"],
      exitCode: 0,
      output: "stdout:\nfile.txt\nexit=0",
      at: "2026-12-09T05:30:00.000Z",
    },
  ],
};

type MockDb = {
  db: {
    insert: ReturnType<typeof vi.fn>;
    select: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
  };
  values: ReturnType<typeof vi.fn>;
  onConflictDoUpdate: ReturnType<typeof vi.fn>;
  where: ReturnType<typeof vi.fn>;
  returning: ReturnType<typeof vi.fn>;
};

function makeDb(rows: Array<{ scope: string; stateEncrypted: string }> = []): MockDb {
  const onConflictDoUpdate = vi.fn().mockResolvedValue([]);
  const values = vi.fn().mockReturnValue({ onConflictDoUpdate });
  const insert = vi.fn().mockReturnValue({ values });
  const where = vi.fn().mockResolvedValue(rows);
  const from = vi.fn().mockReturnValue({ where });
  const select = vi.fn().mockReturnValue({ from });
  const returning = vi.fn().mockResolvedValue(rows.length > 0 ? [{ scope: rows[0].scope }] : []);
  const deleteWhere = vi.fn().mockReturnValue({ returning });
  const deleteFn = vi.fn().mockReturnValue({ where: deleteWhere });
  return { db: { insert, select, delete: deleteFn }, values, onConflictDoUpdate, where, returning };
}

let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  vi.clearAllMocks();
  savedEnv = {
    PLUTAO_TERMINAL_STATE_SECRET: process.env.PLUTAO_TERMINAL_STATE_SECRET,
    PLUTAO_BROWSER_STATE_SECRET: process.env.PLUTAO_BROWSER_STATE_SECRET,
    CONNECTOR_TOKEN_SECRET: process.env.CONNECTOR_TOKEN_SECRET,
    SESSION_SECRET: process.env.SESSION_SECRET,
    AUTH_SECRET: process.env.AUTH_SECRET,
  };
  process.env.PLUTAO_TERMINAL_STATE_SECRET = TEST_KEY;
  delete process.env.PLUTAO_BROWSER_STATE_SECRET;
  delete process.env.CONNECTOR_TOKEN_SECRET;
  delete process.env.SESSION_SECRET;
  delete process.env.AUTH_SECRET;
});

function restoreEnv() {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

describe("encrypt/decrypt do estado do terminal", () => {
  it("cifra e decifra com a chave dedicada", () => {
    const blob = encryptTerminalState(JSON.stringify(SAMPLE_STATE));
    expect(blob.startsWith("v1:")).toBe(true);
    expect(blob).not.toContain("file.txt");
    expect(blob).not.toContain("apps/web");
    expect(JSON.parse(decryptTerminalState(blob))).toEqual(SAMPLE_STATE);
    restoreEnv();
  });

  it("canPersistTerminalState exige chave com >= 16 caracteres", () => {
    expect(canPersistTerminalState()).toBe(true);
    delete process.env.PLUTAO_TERMINAL_STATE_SECRET;
    expect(canPersistTerminalState()).toBe(false);
    process.env.PLUTAO_TERMINAL_STATE_SECRET = "curta";
    expect(canPersistTerminalState()).toBe(false);
    restoreEnv();
  });

  it("usa o segredo do navegador como fallback (ativação da #238 basta)", () => {
    delete process.env.PLUTAO_TERMINAL_STATE_SECRET;
    process.env.PLUTAO_BROWSER_STATE_SECRET = TEST_KEY;
    expect(canPersistTerminalState()).toBe(true);
    const blob = encryptTerminalState(JSON.stringify(SAMPLE_STATE));
    expect(JSON.parse(decryptTerminalState(blob))).toEqual(SAMPLE_STATE);
    restoreEnv();
  });

  it("decifrar com outra chave falha como CORRUPT", () => {
    const blob = encryptTerminalState(JSON.stringify(SAMPLE_STATE));
    process.env.PLUTAO_TERMINAL_STATE_SECRET = OTHER_KEY;
    expect(() => decryptTerminalState(blob)).toThrow(TerminalSessionStateError);
    try {
      decryptTerminalState(blob);
    } catch (error) {
      expect((error as TerminalSessionStateError).code).toBe("TERMINAL_STATE_CORRUPT");
    }
    restoreEnv();
  });
});

describe("validação da forma do estado", () => {
  it("aceita o estado de exemplo e o estado vazio", () => {
    expect(isValidTerminalSessionState(SAMPLE_STATE)).toBe(true);
    expect(isValidTerminalSessionState(emptyTerminalSessionState())).toBe(true);
    expect(TERMINAL_SESSION_SCOPE_STORE).toBe("store");
  });

  it("recusa cwd absoluto, com .. ou vazio", () => {
    expect(isValidTerminalCwd("/etc")).toBe(false);
    expect(isValidTerminalCwd("../fora")).toBe(false);
    expect(isValidTerminalCwd("a/../../b")).toBe(false);
    expect(isValidTerminalCwd("")).toBe(false);
    expect(isValidTerminalCwd("apps/web")).toBe(true);
    expect(isValidTerminalCwd(".")).toBe(true);
  });

  it("recusa env com chave fora do formato ou acima do teto", () => {
    expect(isValidTerminalEnv({ NODE_ENV: "test" })).toBe(true);
    expect(isValidTerminalEnv({ "node-env": "test" })).toBe(false);
    expect(isValidTerminalEnv({ "1FOO": "x" })).toBe(false);
    expect(isValidTerminalEnv({ FOO: 1 })).toBe(false);
    const many: Record<string, string> = {};
    for (let i = 0; i < 65; i++) many[`VAR_${i}`] = "x";
    expect(isValidTerminalEnv(many)).toBe(false);
  });

  it("recusa histórico acima do teto ou com saída longa demais", () => {
    const tooLong = { ...SAMPLE_STATE, history: [{ ...SAMPLE_STATE.history[0], output: "x".repeat(4097) }] };
    expect(isValidTerminalSessionState(tooLong)).toBe(false);
    const tooMany = { ...SAMPLE_STATE, history: Array.from({ length: 51 }, () => SAMPLE_STATE.history[0]) };
    expect(isValidTerminalSessionState(tooMany)).toBe(false);
    expect(isValidTerminalSessionState({ cwd: ".", env: {}, history: "não-array" })).toBe(false);
  });
});

describe("appendTerminalHistory", () => {
  it("trunca a saída ao teto e poda o histórico aos últimos 50", () => {
    let state = emptyTerminalSessionState();
    for (let i = 0; i < 55; i++) {
      state = appendTerminalHistory(state, {
        cmd: "echo",
        args: [String(i)],
        exitCode: 0,
        output: "y".repeat(5000),
      });
    }
    expect(state.history).toHaveLength(50);
    expect(state.history[0].args).toEqual(["5"]);
    expect(state.history[49].args).toEqual(["54"]);
    expect(state.history[0].output).toHaveLength(4096);
    expect(state.history[0].at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("não altera o estado original", () => {
    const state = emptyTerminalSessionState();
    const next = appendTerminalHistory(state, { cmd: "ls", args: [], exitCode: 0, output: "ok" });
    expect(state.history).toHaveLength(0);
    expect(next.history).toHaveLength(1);
  });
});

describe("save/load/clear (banco mockado)", () => {
  it("salva cifrado (upsert por escopo) e carrega de volta", async () => {
    const mock = makeDb();
    vi.mocked(getDb).mockReturnValue(mock.db as never);
    await saveTerminalSessionState("store", SAMPLE_STATE);
    expect(mock.db.insert).toHaveBeenCalledTimes(1);
    expect(mock.values).toHaveBeenCalledTimes(1);
    const saved = vi.mocked(mock.values).mock.calls[0][0] as { scope: string; stateEncrypted: string };
    expect(saved.scope).toBe("store");
    expect(saved.stateEncrypted.startsWith("v1:")).toBe(true);
    expect(saved.stateEncrypted).not.toContain("file.txt");

    const mock2 = makeDb([{ scope: "store", stateEncrypted: saved.stateEncrypted }]);
    vi.mocked(getDb).mockReturnValue(mock2.db as never);
    await expect(loadTerminalSessionState("store")).resolves.toEqual(SAMPLE_STATE);
    restoreEnv();
  });

  it("load retorna null quando nunca foi salvo", async () => {
    const mock = makeDb([]);
    vi.mocked(getDb).mockReturnValue(mock.db as never);
    await expect(loadTerminalSessionState("store")).resolves.toBeNull();
    restoreEnv();
  });

  it("load com dado corrompido falha como CORRUPT", async () => {
    const mock = makeDb([{ scope: "store", stateEncrypted: "v1:lixo" }]);
    vi.mocked(getDb).mockReturnValue(mock.db as never);
    await expect(loadTerminalSessionState("store")).rejects.toMatchObject({
      code: "TERMINAL_STATE_CORRUPT",
    });
    restoreEnv();
  });

  it("save recusa sem chave (fail-closed, nada vai em texto claro)", async () => {
    const mock = makeDb();
    vi.mocked(getDb).mockReturnValue(mock.db as never);
    delete process.env.PLUTAO_TERMINAL_STATE_SECRET;
    await expect(saveTerminalSessionState("store", SAMPLE_STATE)).rejects.toMatchObject({
      code: "TERMINAL_STATE_ENCRYPTION_UNAVAILABLE",
    });
    expect(mock.db.insert).not.toHaveBeenCalled();
    restoreEnv();
  });

  it("save recusa escopo inválido e forma inválida", async () => {
    const mock = makeDb();
    vi.mocked(getDb).mockReturnValue(mock.db as never);
    await expect(saveTerminalSessionState("tem espaço", SAMPLE_STATE)).rejects.toMatchObject({
      code: "TERMINAL_STATE_SCOPE_INVALID",
    });
    await expect(saveTerminalSessionState("store", { cwd: "/etc", env: {}, history: [] })).rejects.toMatchObject({
      code: "TERMINAL_STATE_INVALID",
    });
    restoreEnv();
  });

  it("clear remove e retorna se havia linha", async () => {
    const mock = makeDb([{ scope: "store", stateEncrypted: "v1:a:b:c" }]);
    vi.mocked(getDb).mockReturnValue(mock.db as never);
    await expect(clearTerminalSessionState("store")).resolves.toBe(true);
    const mockEmpty = makeDb([]);
    vi.mocked(getDb).mockReturnValue(mockEmpty.db as never);
    await expect(clearTerminalSessionState("store")).resolves.toBe(false);
    restoreEnv();
  });
});
