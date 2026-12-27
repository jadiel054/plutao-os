import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { hashPassword } from "@/lib/auth/password";
import { hashStoredToken } from "@/lib/auth/tokenHash";

const mocks = vi.hoisted(() => ({
  consumeAuthRateLimit: vi.fn(),
  createSession: vi.fn(),
  setSessionCookie: vi.fn(),
  requestEmailCode: vi.fn(),
  verifyEmailCode: vi.fn(),
  getOrCreateUserByEmail: vi.fn(),
  selectRows: [] as unknown[],
  selectCalls: 0,
  inserted: [] as Record<string, unknown>[],
  isEmailAllowed: vi.fn(),
  recordAccessRequest: vi.fn(),
}));

vi.mock("@/lib/auth/rateLimit", () => ({
  consumeAuthRateLimit: mocks.consumeAuthRateLimit,
  AUTH_RATE_LIMIT_MESSAGE:
    "Muitas tentativas em pouco tempo. Aguarde alguns minutos antes de tentar novamente.",
}));
vi.mock("@/lib/auth/session", () => ({ createSession: mocks.createSession }));
vi.mock("@/lib/auth/access", () => ({
  ACCESS_NOT_ALLOWED_CODE: "ACCESS_NOT_ALLOWED",
  ACCESS_NOT_ALLOWED_MESSAGE:
    "Seu acesso ainda não foi liberado. Você será notificado por e-mail quando liberarmos.",
  isEmailAllowed: mocks.isEmailAllowed,
  recordAccessRequest: mocks.recordAccessRequest,
}));
vi.mock("@/lib/auth/cookies", () => ({ setSessionCookie: mocks.setSessionCookie }));
vi.mock("@/lib/auth/guest", () => ({
  handleGuestMigrationOnAuth: vi.fn(async () => false),
}));
vi.mock("@/lib/auth/social", () => ({
  getOrCreateUserByEmail: mocks.getOrCreateUserByEmail,
}));
vi.mock("@/lib/auth/emailCode", () => ({
  isEmailCodePurpose: (v: unknown) =>
    v === "confirm" || v === "login" || v === "recover",
  requestEmailCode: mocks.requestEmailCode,
  verifyEmailCode: mocks.verifyEmailCode,
}));
vi.mock("@/lib/db", () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            mocks.selectCalls += 1;
            return mocks.selectRows;
          },
        }),
      }),
    }),
    insert: () => ({
      values: async (v: Record<string, unknown>) => {
        mocks.inserted.push(v);
      },
    }),
    update: () => ({
      set: () => ({ where: async () => undefined }),
    }),
  }),
}));

import { POST as loginPost } from "../route";
import { POST as magicRequestPost } from "../../magic-link/request/route";
import { GET as magicVerifyGet } from "../../magic-link/verify/route";
import { POST as codeRequestPost } from "../../email-code/request/route";
import { POST as codeVerifyPost } from "../../email-code/verify/route";

