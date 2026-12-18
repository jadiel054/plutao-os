/**
 * Cofre de credenciais do bot (F4 do executor) — tipos e lógica pura
 * client-safe. O servidor (`botVault.ts`) produz estes formatos; o
 * painel valida o payload com o parser defensivo abaixo (mesmo padrão
 * de `storeVideoView.ts`).
 *
 * Regra de ouro: o DTO NUNCA carrega o segredo (nem cifrado). Depois de
 * salvo, o valor não volta ao cliente em nenhuma forma — a listagem
 * mostra site, rótulo, usuário mascarado e último uso, só.
 */

export const BOT_CREDENTIAL_PURPOSES = [
  "instagram_publish",
  "youtube_publish",
  "site_login",
  "generic",
] as const;
export type BotCredentialPurpose = (typeof BOT_CREDENTIAL_PURPOSES)[number];

export const BOT_CREDENTIAL_PURPOSE_LABELS: Record<BotCredentialPurpose, string> = {
  instagram_publish: "Publicação no Instagram (token do Meta)",
  youtube_publish: "Publicação no YouTube (OAuth do canal)",
  site_login: "Login em site (usuário e senha)",
  generic: "Outro uso",
};

export type BotCredentialRecord = {
  id: string;
  site: string;
  label: string;
  usernameMasked: string | null;
  purpose: BotCredentialPurpose;
  /** Dados NÃO-secretos do uso (ex.: { igUserId, username }). */
  metadata: Record<string, unknown>;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type BotVaultPayload = {
  tableExists: boolean;
  credentials: BotCredentialRecord[];
};

/**
 * Mascara o usuário para exibição: mantém primeira e última letra.
 * "jadielalves" → "j***s"; curto demais vira "***". Pura.
 */
export function maskUsername(username: string | null | undefined): string | null {
  const value = username?.trim();
  if (!value) return null;
  if (value.length <= 2) return "***";
  return `${value[0]}***${value[value.length - 1]}`;
}

/**
 * Normaliza site/URL para a origem canônica do login:
 * "https://www.MercadoLivre.com.br/login?x=1" e "mercadolivre.com.br"
 * viram "https://www.mercadolivre.com.br" — lookup por site não
 * depende de como a URL foi digitada. Sem host válido: null. Pura.
 */
export function normalizeSiteOrigin(value: string | null | undefined): string | null {
  const raw = value?.trim();
  if (!raw) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (!url.hostname.includes(".")) return null;
    return url.origin.toLowerCase();
  } catch {
    return null;
  }
}

export type BotCredentialInput = {
  site: string;
  label: string;
  username: string | null;
  purpose: BotCredentialPurpose;
  secret: string;
  metadata: Record<string, unknown>;
};

export type BotCredentialInputResult =
  | { ok: true; input: BotCredentialInput }
  | { ok: false; message: string };

const MAX_SITE_CHARS = 120;
const MAX_LABEL_CHARS = 120;
const MAX_USERNAME_CHARS = 200;
const MAX_SECRET_CHARS = 4000;

/**
 * Valida a entrada do formulário do cofre (servidor e cliente usam a
 * mesma regra). Para `instagram_publish`, exige o ID da conta
 * profissional (`igUserId` numérico) — sem ele a publicação não sabe
 * onde postar, e descobrir isso só na hora de publicar seria tarde.
 * Para `youtube_publish` (F5), o segredo guardado é um JSON cifrado
 * `{ clientSecret, refreshToken }` composto aqui a partir dos campos
 * do formulário; o `clientId` (não-secreto) e o @ do canal vão em
 * metadata. Nenhum dos três volta ao cliente depois de salvo.
 * Pura.
 */
