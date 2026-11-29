import { createHash, randomInt } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import {
  passwordResetTokens,
  rateLimitBuckets,
  sessions,
  users,
  type Db,
} from "@plutao/db";
import { getDb } from "@/lib/db";
import { hashPassword } from "@/lib/auth/password";
import { sendTransactionalEmail } from "@/lib/email";

/** Validade do código de recuperação: 15 minutos. */
export const PASSWORD_RESET_CODE_TTL_MS = 15 * 60 * 1000;
export const PASSWORD_RESET_CODE_TTL_MINUTES = 15;
export const PASSWORD_RESET_CODE_LENGTH = 6;

/** Intervalo mínimo entre solicitações para o mesmo e-mail. */
export const PASSWORD_RESET_RESEND_COOLDOWN_SECONDS = 60;
const PASSWORD_RESET_RESEND_COOLDOWN_MS =
  PASSWORD_RESET_RESEND_COOLDOWN_SECONDS * 1000;

export const PASSWORD_RESET_REQUEST_LIMIT_PER_EMAIL = 3;
export const PASSWORD_RESET_REQUEST_LIMIT_PER_IP = 10;
export const PASSWORD_RESET_CONFIRM_LIMIT_PER_EMAIL = 10;
export const PASSWORD_RESET_CONFIRM_LIMIT_PER_IP = 30;
export const PASSWORD_RESET_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

/**
 * Resposta pública única para solicitação de recuperação. Não revela se o
 * e-mail existe, se o envio falhou ou se o provedor está configurado.
 */
export const PASSWORD_RESET_GENERIC_MESSAGE =
  "Se os dados estiverem corretos, enviaremos um código de verificação. Verifique sua caixa de entrada e a pasta de spam.";

/** Mesma resposta para código inválido, expirado ou já utilizado. */
export const PASSWORD_RESET_INVALID_CODE_MESSAGE =
  "Código inválido ou expirado. Solicite um novo código.";

export const PASSWORD_RESET_RATE_LIMIT_MESSAGE =
  "Muitas tentativas em pouco tempo. Aguarde alguns minutos antes de tentar novamente.";

export const PASSWORD_RESET_SUCCESS_MESSAGE =
  "Senha redefinida com sucesso. Entre com a nova senha.";

export const PASSWORD_RESET_MIN_PASSWORD_LENGTH = 8;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function isResetCodeFormatValid(code: string): boolean {
  return new RegExp(`^\\d{${PASSWORD_RESET_CODE_LENGTH}}$`).test(code);
}

/** Código numérico de 6 dígitos gerado com CSPRNG (sem viés de módulo). */
export function generateResetCode(): string {
  return randomInt(0, 10 ** PASSWORD_RESET_CODE_LENGTH)
    .toString()
    .padStart(PASSWORD_RESET_CODE_LENGTH, "0");
}

function resetPepper(): string {
  return process.env.AUTH_RESET_PEPPER ?? "";
}

/**
 * Apenas o hash SHA-256 é persistido em `password_reset_tokens.token`.
 * O e-mail entra no digest para que o mesmo código não seja válido em outra
 * conta, e `AUTH_RESET_PEPPER` adiciona um segredo de servidor opcional.
 */
export function hashResetCode(email: string, code: string): string {
  return createHash("sha256")
    .update(`${normalizeEmail(email)}:${code}:${resetPepper()}`, "utf8")
    .digest("hex");
}

function hashRateLimitKey(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export type RateLimitRule = { limit: number; windowMs: number };

export type RateLimitDecision = {
  allowed: boolean;
  retryAfterSeconds: number;
};

export interface RateLimiter {
  consume(
    entries: Array<{ key: string; rule: RateLimitRule }>,
    nowMs: number
  ): Promise<RateLimitDecision>;
}

/**
 * Janela fixa em memória. Ver docs/AUTH_RECOVERY.md para limitações em
 * ambientes serverless com múltiplas instâncias.
 */
export class FixedWindowRateLimiter implements RateLimiter {
  private buckets = new Map<string, number[]>();

  async consume(
    entries: Array<{ key: string; rule: RateLimitRule }>,
    nowMs: number
  ): Promise<RateLimitDecision> {
    let retryAfterMs = 0;

    for (const { key, rule } of entries) {
      const windowStart = nowMs - rule.windowMs;
      const hits = (this.buckets.get(key) ?? []).filter((t) => t > windowStart);
      this.buckets.set(key, hits);

      if (hits.length >= rule.limit) {
        const oldest = hits[hits.length - rule.limit] ?? hits[0];
        retryAfterMs = Math.max(
          retryAfterMs,
          oldest + rule.windowMs - nowMs
        );
      }
    }

    if (retryAfterMs > 0) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
      };
    }

    for (const { key } of entries) {
      const hits = this.buckets.get(key) ?? [];
      hits.push(nowMs);
      this.buckets.set(key, hits);
    }

    return { allowed: true, retryAfterSeconds: 0 };
  }

  reset(): void {
    this.buckets.clear();
  }
}

