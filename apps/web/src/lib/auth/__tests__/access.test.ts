import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  selectRows: [] as unknown[],
  selectThrows: false,
  insertThrows: false,
  inserted: [] as Record<string, unknown>[],
  conflictUpdates: [] as Record<string, unknown>[],
}));

vi.mock("@/lib/db", () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            if (mocks.selectThrows) throw new Error("relation access_allowlist does not exist");
            return mocks.selectRows;
          },
        }),
      }),
    }),
    insert: () => ({
      values: (v: Record<string, unknown>) => {
        if (mocks.insertThrows) throw new Error("relation access_requests does not exist");
        mocks.inserted.push(v);
        return {
          onConflictDoUpdate: async (cfg: Record<string, unknown>) => {
            mocks.conflictUpdates.push(cfg);
          },
        };
      },
    }),
  }),
}));

import {
  isEmailAllowed,
  isSeedAllowedEmail,
  normalizeEmail,
  recordAccessRequest,
  SEED_ALLOWED_EMAILS,
} from "../access";

beforeEach(() => {
  mocks.selectRows = [];
  mocks.selectThrows = false;
  mocks.insertThrows = false;
  mocks.inserted = [];
  mocks.conflictUpdates = [];
});

describe("allowlist de acesso (fail-closed)", () => {
  it("normaliza e-mail (trim + minúsculas) e trata vazio/nulo", () => {
    expect(normalizeEmail("  Pessoa@Test.APP ")).toBe("pessoa@test.app");
    expect(normalizeEmail(null)).toBe("");
    expect(normalizeEmail(undefined)).toBe("");
  });

  it("os dois e-mails seed são sempre permitidos, mesmo sem a tabela", async () => {
    mocks.selectThrows = true;
    expect(SEED_ALLOWED_EMAILS).toEqual([
      "jadielalves54@gmail.com",
      "edilurdemaria8@gmail.com",
    ]);
    for (const email of SEED_ALLOWED_EMAILS) {
      expect(isSeedAllowedEmail(email)).toBe(true);
      expect(await isEmailAllowed(` ${email.toUpperCase()} `)).toBe(true);
    }
  });

  it("e-mail fora do seed só entra se estiver em access_allowlist", async () => {
    mocks.selectRows = [{ email: "liberada@test.app" }];
    expect(await isEmailAllowed("Liberada@Test.app")).toBe(true);

    mocks.selectRows = [];
    expect(await isEmailAllowed("ninguem@test.app")).toBe(false);
  });

  it("erro de consulta nega quem não é seed (fail-closed)", async () => {
    mocks.selectThrows = true;
    expect(await isEmailAllowed("ninguem@test.app")).toBe(false);
    expect(await isEmailAllowed("")).toBe(false);
    expect(await isEmailAllowed(null)).toBe(false);
  });

  it("recordAccessRequest grava pedido normalizado com upsert por e-mail", async () => {
    const ok = await recordAccessRequest({
      email: "  Pedido@Test.app ",
      name: " Pedido ",
      source: "register",
      ip: "203.0.113.10",
      userAgent: "teste",
    });
    expect(ok).toBe(true);
    expect(mocks.inserted).toHaveLength(1);
    expect(mocks.inserted[0]).toMatchObject({
      email: "pedido@test.app",
      name: "Pedido",
      source: "register",
      status: "pending",
    });
    expect(mocks.conflictUpdates).toHaveLength(1);
    expect(mocks.conflictUpdates[0].set).toMatchObject({
      source: "register",
      status: "pending",
    });
  });

  it("recordAccessRequest é best-effort: seed/inválido/erro não gravam nem lançam", async () => {
    expect(await recordAccessRequest({ email: "jadielalves54@gmail.com" })).toBe(false);
    expect(await recordAccessRequest({ email: "sem-arroba" })).toBe(false);
    expect(mocks.inserted).toHaveLength(0);

    mocks.insertThrows = true;
    await expect(
      recordAccessRequest({ email: "pedido@test.app", source: "login" })
    ).resolves.toBe(false);
  });
});
