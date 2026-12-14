import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { emailCodes, users } from "@plutao/db";
import { getDb } from "@/lib/db";
import { sendTransactionalEmail } from "@/lib/email";

/**
 * Código de 6 dígitos por e-mail: confirmar cadastro, entrar sem senha
 * e recuperar conta. Custo zero — mesma infra transacional do magic
 * link. Só o hash do código é persistido; expiração curta, tentativas
 * limitadas, uso único e rate limit por e-mail/IP.
 */

export type EmailCodePurpose = "confirm" | "login" | "recover";

export const EMAIL_CODE_TTL_MS = 10 * 60 * 1000;
export const EMAIL_CODE_MAX_ATTEMPTS = 5;
export const EMAIL_CODE_RATE_WINDOW_MS = 15 * 60 * 1000;
export const EMAIL_CODE_RATE_MAX = 5;

export function isEmailCodePurpose(value: unknown): value is EmailCodePurpose {
  return value === "confirm" || value === "login" || value === "recover";
}

export function generateEmailCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function hashEmailCode(email: string, purpose: EmailCodePurpose, code: string): string {
  return createHash("sha256")
    .update(`plutao-email-code:${purpose}:${email.trim().toLowerCase()}:${code}`)
    .digest("hex");
}

export function hashRequestIp(ip: string): string {
  return createHash("sha256").update(`plutao-email-code-ip:${ip}`).digest("hex");
}

export function emailCodeMatches(
  email: string,
  purpose: EmailCodePurpose,
  code: string,
  storedHash: string
): boolean {
  const candidate = Buffer.from(hashEmailCode(email, purpose, code), "hex");
  const stored = Buffer.from(storedHash, "hex");
  if (candidate.length !== stored.length) return false;
  return timingSafeEqual(candidate, stored);
}

export type EmailCodeRowState = {
  attempts: number;
  expiresAt: Date;
  usedAt: Date | null;
};

export type EmailCodeCheck =
  | { ok: true }
  | { ok: false; reason: "expired" | "used" | "too_many_attempts" | "mismatch" };

/** Decisão pura de verificação — testável sem banco. */
export function checkEmailCode(
  row: EmailCodeRowState,
  matches: boolean,
  now: Date = new Date()
): EmailCodeCheck {
  if (row.usedAt) return { ok: false, reason: "used" };
  if (row.expiresAt.getTime() <= now.getTime()) return { ok: false, reason: "expired" };
  if (row.attempts >= EMAIL_CODE_MAX_ATTEMPTS)
    return { ok: false, reason: "too_many_attempts" };
  if (!matches) return { ok: false, reason: "mismatch" };
  return { ok: true };
}

export function isMissingEmailCodesTable(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /email_codes/.test(message) && /(does not exist|relation|no such table)/i.test(message);
}

const PURPOSE_COPY: Record<EmailCodePurpose, { subject: string; intro: string }> = {
  confirm: {
    subject: "Confirme seu e-mail no Plutão",
    intro: "Use este código para confirmar seu e-mail e ativar sua conta no Plutão.",
  },
  login: {
    subject: "Seu código de acesso ao Plutão",
    intro: "Use este código para entrar na sua conta do Plutão.",
  },
  recover: {
    subject: "Recupere sua conta do Plutão",
    intro: "Use este código para recuperar o acesso à sua conta do Plutão.",
  },
};

/**
 * Cria e envia um código quando faz sentido para o e-mail (usuário
 * existe; no confirm, ainda não confirmado). A resposta para o cliente
 * é sempre a mesma — nunca revela se o e-mail existe.
 * Retorna "sent" | "skipped" (sem usuário/rate limit) | "unavailable"
 * (tabela ainda não aplicada).
 */
