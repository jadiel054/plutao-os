/**
 * Mandato por bot (F4 do executor) — tipos e lógica pura client-safe.
 *
 * Mandato = autorização prévia, escopada e com limites, concedida pelo
 * Jadiel a um bot para UMA capability canônica. Mandatos de publicação:
 * `meta.instagram_publish_reel` (F4) e `youtube.publish_short` (F5),
 * cada um com teto diário configurável (padrão 3/dia), só na conta/canal
 * declarado no cadastro de afiliado do ML, só item aprovado com link e
 * vídeo aprovado. Fora do mandato → não publica e explica (nunca
 * execução silenciosa).
 */

export const INSTAGRAM_PUBLISH_CAPABILITY = "meta.instagram_publish_reel";
export const INSTAGRAM_PUBLISH_PROVIDER = "meta";
export const INSTAGRAM_PUBLISH_CAPABILITY_NAME = "instagram_publish_reel";
export const DEFAULT_INSTAGRAM_DAILY_CAP = 3;
export const MAX_INSTAGRAM_DAILY_CAP = 10;

/** F5: mesmo desenho de mandato para o YouTube Shorts. */
export const YOUTUBE_PUBLISH_CAPABILITY = "youtube.publish_short";
/** F6: reusar login do cofre no navegador do bot sem pedir de novo. */
export const ASSISTED_LOGIN_CAPABILITY = "browser.assisted_login";
export const YOUTUBE_PUBLISH_PROVIDER = "youtube";
export const YOUTUBE_PUBLISH_CAPABILITY_NAME = "publish_short";
export const DEFAULT_YOUTUBE_DAILY_CAP = 3;
export const MAX_YOUTUBE_DAILY_CAP = 10;

export type PublishChannel = "instagram" | "youtube";

export type InstagramPublishConstraints = {
  /** Teto de publicações por dia (America/Sao_Paulo). */
  maxPerDay: number;
  /** Conta declarada no cadastro de afiliado do ML (regra 1.3). */
  declaredAccount: boolean;
  /** @ da conta declarada (exibição/auditoria), sem segredo. */
  accountUsername: string | null;
};

/**
 * PR-4: escopo real do mandato de login assistido. Cada concessão
 * nomeia UMA origem (scheme+host+porta) e UMA conta do cofre
 * (credentialId + hash da conta, nunca usuário inteiro nem senha).
 * Mandato sem concessão que case origem+conta NÃO autoriza reusar
 * login nenhum — nem outro site, nem outra conta do mesmo site.
 */
export type AssistedLoginGrant = {
  origin: string;
  credentialId: string;
  accountHash: string;
  usernameMasked: string | null;
  label: string;
};

export type AssistedLoginConstraints = {
  grants: AssistedLoginGrant[];
};

/** Origem canônica de uma URL/origem, ou null se inválida. Pura. */
export function normalizeLoginOrigin(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin.toLowerCase();
  } catch {
    return null;
  }
}

/** Normaliza constraints de login assistido; malformado é descartado. Pura. */
export function parseAssistedLoginConstraints(value: unknown): AssistedLoginConstraints {
  const raw = asRecord(value) ?? {};
  const grantsRaw = Array.isArray(raw.grants) ? raw.grants : [];
  const grants: AssistedLoginGrant[] = [];
  for (const item of grantsRaw) {
    const grant = asRecord(item);
    if (!grant) continue;
    const origin = normalizeLoginOrigin(grant.origin);
    const credentialId = typeof grant.credentialId === "string" ? grant.credentialId.trim() : "";
    const accountHash = typeof grant.accountHash === "string" ? grant.accountHash.trim() : "";
    if (!origin || !credentialId || !/^[a-f0-9]{64}$/i.test(accountHash)) continue;
    if (grants.some((g) => g.origin === origin && g.credentialId === credentialId)) continue;
    grants.push({
      origin,
      credentialId,
      accountHash: accountHash.toLowerCase(),
      usernameMasked:
        typeof grant.usernameMasked === "string" && grant.usernameMasked.trim()
          ? grant.usernameMasked.trim().slice(0, 120)
          : null,
      label:
        typeof grant.label === "string" && grant.label.trim()
          ? grant.label.trim().slice(0, 120)
          : origin,
    });
  }
  return { grants: grants.slice(0, 50) };
}

/**
 * O mandato cobre ESTA origem+conta agora? Pura. Revogado/expirado,
 * origem diferente ou conta diferente → não cobre (card pergunta).
 */
export function evaluateAssistedLoginMandate(input: {
  mandate: Pick<BotMandateRecord, "revokedAt" | "expiresAt" | "assistedLogin"> | null;
  pageUrl: string;
  credentialId: string | null;
  accountHash: string | null;
  now?: Date;
}): boolean {
  const { mandate } = input;
  if (!mandate || mandate.revokedAt) return false;
  const now = input.now ?? new Date();
  if (mandate.expiresAt && new Date(mandate.expiresAt) <= now) return false;
  const origin = normalizeLoginOrigin(input.pageUrl);
  if (!origin || !input.credentialId || !input.accountHash) return false;
  return (mandate.assistedLogin?.grants ?? []).some(
    (grant) =>
      grant.origin === origin &&
      grant.credentialId === input.credentialId &&
      grant.accountHash === input.accountHash!.toLowerCase()
  );
}

