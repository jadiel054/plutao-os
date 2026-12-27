import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { hashPassword } from "@/lib/auth/password";

const mocks = vi.hoisted(() => ({
  isEmailAllowed: vi.fn(),
  recordAccessRequest: vi.fn(),
  createSession: vi.fn(),
  setSessionCookie: vi.fn(),
  getOrCreateUserByEmail: vi.fn(),
  requestEmailCode: vi.fn(),
  verifyEmailCode: vi.fn(),
  requestPasswordReset: vi.fn(),
  selectRows: [] as unknown[],
  inserted: [] as Record<string, unknown>[],
  deleted: 0,
}));

vi.mock("@/lib/auth/access", () => ({
  ACCESS_NOT_ALLOWED_CODE: "ACCESS_NOT_ALLOWED",
  ACCESS_NOT_ALLOWED_MESSAGE:
    "Seu acesso ainda não foi liberado. Você será notificado por e-mail quando liberarmos.",
  isEmailAllowed: mocks.isEmailAllowed,
  recordAccessRequest: mocks.recordAccessRequest,
}));
vi.mock("@/lib/auth/rateLimit", () => ({
  consumeAuthRateLimit: vi.fn(async () => ({ allowed: true, retryAfterSeconds: 0 })),
  AUTH_RATE_LIMIT_MESSAGE: "Muitas tentativas.",
}));
vi.mock("@/lib/auth/session", () => ({ createSession: mocks.createSession }));
vi.mock("@/lib/auth/cookies", () => ({ setSessionCookie: mocks.setSessionCookie }));
vi.mock("@/lib/auth/guest", () => ({
  handleGuestMigrationOnAuth: vi.fn(async () => false),
}));
vi.mock("@/lib/auth/social", () => ({
  getOrCreateUserByEmail: mocks.getOrCreateUserByEmail,
}));
vi.mock("@/lib/auth/emailCode", () => ({
  isEmailCodePurpose: (v: unknown) => v === "confirm" || v === "login" || v === "recover",
  requestEmailCode: mocks.requestEmailCode,
  verifyEmailCode: mocks.verifyEmailCode,
}));
vi.mock("@/lib/auth/passwordReset", () => ({
  isValidEmail: (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e),
  normalizeEmail: (e: string) => e.trim().toLowerCase(),
  PASSWORD_RESET_GENERIC_MESSAGE: "Se o e-mail estiver correto, um código foi enviado.",
  PASSWORD_RESET_RATE_LIMIT_MESSAGE: "Muitas tentativas.",
  requestPasswordReset: mocks.requestPasswordReset,
}));
vi.mock("@/lib/db", () => ({
  getDb: () => {
    const chain: Record<string, unknown> = {};
    chain.from = () => chain;
    chain.innerJoin = () => chain;
    chain.where = () => chain;
    chain.limit = async () => mocks.selectRows;
    return {
      select: () => chain,
      insert: () => ({
        values: (v: Record<string, unknown>) => {
          mocks.inserted.push(v);
          return {
            returning: async () => [{ id: "user-1", email: "pessoa@test.app", name: "Pessoa" }],
          };
        },
      }),
      update: () => ({ set: () => ({ where: async () => undefined }) }),
      delete: () => ({
        where: async () => {
          mocks.deleted += 1;
        },
      }),
    };
  },
}));

import { POST as loginPost } from "../login/route";
import { POST as registerPost } from "../register/route";
import { POST as codeRequestPost } from "../email-code/request/route";
import { POST as codeVerifyPost } from "../email-code/verify/route";
import { POST as magicRequestPost } from "../magic-link/request/route";
import { GET as magicVerifyGet } from "../magic-link/verify/route";
import { GET as googleCallbackGet } from "../google/callback/route";
import { GET as githubCallbackGet } from "../github/callback/route";
import { GET as mobileCompleteGet } from "../mobile/complete/route";
import { POST as passwordRequestPost } from "../password/request/route";

const EMAIL = "pessoa@test.app";