function jsonReq(path: string, body: unknown) {
  return new NextRequest(`https://plutao.test${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": "203.0.113.10, 10.0.0.1",
    },
    body: JSON.stringify(body),
  });
}

const USER = {
  id: "user-1",
  email: "pessoa@test.app",
  name: "Pessoa",
  passwordHash: hashPassword("senha-certa-123"),
};

describe("rate limit nas rotas de login/código/magic", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.consumeAuthRateLimit.mockResolvedValue({
      allowed: true,
      retryAfterSeconds: 0,
    });
    mocks.createSession.mockResolvedValue({
      token: "session-token",
      expiresAt: new Date(Date.now() + 60_000),
    });
    mocks.isEmailAllowed.mockResolvedValue(true);
    mocks.recordAccessRequest.mockResolvedValue(true);
    mocks.selectRows = [];
    mocks.selectCalls = 0;
    mocks.inserted = [];
    delete process.env.RESEND_API_KEY;
  });

  it("login com senha correta continua entrando (cenário que passava)", async () => {
    mocks.selectRows = [USER];
    const res = await loginPost(
      jsonReq("/api/auth/login", { email: "Pessoa@Test.app", password: "senha-certa-123" })
    );
    expect(res.status).toBe(200);
    expect(mocks.consumeAuthRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "login-password",
        email: "pessoa@test.app",
        ip: "203.0.113.10",
      })
    );
  });

  it("login: senha errada e e-mail inexistente têm a mesma resposta 401", async () => {
    mocks.selectRows = [USER];
    const wrong = await loginPost(
      jsonReq("/api/auth/login", { email: USER.email, password: "senha-errada-123" })
    );
    mocks.selectRows = [];
    const missing = await loginPost(
      jsonReq("/api/auth/login", { email: "ninguem@test.app", password: "senha-errada-123" })
    );
    expect(wrong.status).toBe(401);
    expect(missing.status).toBe(401);
    expect(await missing.json()).toEqual(await wrong.json());
  });

  it("login limitado: 429 genérico com Retry-After, sem checar credencial", async () => {
    mocks.consumeAuthRateLimit.mockResolvedValue({
      allowed: false,
      retryAfterSeconds: 120,
    });
    const res = await loginPost(
      jsonReq("/api/auth/login", { email: USER.email, password: "senha-certa-123" })
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("120");
    expect(mocks.selectCalls).toBe(0);
    expect(mocks.createSession).not.toHaveBeenCalled();
  });

  it("magic link: persiste só o hash; link leva o token em claro", async () => {
    const res = await magicRequestPost(
      jsonReq("/api/auth/magic-link/request", { email: "Pessoa@Test.app" })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(mocks.consumeAuthRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "magic-link-request",
        email: "pessoa@test.app",
        ip: "203.0.113.10",
      })
    );
    expect(mocks.inserted).toHaveLength(1);
    const stored = String(mocks.inserted[0].token);
    const linkToken = new URL(body.devMagicLink).searchParams.get("token");
    expect(linkToken).toBeTruthy();
    expect(stored).toBe(hashStoredToken("magic-link", linkToken!));
    expect(stored).not.toBe(linkToken);
  });

  it("magic link limitado: 429 genérico, nada inserido/enviado", async () => {
    mocks.consumeAuthRateLimit.mockResolvedValue({
      allowed: false,
      retryAfterSeconds: 60,
    });
    const res = await magicRequestPost(
      jsonReq("/api/auth/magic-link/request", { email: "pessoa@test.app" })
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect(mocks.inserted).toHaveLength(0);
  });

  it("verify de magic limitado: redirect genérico, sem consultar token", async () => {
    mocks.consumeAuthRateLimit.mockResolvedValue({
      allowed: false,
      retryAfterSeconds: 60,
    });
    const req = new NextRequest(
      "https://plutao.test/api/auth/magic-link/verify?token=abc",
      { headers: { "x-forwarded-for": "203.0.113.10" } }
    );
    const res = await magicVerifyGet(req);
    expect(res.headers.get("location")).toContain("error=TokenExpiredOrUsed");
    expect(res.headers.get("Retry-After")).toBe("60");
    expect(mocks.selectCalls).toBe(0);
  });

  it("código: pedido limitado é 429 genérico e não envia; liberado mantém resposta genérica", async () => {
    mocks.consumeAuthRateLimit.mockResolvedValue({
      allowed: false,
      retryAfterSeconds: 60,
    });
    const blocked = await codeRequestPost(
      jsonReq("/api/auth/email-code/request", { email: "pessoa@test.app", purpose: "login" })
    );
    expect(blocked.status).toBe(429);
    expect(mocks.requestEmailCode).not.toHaveBeenCalled();

    mocks.consumeAuthRateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
    mocks.requestEmailCode.mockResolvedValue("skipped");
    const ok = await codeRequestPost(
      jsonReq("/api/auth/email-code/request", { email: "ninguem@test.app", purpose: "login" })
    );
    expect(ok.status).toBe(200);
    expect(mocks.consumeAuthRateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "email-code-request", email: "ninguem@test.app" })
    );
  });

  it("código: verificação limitada é 429 genérico e não confere o código", async () => {
    mocks.consumeAuthRateLimit.mockResolvedValue({
      allowed: false,
      retryAfterSeconds: 60,
    });
    const res = await codeVerifyPost(
      jsonReq("/api/auth/email-code/verify", {
        email: "pessoa@test.app",
        purpose: "login",
        code: "123456",
      })
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect(mocks.verifyEmailCode).not.toHaveBeenCalled();
  });
});
