import { beforeEach, describe, expect, it, vi } from "vitest";

const accessMocks = vi.hoisted(() => ({ isEmailAllowed: vi.fn() }));

vi.mock("../access", () => ({ isEmailAllowed: accessMocks.isEmailAllowed }));

const state = {
  selectQueue: [] as unknown[][],
  inserted: [] as Record<string, unknown>[],
  updated: [] as Record<string, unknown>[],
  deleted: 0,
  cookieToken: null as string | null,
};

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "plutao_session" && state.cookieToken
        ? { value: state.cookieToken }
        : undefined,
    set: vi.fn(),
    delete: vi.fn(),
  }),
}));

vi.mock("@/lib/db", () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        innerJoin: () => ({
          where: () => ({
            limit: async () => state.selectQueue.shift() ?? [],
          }),
        }),
      }),
    }),
    insert: () => ({
      values: async (v: Record<string, unknown>) => {
        state.inserted.push(v);
      },
    }),
    update: () => ({
      set: (v: Record<string, unknown>) => ({
        where: async () => {
          state.updated.push(v);
        },
      }),
    }),
    delete: () => ({
      where: async () => {
        state.deleted += 1;
      },
    }),
  }),
}));

import { createSession, destroySession, getSessionUser, hashSessionToken } from "../session";
import { hashStoredToken, storedTokenLookupValues } from "../tokenHash";

const ROW = {
  userId: "user-1",
  email: "pessoa@test.app",
  name: "Pessoa",
  avatarUrl: null,
  expiresAt: new Date(Date.now() + 60_000),
};

describe("token de sessão guardado como hash", () => {
  beforeEach(() => {
    state.selectQueue = [];
    state.inserted = [];
    state.updated = [];
    state.deleted = 0;
    state.cookieToken = null;
    accessMocks.isEmailAllowed.mockResolvedValue(true);
  });

  it("hash é determinístico, com prefixo, e não contém o token", () => {
    const token = "token-secreto-de-teste";
    const hash = hashSessionToken(token);
    expect(hash).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(hash).not.toContain(token);
    expect(hashSessionToken(token)).toBe(hash);
    expect(hashSessionToken("outro")).not.toBe(hash);
    // Domínios separados: mesmo valor, usos diferentes, hashes diferentes.
    expect(hashStoredToken("session", token)).toBe(hash);
    expect(hashStoredToken("magic-link", token)).not.toBe(hash);
    expect(hashStoredToken("guest", token)).not.toBe(hash);
  });

  it("lookup tenta hash primeiro e token legado (claro) depois", () => {
    const values = storedTokenLookupValues("session", "abc");
    expect(values[0]).toBe(hashSessionToken("abc"));
    expect(values[1]).toBe("abc");
  });

  it("createSession persiste só o hash e devolve o token em claro ao cliente", async () => {
    const { token } = await createSession({ userId: "user-1" });
    expect(token.length).toBeGreaterThan(20);
    expect(state.inserted).toHaveLength(1);
    expect(state.inserted[0].token).toBe(hashSessionToken(token));
    expect(state.inserted[0].token).not.toBe(token);
  });

  it("sessão nova (hash) autentica sem upgrade", async () => {
    state.cookieToken = "token-novo";
    state.selectQueue = [[ROW]];
    const user = await getSessionUser();
    expect(user?.id).toBe("user-1");
    expect(state.updated).toHaveLength(0);
  });

  it("sessão antiga (token em claro) continua válida e é migrada para hash no uso", async () => {
    state.cookieToken = "token-legado";
    // 1ª leitura (hash) não acha; 2ª (legado) acha.
    state.selectQueue = [[], [ROW]];
    const user = await getSessionUser();
    expect(user?.id).toBe("user-1");
    expect(state.updated).toEqual([{ token: hashSessionToken("token-legado") }]);
  });

  it("token desconhecido/expirado segue sem autenticar", async () => {
    state.cookieToken = "token-invalido";
    state.selectQueue = [[], []];
    expect(await getSessionUser()).toBeNull();
    expect(state.updated).toHaveLength(0);
  });

  it("sessão aberta de e-mail fora da allowlist não autentica", async () => {
    accessMocks.isEmailAllowed.mockResolvedValue(false);
    state.cookieToken = "token-novo";
    state.selectQueue = [[ROW]];
    expect(await getSessionUser()).toBeNull();
    expect(accessMocks.isEmailAllowed).toHaveBeenCalledWith(ROW.email);
  });

  it("destroySession apaga pela forma hash ou legada", async () => {
    await destroySession("token-qualquer");
    expect(state.deleted).toBe(1);
  });
});
