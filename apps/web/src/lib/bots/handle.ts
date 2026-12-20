/**
 * Endereço interno corporativo do bot (0037).
 *
 * Identidade lógica no domínio do Plutão — NUNCA um e-mail externo real:
 *   `operadora-de-campanhas.plutao.internal`
 *
 * É derivado do nome do bot, normalizado (slug), único por usuário
 * (índice `agents_user_handle_uidx`) e persistido no perfil.
 */

export const BOT_HANDLE_DOMAIN = "plutao.internal";
export const BOT_HANDLE_MAX_LENGTH = 120;

/** Slug estável: minúsculas, sem acentos, hífens entre palavras. */
export function slugifyHandlePart(input: string): string {
  const base = input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base.slice(0, 60).replace(/-+$/g, "");
}

/**
 * Endereço proposto para o nome. `suffix` desambigua colisões
 * (ex.: "campanhas-2"). Determinístico: mesmo nome → mesmo resultado.
 */
export function botHandleFromName(name: string, suffix?: number): string {
  const slug = slugifyHandlePart(name) || "bot";
  const local = suffix && suffix > 0 ? `${slug}-${suffix}` : slug;
  return `${local}.${BOT_HANDLE_DOMAIN}`.slice(0, BOT_HANDLE_MAX_LENGTH);
}

/**
 * Gera handle único entre os existentes do usuário.
 * `existingHandles` são os handles já ocupados (lowercase).
 */
export function allocateBotHandle(name: string, existingHandles: readonly string[]): string {
  const taken = new Set(existingHandles.map((h) => h.toLowerCase()));
  let candidate = botHandleFromName(name);
  let suffix = 0;
  while (taken.has(candidate)) {
    suffix += 1;
    candidate = botHandleFromName(name, suffix);
  }
  return candidate;
}

/** Valida um handle recebido do cliente (edição manual é permitida, mas confinada). */
export function isValidBotHandle(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const handle = value.trim().toLowerCase();
  if (!handle || handle.length > BOT_HANDLE_MAX_LENGTH) return false;
  if (!handle.endsWith(`.${BOT_HANDLE_DOMAIN}`)) return false;
  const local = handle.slice(0, -(BOT_HANDLE_DOMAIN.length + 1));
  return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(local);
}

export const BOT_AUTONOMY_LEVELS = ["standard", "supervised", "autonomous"] as const;
export type BotAutonomyLevel = (typeof BOT_AUTONOMY_LEVELS)[number];

export function isBotAutonomyLevel(value: unknown): value is BotAutonomyLevel {
  return typeof value === "string" && (BOT_AUTONOMY_LEVELS as readonly string[]).includes(value);
}

/**
 * Handle para EXIBIÇÃO: só a parte limpa com @, sem o domínio interno
 * (`@bot-loja`, nunca `bot-loja.plutao.internal` na tela — bateria D).
 * O valor persistido continua o endereço interno completo.
 */
export function displayBotHandle(handle: string | null | undefined): string | null {
  const raw = (handle ?? "").trim().toLowerCase();
  if (!raw) return null;
  const local = raw
    .replace(new RegExp(`\\.${BOT_HANDLE_DOMAIN.replace(".", "\\.")}$`), "")
    .replace(/\.[a-z0-9-]+\.internal$/, "")
    .replace(/\.internal$/, "")
    .replace(/^@/, "");
  return local ? `@${local}` : null;
}