export type BotMandateRecord = {
  id: string;
  capability: string;
  constraints: InstagramPublishConstraints;
  /** Escopo do login assistido (só na capability browser.assisted_login). */
  assistedLogin?: AssistedLoginConstraints;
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
  /** F5: mandato YouTube (null = ainda não concedido). */
  youtubeMandate: BotMandateRecord | null;
  /** Publicações YouTube de hoje (published + publishing). */
  youtubePublishedToday: number;
  /** Credencial OAuth do YouTube já está no cofre? */
  hasYoutubeCredential: boolean;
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
export function evaluatePublishMandate(input: {
  mandate: BotMandateRecord | null;
  publishedToday: number;
  now?: Date;
  /** Rótulo do canal nas mensagens (ex.: "Instagram", "YouTube"). */
  channelLabel?: string;
  /** O que precisa estar declarado (ex.: "Conta", "Canal"). */
  declaredSubject?: string;
  /** Frase da declaração no mandato (ex.: "conta declarada"). */
  declaredPhrase?: string;
}): MandateEvaluation {
  const { mandate } = input;
  const channel = input.channelLabel ?? "Instagram";
  const subject = input.declaredSubject ?? "Conta";
  const declaredPhrase = input.declaredPhrase ?? "conta declarada";
  if (!mandate) {
    return {
      ok: false,
      code: "MANDATE_MISSING",
      message: `Sem mandato de publicação no ${channel}. Conceda o mandato na aba Cofre (teto diário + ${declaredPhrase}) antes de publicar.`,
    };
  }
  if (mandate.revokedAt) {
    return {
      ok: false,
      code: "MANDATE_REVOKED",
      message: `Mandato de publicação no ${channel} revogado. Conceda um novo na aba Cofre para publicar.`,
    };
  }
  const now = input.now ?? new Date();
  if (mandate.expiresAt && new Date(mandate.expiresAt) <= now) {
    return {
      ok: false,
      code: "MANDATE_EXPIRED",
      message: `Mandato de publicação no ${channel} expirado. Renove na aba Cofre para publicar.`,
    };
  }
  if (!mandate.constraints.declaredAccount) {
    return {
      ok: false,
      code: "ACCOUNT_NOT_DECLARED",
      message: `${subject} ainda não ${subject === "Canal" ? "declarado" : "declarada"} no cadastro de afiliado do Mercado Livre. Declare a mídia lá e marque a declaração no mandato — venda por mídia não declarada não paga comissão.`,
    };
  }
  if (input.publishedToday >= mandate.constraints.maxPerDay) {
    return {
      ok: false,
      code: "DAILY_CAP_REACHED",
      message: `Teto do mandato do ${channel} atingido hoje (${mandate.constraints.maxPerDay}/dia). Amanhã libera de novo, ou ajuste o teto na aba Cofre.`,
    };
  }
  return { ok: true };
}

export function evaluateInstagramMandate(input: {
  mandate: BotMandateRecord | null;
  publishedToday: number;
  now?: Date;
}): MandateEvaluation {
  return evaluatePublishMandate({ ...input, channelLabel: "Instagram", declaredSubject: "Conta" });
}

export function evaluateYoutubeMandate(input: {
  mandate: BotMandateRecord | null;
  publishedToday: number;
  now?: Date;
}): MandateEvaluation {
  return evaluatePublishMandate({
    ...input,
    channelLabel: "YouTube",
    declaredSubject: "Canal",
    declaredPhrase: "canal declarado",
  });
}

function parseMandateRecord(value: unknown, fallbackCapability: string): BotMandateRecord | null {
  const mandateRaw = asRecord(value);
  if (!mandateRaw || typeof mandateRaw.id !== "string") return null;
  return {
    id: mandateRaw.id,
    capability:
      typeof mandateRaw.capability === "string" ? mandateRaw.capability : fallbackCapability,
    constraints: parseInstagramPublishConstraints(mandateRaw.constraints),
    assistedLogin: parseAssistedLoginConstraints(mandateRaw.assistedLogin ?? mandateRaw.constraints),
    grantedBy: typeof mandateRaw.grantedBy === "string" ? mandateRaw.grantedBy : "jadiel",
    expiresAt: typeof mandateRaw.expiresAt === "string" ? mandateRaw.expiresAt : null,
    revokedAt: typeof mandateRaw.revokedAt === "string" ? mandateRaw.revokedAt : null,
    createdAt: typeof mandateRaw.createdAt === "string" ? mandateRaw.createdAt : "",
    updatedAt: typeof mandateRaw.updatedAt === "string" ? mandateRaw.updatedAt : "",
  };
}

function parseCount(value: unknown): number {
  return typeof value === "number" && value >= 0 ? Math.floor(value) : 0;
}

/** Parser defensivo do GET /api/bots/store/mandate. Pura. */
export function parseBotMandateBody(body: unknown): BotMandatePayload {
  const raw = asRecord(body);
  if (!raw) {
    return {
      tableExists: false,
      mandate: null,
      publishedToday: 0,
      hasInstagramCredential: false,
      youtubeMandate: null,
      youtubePublishedToday: 0,
      hasYoutubeCredential: false,
    };
  }
  return {
    tableExists: raw.tableExists === true,
    mandate: parseMandateRecord(raw.mandate, INSTAGRAM_PUBLISH_CAPABILITY),
    publishedToday: parseCount(raw.publishedToday),
    hasInstagramCredential: raw.hasInstagramCredential === true,
    youtubeMandate: parseMandateRecord(raw.youtubeMandate, YOUTUBE_PUBLISH_CAPABILITY),
    youtubePublishedToday: parseCount(raw.youtubePublishedToday),
    hasYoutubeCredential: raw.hasYoutubeCredential === true,
  };
}
