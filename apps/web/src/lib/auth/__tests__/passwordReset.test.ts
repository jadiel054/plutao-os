import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import {
  FixedWindowRateLimiter,
  PASSWORD_RESET_CODE_TTL_MS,
  PASSWORD_RESET_GENERIC_MESSAGE,
  PASSWORD_RESET_INVALID_CODE_MESSAGE,
  PASSWORD_RESET_RATE_LIMIT_MESSAGE,
  hashResetCode,
  requestPasswordReset,
  resetPassword,
  type PasswordResetCodeRecord,
  type PasswordResetDependencies,
  type PasswordResetMailer,
  type PasswordResetStore,
  type PasswordResetUser,
} from "@/lib/auth/passwordReset";

class MemoryPasswordResetStore implements PasswordResetStore {
  users: PasswordResetUser[] = [];
  codes: PasswordResetCodeRecord[] = [];
  deletedSessionUsers: string[] = [];
  private sequence = 0;

  async findUserByEmail(email: string): Promise<PasswordResetUser | null> {
    return this.users.find((u) => u.email === email) ?? null;
  }

  async invalidateActiveCodes(userId: string, now: Date): Promise<void> {
    for (const code of this.codes) {
      if (code.userId === userId && !code.usedAt) code.usedAt = now;
    }
  }

  async createCode(input: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    createdAt: Date;
  }): Promise<void> {
    this.sequence += 1;
    this.codes.push({
      id: `code-${this.sequence}`,
      usedAt: null,
      ...input,
    });
  }

  async findActiveCode(input: {
    userId: string;
    tokenHash: string;
    now: Date;
  }): Promise<{ id: string } | null> {
    const code = this.codes.find(
      (c) =>
        c.userId === input.userId &&
        c.tokenHash === input.tokenHash &&
        !c.usedAt &&
        c.expiresAt > input.now
    );
    return code ? { id: code.id } : null;
  }

  async markCodeUsed(codeId: string, now: Date): Promise<boolean> {
    const code = this.codes.find((c) => c.id === codeId);
    if (!code || code.usedAt) return false;
    code.usedAt = now;
    return true;
  }

  async updatePasswordHash(userId: string, passwordHash: string): Promise<void> {
    const user = this.users.find((u) => u.id === userId);
    if (user) user.passwordHash = passwordHash;
  }

  async deleteUserSessions(userId: string): Promise<void> {
    this.deletedSessionUsers.push(userId);
  }

  activeCodes(): PasswordResetCodeRecord[] {
    return this.codes.filter((c) => !c.usedAt);
  }
}

const USER_ID = "11111111-1111-4111-8111-111111111111";
const EMAIL = "recupera@test.plutao.app";
const OLD_PASSWORD = "senha-antiga-123";
const NEW_PASSWORD = "senha-nova-456";

let store: MemoryPasswordResetStore;
let mailer: Mock<PasswordResetMailer>;
let clock: Date;
let deps: PasswordResetDependencies;

function advance(ms: number) {
  clock = new Date(clock.getTime() + ms);
}

function buildDeps(): PasswordResetDependencies {
  return {
    store,
    mailer,
    limiter: new FixedWindowRateLimiter(),
    now: () => clock,
  };
}

async function issueCode(email = EMAIL): Promise<string> {
  const result = await requestPasswordReset({ email, ip: "203.0.113.10" }, deps);
  expect(result.status).toBe(200);
  const call = mailer.mock.calls.at(-1)?.[0] as { code: string; to: string };
  expect(call.to).toBe(email);
  return call.code;
}