export function validateBotCredentialInput(body: unknown): BotCredentialInputResult {
  const raw = (body ?? {}) as Record<string, unknown>;
  const site = typeof raw.site === "string" ? raw.site.trim() : "";
  const label = typeof raw.label === "string" ? raw.label.trim() : "";
  const username =
    typeof raw.username === "string" && raw.username.trim() ? raw.username.trim() : null;
  const secret = typeof raw.secret === "string" ? raw.secret.trim() : "";
  const purpose = BOT_CREDENTIAL_PURPOSES.find((p) => p === raw.purpose) ?? null;

  if (!site || site.length > MAX_SITE_CHARS) {
    return { ok: false, message: "Informe o site/serviço da credencial." };
  }
  if ((purpose !== "site_login" && !label) || label.length > MAX_LABEL_CHARS) {
    return { ok: false, message: "Informe um rótulo para reconhecer a credencial." };
  }
  if (username && username.length > MAX_USERNAME_CHARS) {
    return { ok: false, message: "Usuário longo demais." };
  }
  if (!purpose) {
    return { ok: false, message: "Finalidade inválida." };
  }

  const metadata: Record<string, unknown> = {};
  if (purpose === "site_login") {
    // Login de site (F4 fogo): usuário+senha vão JUNTOS no payload
    // cifrado — o usuário inteiro nunca fica em coluna/metadata em
    // claro. A origem normalizada identifica a plataforma; o servidor
    // acrescenta o hash da conta para rotação/lookup sem expor o login.
    const origin = normalizeSiteOrigin(site);
    if (!origin) {
      return { ok: false, message: "Informe o site do login (ex.: mercadolivre.com.br)." };
    }
    if (!username) {
      return { ok: false, message: "Informe o usuário/email do login." };
    }
    const password = typeof raw.secret === "string" ? raw.secret : "";
    // Método email/código (F5 fogo): código é de uso único e NUNCA é
    // guardado — o cofre guarda só o email identificado + o método,
    // para o agente saber como entrar da próxima vez.
    const method = raw.method === "email_code" ? "email_code" : "email_password";
    if (method === "email_password" && (!password.trim() || password.length > MAX_SECRET_CHARS)) {
      return { ok: false, message: "Informe a senha — ela não volta a aparecer depois de salva." };
    }
    return {
      ok: true,
      input: {
        site: origin,
        label: label || new URL(origin).hostname,
        username,
        purpose,
        secret: JSON.stringify({
          username,
          password: method === "email_password" ? password : null,
          method,
        }),
        metadata: { kind: "site_login", origin, method },
      },
    };
  }
  if (purpose === "youtube_publish") {
    const clientId = typeof raw.clientId === "string" ? raw.clientId.trim() : "";
    const clientSecret =
      typeof raw.clientSecret === "string" ? raw.clientSecret.trim() : "";
    const refreshToken =
      typeof raw.refreshToken === "string" ? raw.refreshToken.trim() : "";
    if (!clientId || clientId.length > 200) {
      return {
        ok: false,
        message: "Informe o Client ID do OAuth do Google (o roteiro da F5 mostra onde achar).",
      };
    }
    if (!clientSecret || clientSecret.length > MAX_SECRET_CHARS) {
      return {
        ok: false,
        message: "Cole o Client Secret do OAuth — ele não volta a aparecer depois de salvo.",
      };
    }
    if (!refreshToken || refreshToken.length > MAX_SECRET_CHARS) {
      return {
        ok: false,
        message:
          "Cole o refresh token do canal (gerado na autorização única do roteiro da F5) — ele não volta a aparecer depois de salvo.",
      };
    }
    metadata.clientId = clientId;
    if (username) metadata.channelHandle = username.replace(/^@/, "");
    return {
      ok: true,
      input: {
        site,
        label,
        username,
        purpose,
        secret: JSON.stringify({ clientSecret, refreshToken }),
        metadata,
      },
    };
  }

  if (!secret || secret.length > MAX_SECRET_CHARS) {
    return { ok: false, message: "Cole o segredo (token/senha) — ele não volta a aparecer depois de salvo." };
  }

  if (purpose === "instagram_publish") {
    const igUserId = typeof raw.igUserId === "string" ? raw.igUserId.trim() : "";
    if (!/^\d{5,30}$/.test(igUserId)) {
      return {
        ok: false,
        message:
          "Informe o ID numérico da conta profissional do Instagram (o roteiro da F4 mostra onde achar).",
      };
    }
    metadata.igUserId = igUserId;
    if (username) metadata.username = username.replace(/^@/, "");
  }

  return { ok: true, input: { site, label, username, purpose, secret, metadata } };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseCredential(value: unknown): BotCredentialRecord | null {
  const raw = asRecord(value);
  if (!raw) return null;
  if (typeof raw.id !== "string" || typeof raw.site !== "string" || typeof raw.label !== "string") {
    return null;
  }
  // Defesa em profundidade: se um dia o servidor vazar campo de segredo
  // no DTO, o parser descarta a linha inteira em vez de exibir.
  if ("secret" in raw || "secretEncrypted" in raw || "secret_encrypted" in raw) return null;
  const rawMetadata = asRecord(raw.metadata) ?? {};
  // Senha vazada em metadata: descarta a linha inteira.
  if ("password" in rawMetadata) return null;
  const { accountHash: _accountHash, ...safeMetadata } = rawMetadata;
  const purpose = BOT_CREDENTIAL_PURPOSES.find((p) => p === raw.purpose) ?? "generic";
  return {
    id: raw.id,
    site: raw.site,
    label: raw.label,
    usernameMasked: typeof raw.usernameMasked === "string" ? raw.usernameMasked : null,
    purpose,
    metadata: safeMetadata,
    lastUsedAt: typeof raw.lastUsedAt === "string" ? raw.lastUsedAt : null,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : "",
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
  };
}

/** Parser defensivo do GET /api/bots/store/vault. Pura. */
export function parseBotVaultBody(body: unknown): BotVaultPayload {
  const raw = asRecord(body);
  if (!raw) return { tableExists: false, credentials: [] };
  const credentials = Array.isArray(raw.credentials)
    ? raw.credentials
        .map(parseCredential)
        .filter((entry): entry is BotCredentialRecord => entry !== null)
    : [];
  return { tableExists: raw.tableExists === true, credentials };
}
