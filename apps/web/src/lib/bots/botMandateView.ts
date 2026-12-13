/**
 * Mandato por bot (F4 do executor) — tipos e lógica pura client-safe.
 *
 * Mandato = autorização prévia, escopada e com limites, concedida pelo
 * Jadiel a um bot para UMA capability canônica. Nesta fatia nasce o
 * mandato de publicação: `meta.instagram_publish_reel` com teto diário
 * configurável (padrão 3/dia), só na conta declarada no cadastro de
 * afiliado do ML, só item de lote aprovado com link e vídeo aprovado.
 * Fora do mandato → não publica e explica (nunca execução silenciosa).
 */

export const INSTAGRAM_PUBLISH_CAPABILITY = "meta.instagram_publish_reel";
export const INSTAGRAM_PUBLISH_PROVIDER = "meta";
export const INSTAGRAM_PUBLISH_CAPABILITY_NAME = "instagram_publish_reel";
export const DEFAULT_INSTAGRAM_DAILY_CAP = 3;
export const MAX_INSTAGRAM_DAILY_CAP = 10;

export type InstagramPublishConstraints = {
  /** Teto de publicações por dia (America/Sao_Paulo). */
  maxPerDay: number;
  /** Conta declarada no cadastro de afiliado do ML (regra 1.3). */
  declaredAccount: boolean;
  /** @ da conta declarada (exibição/auditoria), sem segredo. */
  accountUsername: string | null;
};

export type BotMandateRecord = {
  id: string;
  capability: string;
  constraints: InstagramPublishConstraints;
  grantedBy: string;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type BotMandatePayload = {
  tableExists: boolean;
  mandate: BotMandateRecord | null;
  /** Publicações Instagram de hoje (published + publishing). */
  publishedToday: number;
  /** Token do Meta já está no cofre? */
  hasInstagramCredential: boolean;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Normaliza constraints vindas do banco/cliente com padrões seguros. Pura. */
export function parseInstagramPublishConstraints(
  value: unknown
): InstagramPublishConstraints {
  const raw = asRecord(value) ?? {};
  const maxPerDayRaw = typeof raw.maxPerDay === "number" ? Math.floor(raw.maxPerDay) : NaN;
  const maxPerDay = Number.isFinite(maxPerDayRaw)
    ? Math.min(MAX_INSTAGRAM_DAILY_CAP, Math.max(1, maxPerDayRaw))
    : DEFAULT_INSTAGRAM_DAILY_CAP;
  return {
    maxPerDay,
    declaredAccount: raw.declaredAccount === true,
    accountUsername:
      typeof raw.accountUsername === "string" && raw.accountUsername.trim()
        ? raw.accountUsername.trim().replace(/^@/, "")
        : null,
  };
}

export type MandateEvaluation =
  | { ok: true }
  | { ok: false; code: string; message: string };

/**
 * Avalia se o mandato cobre ESTA publicação agora. Pura e testável:
 * sem mandato, revogado, expirado, conta não declarada ou teto do dia
 * atingido → recusa com motivo em pt-BR para o painel mostrar.
 */
export function evaluateInstagramMandate(input: {
  mandate: BotMandateRecord | null;
  publishedToday: number;
  now?: Date;
}): MandateEvaluation {
  const { mandate } = input;
  if (!mandate) {
    return {
      ok: false,
      code: "MANDATE_MISSING",
      message:
        "Sem mandato de publicação. Conceda o mandato na aba Cofre (teto diário + conta declarada) antes de publicar.",
    };
  }
  if (mandate.revokedAt) {
    return {
      ok: false,
      code: "MANDATE_REVOKED",
      message: "Mandato de publicação revogado. Conceda um novo na aba Cofre para publicar.",
    };
  }
  const now = input.now ?? new Date();
  if (mandate.expiresAt && new Date(mandate.expiresAt) <= now) {
    return {
      ok: false,
      code: "MANDATE_EXPIRED",
      message: "Mandato de publicação expirado. Renove na aba Cofre para publicar.",
    };
  }
  if (!mandate.constraints.declaredAccount) {
    return {
      ok: false,
      code: "ACCOUNT_NOT_DECLARED",
      message:
        "Conta ainda não declarada no cadastro de afiliado do Mercado Livre. Declare a mídia lá e marque a declaração no mandato — venda por mídia não declarada não paga comissão.",
    };
  }
  if (input.publishedToday >= mandate.constraints.maxPerDay) {
    return {
      ok: false,
      code: "DAILY_CAP_REACHED",
      message: `Teto do mandato atingido hoje (${mandate.constraints.maxPerDay}/dia). Amanhã libera de novo, ou ajuste o teto na aba Cofre.`,
    };
  }
  return { ok: true };
}

/** Parser defensivo do GET /api/bots/store/mandate. Pura. */
export function parseBotMandateBody(body: unknown): BotMandatePayload {
  const raw = asRecord(body);
  if (!raw) {
    return { tableExists: false, mandate: null, publishedToday: 0, hasInstagramCredential: false };
  }
  const mandateRaw = asRecord(raw.mandate);
  const mandate: BotMandateRecord | null =
    mandateRaw && typeof mandateRaw.id === "string"
      ? {
          id: mandateRaw.id,
          capability:
            typeof mandateRaw.capability === "string"
              ? mandateRaw.capability
              : INSTAGRAM_PUBLISH_CAPABILITY,
          constraints: parseInstagramPublishConstraints(mandateRaw.constraints),
          grantedBy: typeof mandateRaw.grantedBy === "string" ? mandateRaw.grantedBy : "jadiel",
          expiresAt: typeof mandateRaw.expiresAt === "string" ? mandateRaw.expiresAt : null,
          revokedAt: typeof mandateRaw.revokedAt === "string" ? mandateRaw.revokedAt : null,
          createdAt: typeof mandateRaw.createdAt === "string" ? mandateRaw.createdAt : "",
          updatedAt: typeof mandateRaw.updatedAt === "string" ? mandateRaw.updatedAt : "",
        }
      : null;
  return {
    tableExists: raw.tableExists === true,
    mandate,
    publishedToday:
      typeof raw.publishedToday === "number" && raw.publishedToday >= 0
        ? Math.floor(raw.publishedToday)
        : 0,
    hasInstagramCredential: raw.hasInstagramCredential === true,
  };
}