/**
 * Janela fixa persistida em `rate_limit_buckets` (mesma tabela usada pelo MCP).
 * Cada incremento é atômico no Neon, então o limite vale entre instâncias.
 */
export class PostgresFixedWindowRateLimiter implements RateLimiter {
  constructor(private readonly db: Db) {}

  async consume(
    entries: Array<{ key: string; rule: RateLimitRule }>,
    nowMs: number
  ): Promise<RateLimitDecision> {
    let retryAfterMs = 0;

    for (const { key, rule } of entries) {
      const now = new Date(nowMs);
      const windowStart = new Date(nowMs - rule.windowMs);
      const rows = await this.db
        .insert(rateLimitBuckets)
        .values({ key, windowStartedAt: now, hits: 1, updatedAt: now })
        .onConflictDoUpdate({
          target: rateLimitBuckets.key,
          set: {
            windowStartedAt: sql`CASE WHEN ${rateLimitBuckets.windowStartedAt} <= ${windowStart} THEN ${now} ELSE ${rateLimitBuckets.windowStartedAt} END`,
            hits: sql`CASE WHEN ${rateLimitBuckets.windowStartedAt} <= ${windowStart} THEN 1 ELSE ${rateLimitBuckets.hits} + 1 END`,
            updatedAt: now,
          },
        })
        .returning({
          windowStartedAt: rateLimitBuckets.windowStartedAt,
          hits: rateLimitBuckets.hits,
        });

      const bucket = rows[0];
      if (bucket && bucket.hits > rule.limit) {
        retryAfterMs = Math.max(
          retryAfterMs,
          bucket.windowStartedAt.getTime() + rule.windowMs - nowMs
        );
      }
    }

    if (retryAfterMs > 0) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
      };
    }

    return { allowed: true, retryAfterSeconds: 0 };
  }
}

/** Fallback em memória, usado em testes e por chamadas que injetam dependências. */
export const passwordResetRateLimiter = new FixedWindowRateLimiter();

export type PasswordResetUser = {
  id: string;
  email: string;
  passwordHash: string | null;
};

export type PasswordResetCodeRecord = {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
};

export interface PasswordResetStore {
  findUserByEmail(email: string): Promise<PasswordResetUser | null>;
  invalidateActiveCodes(userId: string, now: Date): Promise<void>;
  createCode(input: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    createdAt: Date;
  }): Promise<void>;
  findActiveCode(input: {
    userId: string;
    tokenHash: string;
    now: Date;
  }): Promise<{ id: string } | null>;
  /** Deve ser atômico: só marca se `usedAt` ainda for NULL. */
  markCodeUsed(codeId: string, now: Date): Promise<boolean>;
  updatePasswordHash(userId: string, passwordHash: string): Promise<void>;
  deleteUserSessions(userId: string): Promise<void>;
}

export function createDrizzlePasswordResetStore(db: Db): PasswordResetStore {
  return {
    async findUserByEmail(email) {
      const rows = await db
        .select({
          id: users.id,
          email: users.email,
          passwordHash: users.passwordHash,
        })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
      return rows[0] ?? null;
    },

    async invalidateActiveCodes(userId, now) {
      await db
        .update(passwordResetTokens)
        .set({ usedAt: now })
        .where(
          and(
            eq(passwordResetTokens.userId, userId),
            isNull(passwordResetTokens.usedAt)
          )
        );
    },

    async createCode(input) {
      await db.insert(passwordResetTokens).values({
        userId: input.userId,
        token: input.tokenHash,
        expiresAt: input.expiresAt,
        createdAt: input.createdAt,
      });
    },

    async findActiveCode({ userId, tokenHash, now }) {
      const rows = await db
        .select({ id: passwordResetTokens.id })
        .from(passwordResetTokens)
        .where(
          and(
            eq(passwordResetTokens.userId, userId),
            eq(passwordResetTokens.token, tokenHash),
            isNull(passwordResetTokens.usedAt),
            gt(passwordResetTokens.expiresAt, now)
          )
        )
        .limit(1);
      return rows[0] ?? null;
    },

    async markCodeUsed(codeId, now) {
      const rows = await db
        .update(passwordResetTokens)
        .set({ usedAt: now })
        .where(
          and(
            eq(passwordResetTokens.id, codeId),
            isNull(passwordResetTokens.usedAt)
          )
        )
        .returning({ id: passwordResetTokens.id });
      return rows.length > 0;
    },

    async updatePasswordHash(userId, passwordHash) {
      await db
        .update(users)
        .set({ passwordHash, updatedAt: new Date() })
        .where(eq(users.id, userId));
    },

    async deleteUserSessions(userId) {
      await db.delete(sessions).where(eq(sessions.userId, userId));
    },
  };
}