beforeEach(() => {
  store = new MemoryPasswordResetStore();
  store.users.push({
    id: USER_ID,
    email: EMAIL,
    passwordHash: hashPassword(OLD_PASSWORD),
  });
  mailer = vi.fn<PasswordResetMailer>().mockResolvedValue({ delivered: true });
  clock = new Date("2026-01-01T12:00:00.000Z");
  deps = buildDeps();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("requestPasswordReset", () => {
  it("persiste apenas o hash SHA-256 do código e envia o código por e-mail", async () => {
    const code = await issueCode();

    expect(code).toMatch(/^\d{6}$/);
    expect(store.codes).toHaveLength(1);
    const stored = store.codes[0];
    expect(stored.tokenHash).toBe(hashResetCode(EMAIL, code));
    expect(stored.tokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(stored.tokenHash).not.toBe(code);
    expect(stored.expiresAt.getTime() - stored.createdAt.getTime()).toBe(
      PASSWORD_RESET_CODE_TTL_MS
    );
  });

  it("responde de forma genérica para e-mail inexistente, sem persistir ou enviar", async () => {
    const existing = await requestPasswordReset(
      { email: EMAIL, ip: "203.0.113.10" },
      deps
    );
    const unknown = await requestPasswordReset(
      { email: "ninguem@test.plutao.app", ip: "203.0.113.11" },
      deps
    );

    expect(existing).toEqual({ status: 200 });
    expect(unknown).toEqual(existing);
    expect(store.codes).toHaveLength(1); // apenas o código do e-mail existente
    expect(mailer).toHaveBeenCalledTimes(1);
  });

  it("normaliza o e-mail antes de buscar o usuário", async () => {
    const result = await requestPasswordReset(
      { email: "  RECUPERA@TEST.PLUTAO.APP ", ip: "203.0.113.10" },
      deps
    );

    expect(result.status).toBe(200);
    expect(mailer).toHaveBeenCalledTimes(1);
    expect((mailer.mock.calls[0][0] as { to: string }).to).toBe(EMAIL);
  });

  it("invalida códigos anteriores ao emitir um novo", async () => {
    const first = await issueCode();
    advance(61_000);
    const second = await issueCode();

    expect(second).not.toBe(first);
    expect(store.codes).toHaveLength(2);
    expect(store.codes[0].usedAt).not.toBeNull();
    expect(store.activeCodes()).toHaveLength(1);
  });

  it("aplica cooldown de reenvio por e-mail", async () => {
    await issueCode();
    const retry = await requestPasswordReset(
      { email: EMAIL, ip: "203.0.113.10" },
      deps
    );

    expect(retry.status).toBe(429);
    if (retry.status === 429) {
      expect(retry.retryAfterSeconds).toBeGreaterThan(0);
      expect(retry.retryAfterSeconds).toBeLessThanOrEqual(60);
    }
    expect(mailer).toHaveBeenCalledTimes(1);
  });

  it("aplica rate limit por e-mail (3 solicitações por 15 minutos)", async () => {
    for (let i = 0; i < 3; i += 1) {
      await issueCode();
      advance(61_000);
    }

    const blocked = await requestPasswordReset(
      { email: EMAIL, ip: "203.0.113.10" },
      deps
    );

    expect(blocked.status).toBe(429);
    expect(mailer).toHaveBeenCalledTimes(3);
  });

  it("aplica rate limit por IP mesmo com e-mails diferentes", async () => {
    const ip = "198.51.100.77";
    for (let i = 0; i < 10; i += 1) {
      const result = await requestPasswordReset(
        { email: `pessoa-${i}@test.plutao.app`, ip },
        deps
      );
      expect(result.status).toBe(200);
      advance(61_000);
    }

    const blocked = await requestPasswordReset(
      { email: "pessoa-11@test.plutao.app", ip },
      deps
    );

    expect(blocked.status).toBe(429);
    if (blocked.status === 429) {
      expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    }
    expect(mailer).not.toHaveBeenCalled();
  });

  it("não propaga falha do provedor de e-mail na resposta pública", async () => {
    mailer.mockResolvedValue({ delivered: false });

    const result = await requestPasswordReset(
      { email: EMAIL, ip: "203.0.113.10" },
      deps
    );

    expect(result).toEqual({ status: 200 });
    expect(store.codes).toHaveLength(1);
    expect(console.error).toHaveBeenCalledWith(
      "[auth/password/request] Código de recuperação gerado, mas o envio de e-mail não foi confirmado."
    );
  });
});

describe("resetPassword", () => {
  it("atualiza a senha, marca o código como usado e encerra sessões", async () => {
    const code = await issueCode();

    const result = await resetPassword(
      {
        email: EMAIL,
        code,
        password: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
        ip: "203.0.113.10",
      },
      deps
    );

    expect(result).toEqual({ ok: true });
    const user = store.users[0];
    expect(user.passwordHash).not.toBeNull();
    expect(verifyPassword(NEW_PASSWORD, user.passwordHash!)).toBe(true);
    expect(verifyPassword(OLD_PASSWORD, user.passwordHash!)).toBe(false);
    expect(store.codes[0].usedAt).not.toBeNull();
    expect(store.deletedSessionUsers).toEqual([USER_ID]);
  });

  it("rejeita código expirado e não altera a senha", async () => {
    const code = await issueCode();
    const previousHash = store.users[0].passwordHash;
    advance(PASSWORD_RESET_CODE_TTL_MS + 1_000);

    const result = await resetPassword(
      {
        email: EMAIL,
        code,
        password: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
        ip: "203.0.113.10",
      },
      deps
    );

    expect(result).toMatchObject({
      ok: false,
      status: 400,
      reason: "invalid_code",
      message: PASSWORD_RESET_INVALID_CODE_MESSAGE,
    });
    expect(store.users[0].passwordHash).toBe(previousHash);
    expect(store.codes[0].usedAt).toBeNull();
    expect(store.deletedSessionUsers).toHaveLength(0);
  });

  it("rejeita código já usado (uso único)", async () => {
    const code = await issueCode();
    const payload = {
      email: EMAIL,
      code,
      password: NEW_PASSWORD,
      confirmPassword: NEW_PASSWORD,
      ip: "203.0.113.10",
    };

    expect(await resetPassword(payload, deps)).toEqual({ ok: true });
    const second = await resetPassword(payload, deps);

    expect(second).toMatchObject({
      ok: false,
      status: 400,
      reason: "invalid_code",
      message: PASSWORD_RESET_INVALID_CODE_MESSAGE,
    });
    expect(store.deletedSessionUsers).toEqual([USER_ID]);
  });

  it("rejeita código inválido com a mesma mensagem de expirado/usado", async () => {
    await issueCode();

    const wrong = await resetPassword(
      {
        email: EMAIL,
        code: "000000",
        password: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
        ip: "203.0.113.10",
      },
      deps
    );
    const unknownEmail = await resetPassword(
      {
        email: "ninguem@test.plutao.app",
        code: "123456",
        password: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
        ip: "203.0.113.11",
      },
      deps
    );

    expect(wrong).toMatchObject({
      ok: false,
      status: 400,
      reason: "invalid_code",
      message: PASSWORD_RESET_INVALID_CODE_MESSAGE,
    });
    expect(unknownEmail).toMatchObject({
      ok: false,
      status: 400,
      reason: "invalid_code",
      message: PASSWORD_RESET_INVALID_CODE_MESSAGE,
    });
  });

  it("rejeita senhas divergentes ou curtas sem consumir o código", async () => {
    const code = await issueCode();

    const mismatch = await resetPassword(
      {
        email: EMAIL,
        code,
        password: NEW_PASSWORD,
        confirmPassword: `${NEW_PASSWORD}-diferente`,
        ip: "203.0.113.10",
      },
      deps
    );
    const weak = await resetPassword(
      {
        email: EMAIL,
        code,
        password: "curta",
        confirmPassword: "curta",
        ip: "203.0.113.10",
      },
      deps
    );

    expect(mismatch).toMatchObject({
      ok: false,
      status: 400,
      reason: "password_mismatch",
    });
    expect(weak).toMatchObject({
      ok: false,
      status: 400,
      reason: "weak_password",
    });
    expect(store.codes[0].usedAt).toBeNull();
    expect(store.activeCodes()).toHaveLength(1);
  });

  it("aplica rate limit por e-mail na confirmação (10 tentativas por 15 minutos)", async () => {
    await issueCode();

    for (let i = 0; i < 10; i += 1) {
      const attempt = await resetPassword(
        {
          email: EMAIL,
          code: "000000",
          password: NEW_PASSWORD,
          confirmPassword: NEW_PASSWORD,
          ip: "203.0.113.10",
        },
        deps
      );
      expect(attempt).toMatchObject({ ok: false, status: 400 });
    }

    const blocked = await resetPassword(
      {
        email: EMAIL,
        code: "000000",
        password: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
        ip: "203.0.113.10",
      },
      deps
    );

    expect(blocked).toMatchObject({
      ok: false,
      status: 429,
      message: PASSWORD_RESET_RATE_LIMIT_MESSAGE,
    });
    if (!blocked.ok && blocked.status === 429) {
      expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    }
  });
});

describe("hashResetCode", () => {
  it("produz SHA-256 estável e sensível ao e-mail", () => {
    const a = hashResetCode(EMAIL, "123456");
    const b = hashResetCode(EMAIL.toUpperCase(), "123456");
    const c = hashResetCode("outra@test.plutao.app", "123456");

    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe("mensagens públicas", () => {
  it("mantém a resposta de solicitação genérica", () => {
    expect(PASSWORD_RESET_GENERIC_MESSAGE).not.toMatch(/não encontrad|inexistente|cadastrad/i);
  });
});