export async function requestEmailCode(input: {
  email: string;
  purpose: EmailCodePurpose;
  ip: string;
}): Promise<"sent" | "skipped" | "unavailable"> {
  const email = input.email.trim().toLowerCase();
  const db = getDb();
  try {
    const rows = await db
      .select({ id: users.id, emailVerifiedAt: users.emailVerifiedAt })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    const user = rows[0];
    if (!user) return "skipped";
    if (input.purpose === "confirm" && user.emailVerifiedAt) return "skipped";

    const since = new Date(Date.now() - EMAIL_CODE_RATE_WINDOW_MS);
    const ipHash = hashRequestIp(input.ip);
    const recent = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(emailCodes)
      .where(
        and(
          gt(emailCodes.createdAt, since),
          sql`(${emailCodes.email} = ${email} OR ${emailCodes.requestIpHash} = ${ipHash})`
        )
      );
    if ((recent[0]?.count ?? 0) >= EMAIL_CODE_RATE_MAX) return "skipped";

    const code = generateEmailCode();
    await db.insert(emailCodes).values({
      email,
      purpose: input.purpose,
      codeHash: hashEmailCode(email, input.purpose, code),
      requestIpHash: ipHash,
      expiresAt: new Date(Date.now() + EMAIL_CODE_TTL_MS),
    });

    const copy = PURPOSE_COPY[input.purpose];
    await sendTransactionalEmail({
      to: email,
      subject: copy.subject,
      text: `${copy.intro}\n\nCódigo: ${code}\n\nEle expira em 10 minutos. Se você não pediu, ignore este e-mail.`,
      html: `<div style="font-family: sans-serif; padding: 20px;">
        <h2>Plutão</h2>
        <p>${copy.intro}</p>
        <p style="font-size: 32px; letter-spacing: 8px; font-weight: bold;">${code}</p>
        <p style="font-size: 12px; color: #666;">Ele expira em 10 minutos. Se você não pediu, ignore este e-mail.</p>
      </div>`,
    });
    return "sent";
  } catch (error) {
    if (isMissingEmailCodesTable(error)) return "unavailable";
    throw error;
  }
}

export type VerifyEmailCodeResult =
  | { ok: true; userId: string; email: string; name: string | null }
  | { ok: false; reason: "invalid" | "expired" | "too_many_attempts" | "unavailable" };

/**
 * Verifica o código mais recente do e-mail/finalidade. Erro conta
 * tentativa; acerto consome (uso único) — exceto quando `consume` é
 * falso (passo intermediário da recuperação, antes da nova senha).
 */
export async function verifyEmailCode(input: {
  email: string;
  purpose: EmailCodePurpose;
  code: string;
  consume?: boolean;
}): Promise<VerifyEmailCodeResult> {
  const email = input.email.trim().toLowerCase();
  const code = input.code.replace(/\D/g, "");
  if (code.length !== 6) return { ok: false, reason: "invalid" };
  const db = getDb();
  try {
    const rows = await db
      .select()
      .from(emailCodes)
      .where(
        and(
          eq(emailCodes.email, email),
          eq(emailCodes.purpose, input.purpose),
          isNull(emailCodes.usedAt)
        )
      )
      .orderBy(desc(emailCodes.createdAt))
      .limit(1);
    const row = rows[0];
    if (!row) return { ok: false, reason: "invalid" };

    const matches = emailCodeMatches(email, input.purpose, code, row.codeHash);
    const check = checkEmailCode(row, matches);
    if (!check.ok) {
      if (check.reason === "mismatch") {
        await db
          .update(emailCodes)
          .set({ attempts: row.attempts + 1 })
          .where(eq(emailCodes.id, row.id));
        return {
          ok: false,
          reason:
            row.attempts + 1 >= EMAIL_CODE_MAX_ATTEMPTS ? "too_many_attempts" : "invalid",
        };
      }
      return {
        ok: false,
        reason: check.reason === "expired" ? "expired" : "too_many_attempts",
      };
    }

    const userRows = await db
      .select({ id: users.id, email: users.email, name: users.name })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    const user = userRows[0];
    if (!user) return { ok: false, reason: "invalid" };

    if (input.consume !== false) {
      await db
        .update(emailCodes)
        .set({ usedAt: new Date() })
        .where(eq(emailCodes.id, row.id));
    }
    return { ok: true, userId: user.id, email: user.email, name: user.name };
  } catch (error) {
    if (isMissingEmailCodesTable(error)) return { ok: false, reason: "unavailable" };
    throw error;
  }
}