export type PasswordResetMailer = (input: {
  to: string;
  code: string;
  expiresInMinutes: number;
}) => Promise<{ delivered: boolean }>;

export const sendPasswordResetCodeEmail: PasswordResetMailer = async ({
  to,
  code,
  expiresInMinutes,
}) => {
  const result = await sendTransactionalEmail({
    to,
    subject: "Seu código de recuperação de senha do Plutão",
    html: `<div style="font-family: sans-serif; padding: 20px; color: #111;">
      <h2>Redefinir senha do Plutão</h2>
      <p>Use o código abaixo para criar uma nova senha. Ele expira em ${expiresInMinutes} minutos e só pode ser usado uma vez.</p>
      <p style="font-size: 28px; letter-spacing: 6px; font-weight: bold; font-family: monospace; margin: 24px 0;">${code}</p>
      <p style="font-size: 12px; color: #666;">Se você não solicitou este código, ignore este e-mail. Sua senha permanece a mesma.</p>
    </div>`,
    text: `Seu código de recuperação de senha do Plutão: ${code}. Ele expira em ${expiresInMinutes} minutos e só pode ser usado uma vez. Se você não solicitou, ignore este e-mail.`,
  });

  return { delivered: result.delivered };
};

export type PasswordResetDependencies = {
  store: PasswordResetStore;
  mailer: PasswordResetMailer;
  limiter: RateLimiter;
  now: () => Date;
};

export function createDefaultPasswordResetDependencies(): PasswordResetDependencies {
  const db = getDb();
  return {
    store: createDrizzlePasswordResetStore(db),
    mailer: sendPasswordResetCodeEmail,
    limiter: new PostgresFixedWindowRateLimiter(db),
    now: () => new Date(),
  };
}

export type RequestPasswordResetResult =
  | { status: 200 }
  | { status: 429; retryAfterSeconds: number };

export async function requestPasswordReset(
  input: { email: string; ip?: string | null },
  deps: PasswordResetDependencies = createDefaultPasswordResetDependencies()
): Promise<RequestPasswordResetResult> {
  const email = normalizeEmail(input.email);
  const now = deps.now();

  const decision = await deps.limiter.consume(
    [
      {
        key: `password-reset:request:email:${hashRateLimitKey(email)}`,
        rule: {
          limit: PASSWORD_RESET_REQUEST_LIMIT_PER_EMAIL,
          windowMs: PASSWORD_RESET_RATE_LIMIT_WINDOW_MS,
        },
      },
      {
        key: `password-reset:request:cooldown:${hashRateLimitKey(email)}`,
        rule: { limit: 1, windowMs: PASSWORD_RESET_RESEND_COOLDOWN_MS },
      },
      {
        key: `password-reset:request:ip:${hashRateLimitKey(
          input.ip || "unknown"
        )}`,
        rule: {
          limit: PASSWORD_RESET_REQUEST_LIMIT_PER_IP,
          windowMs: PASSWORD_RESET_RATE_LIMIT_WINDOW_MS,
        },
      },
    ],
    now.getTime()
  );

  if (!decision.allowed) {
    return { status: 429, retryAfterSeconds: decision.retryAfterSeconds };
  }

  const user = await deps.store.findUserByEmail(email);

  if (!user) {
    // Trabalho descartável para reduzir a diferença de tempo entre e-mails
    // cadastrados e não cadastrados. Nada é persistido nem enviado.
    generateResetCode();
    return { status: 200 };
  }

  const code = generateResetCode();
  const tokenHash = hashResetCode(email, code);

  await deps.store.invalidateActiveCodes(user.id, now);
  await deps.store.createCode({
    userId: user.id,
    tokenHash,
    expiresAt: new Date(now.getTime() + PASSWORD_RESET_CODE_TTL_MS),
    createdAt: now,
  });

  const delivery = await deps.mailer({
    to: user.email,
    code,
    expiresInMinutes: PASSWORD_RESET_CODE_TTL_MINUTES,
  });

  if (!delivery.delivered) {
    // Sanitizado: sem e-mail, sem código e sem corpo da mensagem.
    console.error(
      "[auth/password/request] Código de recuperação gerado, mas o envio de e-mail não foi confirmado."
    );
  }

  return { status: 200 };
}

