import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ getDb: vi.fn() }));

import { getDb } from "@/lib/db";
import {
  BROWSER_SESSION_SCOPE_STORE,
  BrowserSessionStateError,
  canPersistBrowserState,
  clearBrowserSessionState,
  decryptBrowserState,
  encryptBrowserState,
  isValidBrowserStorageState,
  loadBrowserSessionState,
  saveBrowserSessionState,
} from "../browserSessionState";

const TEST_KEY = "test-browser-state-secret-123456";
const OTHER_KEY = "other-browser-state-secret-654321";

const SAMPLE_STATE = {
  cookies: [
    {
      name: "session",
      value: "abc123",
      domain: ".shopee.com.br",
      path: "/",
      expires: 1799000000,
      httpOnly: true,
      secure: true,
      sameSite: "Lax" as const,
    },
  ],
  origins: [
    {
      origin: "https://shopee.com.br",
      localStorage: [{ name: "aff", value: "1" }],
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

function makeDb(rows: Array<{ scope: string; storageStateEncrypted: string }> = []): MockDb {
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
    PLUTAO_BROWSER_STATE_SECRET: process.env.PLUTAO_BROWSER_STATE_SECRET,
    CONNECTOR_TOKEN_SECRET: process.env.CONNECTOR_TOKEN_SECRET,
    SESSION_SECRET: process.env.SESSION_SECRET,
    AUTH_SECRET: process.env.AUTH_SECRET,
  };
  process.env.PLUTAO_BROWSER_STATE_SECRET = TEST_KEY;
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

describe("encrypt/decrypt do estado do navegador", () => {
  it("cifra e decifra com a chave dedicada", () => {
    const blob = encryptBrowserState(JSON.stringify(SAMPLE_STATE));
    expect(blob.startsWith("v1:")).toBe(true);
    expect(blob).not.toContain("abc123");
    expect(JSON.parse(decryptBrowserState(blob))).toEqual(SAMPLE_STATE);
    restoreEnv();
  });

  it("canPersistBrowserState exige chave com >= 16 caracteres", () => {
    expect(canPersistBrowserState()).toBe(true);
    delete process.env.PLUTAO_BROWSER_STATE_SECRET;
    expect(canPersistBrowserState()).toBe(false);
    process.env.PLUTAO_BROWSER_STATE_SECRET = "curta";
    expect(canPersistBrowserState()).toBe(false);
    restoreEnv();
  });

  it("decifrar com outra chave falha como CORRUPT", () => {
    const blob = encryptBrowserState(JSON.stringify(SAMPLE_STATE));
    process.env.PLUTAO_BROWSER_STATE_SECRET = OTHER_KEY;
    expect(() => decryptBrowserState(blob)).toThrow(BrowserSessionStateError);
    try {
      decryptBrowserState(blob);
    } catch (error) {
      expect((error as BrowserSessionStateError).code).toBe("BROWSER_STATE_CORRUPT");
    }
    restoreEnv();
  });
});

describe("isValidBrowserStorageState", () => {
  it("aceita a forma do Playwright e recusa o resto", () => {
    expect(isValidBrowserStorageState(SAMPLE_STATE)).toBe(true);
    expect(isValidBrowserStorageState({ cookies: [], origins: [] })).toBe(true);
    expect(isValidBrowserStorageState(null)).toBe(false);
    expect(isValidBrowserStorageState({ cookies: [] })).toBe(false);
    expect(
      isValidBrowserStorageState({
        cookies: [{ name: "x", value: "y" }],
        origins: [],
      })
    ).toBe(false);
    expect(
      isValidBrowserStorageState({
        cookies: [],
        origins: [{ origin: "https://x", localStorage: [{ name: "a" }] }],
      })
    ).toBe(false);
    restoreEnv();
  });
});

describe("saveBrowserSessionState", () => {
  it("insere a linha cifrada por escopo (upsert)", async () => {
    const mock = makeDb();
    vi.mocked(getDb).mockReturnValue(mock.db as never);
    await saveBrowserSessionState(BROWSER_SESSION_SCOPE_STORE, SAMPLE_STATE);
    expect(mock.values).toHaveBeenCalledTimes(1);
    const values = mock.values.mock.calls[0][0] as { scope: string; storageStateEncrypted: string };
    expect(values.scope).toBe("store");
    expect(values.storageStateEncrypted.startsWith("v1:")).toBe(true);
    expect(values.storageStateEncrypted).not.toContain("abc123");
    expect(mock.onConflictDoUpdate).toHaveBeenCalledTimes(1);
    restoreEnv();
  });

  it("escopos diferentes não colidem", async () => {
    const mock = makeDb();
    vi.mocked(getDb).mockReturnValue(mock.db as never);
    await saveBrowserSessionState("store", SAMPLE_STATE);
    await saveBrowserSessionState("bot:00000000-0000-4000-8000-000000000001", SAMPLE_STATE);
    expect(mock.values).toHaveBeenCalledTimes(2);
    expect((mock.values.mock.calls[0][0] as { scope: string }).scope).toBe("store");
    expect((mock.values.mock.calls[1][0] as { scope: string }).scope).toBe(
      "bot:00000000-0000-4000-8000-000000000001"
    );
    restoreEnv();
  });

  it("recusa sem chave (fail-closed, nada em texto claro no banco)", async () => {
    const mock = makeDb();
    vi.mocked(getDb).mockReturnValue(mock.db as never);
    delete process.env.PLUTAO_BROWSER_STATE_SECRET;
    await expect(saveBrowserSessionState("store", SAMPLE_STATE)).rejects.toMatchObject({
      code: "BROWSER_STATE_ENCRYPTION_UNAVAILABLE",
    });
    expect(mock.db.insert).not.toHaveBeenCalled();
    restoreEnv();
  });

  it("recusa forma inválida, estado grande e escopo inválido", async () => {
    const mock = makeDb();
    vi.mocked(getDb).mockReturnValue(mock.db as never);
    await expect(saveBrowserSessionState("store", { cookies: "x" })).rejects.toMatchObject({
      code: "BROWSER_STATE_INVALID",
    });
    const huge = {
      cookies: [{ name: "x", value: "y".repeat(600 * 1024), domain: "d", path: "/" }],
      origins: [],
    };
    await expect(saveBrowserSessionState("store", huge)).rejects.toMatchObject({
      code: "BROWSER_STATE_TOO_LARGE",
    });
    await expect(saveBrowserSessionState(" ", SAMPLE_STATE)).rejects.toMatchObject({
      code: "BROWSER_STATE_SCOPE_INVALID",
    });
    expect(mock.db.insert).not.toHaveBeenCalled();
    restoreEnv();
  });
});

describe("loadBrowserSessionState", () => {
  it("devolve null quando nunca foi salvo", async () => {
    const mock = makeDb([]);
    vi.mocked(getDb).mockReturnValue(mock.db as never);
    await expect(loadBrowserSessionState("store")).resolves.toBeNull();
    restoreEnv();
  });

  it("decifra e valida o estado salvo", async () => {
    const blob = encryptBrowserState(JSON.stringify(SAMPLE_STATE));
    const mock = makeDb([{ scope: "store", storageStateEncrypted: blob }]);
    vi.mocked(getDb).mockReturnValue(mock.db as never);
    await expect(loadBrowserSessionState("store")).resolves.toEqual(SAMPLE_STATE);
    restoreEnv();
  });

  it("blob ilegível vira CORRUPT (nunca finge que restaurou)", async () => {
    const mock = makeDb([{ scope: "store", storageStateEncrypted: "v1:xx:yy:zz" }]);
    vi.mocked(getDb).mockReturnValue(mock.db as never);
    await expect(loadBrowserSessionState("store")).rejects.toMatchObject({
      code: "BROWSER_STATE_CORRUPT",
    });
    restoreEnv();
  });

  it("blob de outra chave vira CORRUPT", async () => {
    process.env.PLUTAO_BROWSER_STATE_SECRET = OTHER_KEY;
    const blob = encryptBrowserState(JSON.stringify(SAMPLE_STATE));
    process.env.PLUTAO_BROWSER_STATE_SECRET = TEST_KEY;
    const mock = makeDb([{ scope: "store", storageStateEncrypted: blob }]);
    vi.mocked(getDb).mockReturnValue(mock.db as never);
    await expect(loadBrowserSessionState("store")).rejects.toMatchObject({
      code: "BROWSER_STATE_CORRUPT",
    });
    restoreEnv();
  });
});

describe("clearBrowserSessionState", () => {
  it("devolve true quando apagou e false quando não havia nada", async () => {
    const mockWith = makeDb([{ scope: "store", storageStateEncrypted: "v1:a:b:c" }]);
    vi.mocked(getDb).mockReturnValue(mockWith.db as never);
    await expect(clearBrowserSessionState("store")).resolves.toBe(true);

    const mockEmpty = makeDb([]);
    mockEmpty.returning.mockResolvedValue([]);
    vi.mocked(getDb).mockReturnValue(mockEmpty.db as never);
    await expect(clearBrowserSessionState("store")).resolves.toBe(false);
    restoreEnv();
  });
});