function jsonReq(path: string, body: unknown) {
  return new NextRequest(`https://plutao.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.10" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isEmailAllowed.mockResolvedValue(false);
  mocks.recordAccessRequest.mockResolvedValue(true);
  mocks.createSession.mockResolvedValue({
    token: "session-token",
    expiresAt: new Date(Date.now() + 60_000),
  });
  mocks.selectRows = [];
  mocks.inserted = [];
  mocks.deleted = 0;
  delete process.env.RESEND_API_KEY;
  process.env.AUTH_GOOGLE_CLIENT_ID = "google-id";
  process.env.AUTH_GOOGLE_CLIENT_SECRET = "google-secret";
  process.env.AUTH_GITHUB_CLIENT_ID = "github-id";
  process.env.AUTH_GITHUB_CLIENT_SECRET = "github-secret";
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("allowlist nas rotas de auth — quem não foi liberado não entra", () => {
  it("login com senha certa: 403 ACCESS_NOT_ALLOWED, pedido registrado, sem sessão", async () => {
    mocks.selectRows = [
      { id: "user-1", email: EMAIL, name: "Pessoa", passwordHash: hashPassword("senha-certa-123") },
    ];
    const res = await loginPost(
      jsonReq("/api/auth/login", { email: EMAIL, password: "senha-certa-123" })
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "ACCESS_NOT_ALLOWED" });
    expect(mocks.recordAccessRequest).toHaveBeenCalledWith(
      expect.objectContaining({ email: EMAIL, source: "login" })
    );
    expect(mocks.createSession).not.toHaveBeenCalled();
  });

  it("login liberado continua entrando (lado que passava)", async () => {
    mocks.isEmailAllowed.mockResolvedValue(true);
    mocks.selectRows = [
      { id: "user-1", email: EMAIL, name: "Pessoa", passwordHash: hashPassword("senha-certa-123") },
    ];
    const res = await loginPost(
      jsonReq("/api/auth/login", { email: EMAIL, password: "senha-certa-123" })
    );
    expect(res.status).toBe(200);
    expect(mocks.createSession).toHaveBeenCalledTimes(1);
  });

  it("register: 403 antes de qualquer insert, pedido registrado", async () => {
    const res = await registerPost(
      jsonReq("/api/auth/register", {
        name: "Pessoa",
        email: EMAIL,
        password: "senha-segura-123",
        termsAccepted: true,
      })
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "ACCESS_NOT_ALLOWED" });
    expect(mocks.inserted).toHaveLength(0);
    expect(mocks.recordAccessRequest).toHaveBeenCalledWith(
      expect.objectContaining({ email: EMAIL, source: "register" })
    );
    expect(mocks.createSession).not.toHaveBeenCalled();
  });

  it("email-code request: silencioso (resposta genérica), nenhum código enviado", async () => {
    const res = await codeRequestPost(
      jsonReq("/api/auth/email-code/request", { email: EMAIL, purpose: "login" })
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      message: "Se o e-mail estiver correto, um código de 6 dígitos foi enviado.",
    });
    expect(mocks.requestEmailCode).not.toHaveBeenCalled();
    expect(mocks.recordAccessRequest).toHaveBeenCalledWith(
      expect.objectContaining({ email: EMAIL, source: "email-code" })
    );
  });

  it("email-code verify (recover intermediário): 403 antes de needsNewPassword/sessão", async () => {
    mocks.verifyEmailCode.mockResolvedValue({
      ok: true,
      userId: "user-1",
      email: EMAIL,
      name: "Pessoa",
    });
    const res = await codeVerifyPost(
      jsonReq("/api/auth/email-code/verify", { email: EMAIL, purpose: "recover", code: "123456" })
    );
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.code).toBe("ACCESS_NOT_ALLOWED");
    expect(body.needsNewPassword).toBeUndefined();
    expect(mocks.createSession).not.toHaveBeenCalled();
  });

  it("magic-link request: silencioso, nenhum token gravado/enviado", async () => {
    const res = await magicRequestPost(jsonReq("/api/auth/magic-link/request", { email: EMAIL }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.message).toContain("link de acesso foi enviado");
    expect(body.devMagicLink).toBeUndefined();
    expect(mocks.inserted).toHaveLength(0);
    expect(mocks.recordAccessRequest).toHaveBeenCalledWith(
      expect.objectContaining({ email: EMAIL, source: "magic-link" })
    );
  });

  it("magic-link verify: redirect AccessNotAllowed antes de criar usuário/sessão", async () => {
    mocks.selectRows = [{ id: "tok-1", email: EMAIL }];
    const res = await magicVerifyGet(
      new NextRequest("https://plutao.test/api/auth/magic-link/verify?token=abc")
    );
    expect(res.headers.get("location")).toContain("/login?error=AccessNotAllowed");
    expect(mocks.getOrCreateUserByEmail).not.toHaveBeenCalled();
    expect(mocks.createSession).not.toHaveBeenCalled();
  });

  it("google callback: redirect AccessNotAllowed antes de getOrCreate", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn()
        .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: "at" }) })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ email: EMAIL, name: "Pessoa", picture: null }),
        })
    );
    const req = new NextRequest(
      "https://plutao.test/api/auth/google/callback?code=c&state=st",
      { headers: { cookie: "google_oauth_state=st" } }
    );
    const res = await googleCallbackGet(req);
    expect(res.headers.get("location")).toContain("/login?error=AccessNotAllowed");
    expect(mocks.getOrCreateUserByEmail).not.toHaveBeenCalled();
    expect(mocks.createSession).not.toHaveBeenCalled();
    expect(mocks.recordAccessRequest).toHaveBeenCalledWith(
      expect.objectContaining({ email: EMAIL, source: "google" })
    );
  });

  it("github callback: redirect AccessNotAllowed antes de getOrCreate", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn()
        .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: "at" }) })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ email: EMAIL, name: "Pessoa", login: "pessoa", avatar_url: null }),
        })
    );
    const req = new NextRequest(
      "https://plutao.test/api/auth/github/callback?code=c&state=st",
      { headers: { cookie: "github_oauth_state=st" } }
    );
    const res = await githubCallbackGet(req);
    expect(res.headers.get("location")).toContain("/login?error=AccessNotAllowed");
    expect(mocks.getOrCreateUserByEmail).not.toHaveBeenCalled();
    expect(mocks.createSession).not.toHaveBeenCalled();
    expect(mocks.recordAccessRequest).toHaveBeenCalledWith(
      expect.objectContaining({ email: EMAIL, source: "github" })
    );
  });

  it("mobile complete: token consumido, redirect AccessNotAllowed, sem sessão nova", async () => {
    mocks.selectRows = [{ id: "sess-1", userId: "user-1", email: EMAIL }];
    const res = await mobileCompleteGet(
      new NextRequest("https://plutao.test/api/auth/mobile/complete?token=handoff")
    );
    expect(res.headers.get("location")).toContain("/login?error=AccessNotAllowed");
    expect(mocks.deleted).toBe(1);
    expect(mocks.createSession).not.toHaveBeenCalled();
  });

  it("password request: silencioso, nenhum código de recuperação enviado", async () => {
    const res = await passwordRequestPost(
      jsonReq("/api/auth/password/request", { email: EMAIL })
    );
    expect(res.status).toBe(200);
    expect(mocks.requestPasswordReset).not.toHaveBeenCalled();
    expect(mocks.recordAccessRequest).toHaveBeenCalledWith(
      expect.objectContaining({ email: EMAIL, source: "password" })
    );
  });
});