export type ResetPasswordFailureReason =
  | "invalid_input"
  | "weak_password"
  | "password_mismatch"
  | "invalid_code";

export type ResetPasswordResult =
  | { ok: true }
  | {
      ok: false;
      status: 400;
      reason: ResetPasswordFailureReason;
      message: string;
    }
  | { ok: false; status: 429; message: string; retryAfterSeconds: number };

function failure(
  reason: ResetPasswordFailureReason,
  message: string
): ResetPasswordResult {
  return { ok: false, status: 400, reason, message };
}

export async function resetPassword(
  input: {
    email: string;
    code: string;
    password: string;
    confirmPassword: string;
    ip?: string | null;
  },
  deps: PasswordResetDependencies = createDefaultPasswordResetDependencies()
): Promise<ResetPasswordResult> {
  const email = normalizeEmail(input.email);
  const code = String(input.code ?? "").trim();
  const password = String(input.password ?? "");
  const confirmPassword = String(input.confirmPassword ?? "");

  if (!isValidEmail(email)) {
    return failure("invalid_input", "E-mail inválido.");
  }
  if (!isResetCodeFormatValid(code)) {
    return failure("invalid_code", PASSWORD_RESET_INVALID_CODE_MESSAGE);
  }
  if (password.length < PASSWORD_RESET_MIN_PASSWORD_LENGTH) {
    return failure(
      "weak_password",
      `A nova senha deve ter no mínimo ${PASSWORD_RESET_MIN_PASSWORD_LENGTH} caracteres.`
    );
  }
  if (password !== confirmPassword) {
    return failure("password_mismatch", "As senhas não conferem.");
  }

  const now = deps.now();
  const decision = await deps.limiter.consume(
    [
      {
        key: `password-reset:confirm:email:${hashRateLimitKey(email)}`,
        rule: {
          limit: PASSWORD_RESET_CONFIRM_LIMIT_PER_EMAIL,
          windowMs: PASSWORD_RESET_RATE_LIMIT_WINDOW_MS,
        },
      },
      {
        key: `password-reset:confirm:ip:${hashRateLimitKey(
          input.ip || "unknown"
        )}`,
        rule: {
          limit: PASSWORD_RESET_CONFIRM_LIMIT_PER_IP,
          windowMs: PASSWORD_RESET_RATE_LIMIT_WINDOW_MS,
        },
      },
    ],
    now.getTime()
  );

  if (!decision.allowed) {
    return {
      ok: false,
      status: 429,
      message: PASSWORD_RESET_RATE_LIMIT_MESSAGE,
      retryAfterSeconds: decision.retryAfterSeconds,
    };
  }

  const user = await deps.store.findUserByEmail(email);
  if (!user) {
    return failure("invalid_code", PASSWORD_RESET_INVALID_CODE_MESSAGE);
  }

  const tokenHash = hashResetCode(email, code);
  const active = await deps.store.findActiveCode({
    userId: user.id,
    tokenHash,
    now,
  });

  if (!active) {
    return failure("invalid_code", PASSWORD_RESET_INVALID_CODE_MESSAGE);
  }

  // Consumo atômico: em corrida, apenas uma requisição consegue marcar o código.
  const consumed = await deps.store.markCodeUsed(active.id, now);
  if (!consumed) {
    return failure("invalid_code", PASSWORD_RESET_INVALID_CODE_MESSAGE);
  }

  await deps.store.updatePasswordHash(user.id, hashPassword(password));
  // Invalida qualquer outro código pendente e todas as sessões existentes.
  await deps.store.invalidateActiveCodes(user.id, now);
  await deps.store.deleteUserSessions(user.id);

  return { ok: true };
}
