/**
 * Guard fail-closed para E2E / staging — nunca produção por padrão.
 *
 * Contexto (Frente C, 2026-12-27): o workflow E2E autenticado tinha
 * `base_url` com default para produção e o spec pulava em silêncio sem
 * credencial (verde sem prova). Este guard inverte isso:
 *
 * - alvo ausente/inválido = erro nomeado, nunca fallback;
 * - host de produção conhecido = recusado sempre;
 * - alvo remoto exige confirmação explícita de staging
 *   (`PLUTAO_E2E_STAGING_CONFIRM=staging-nao-producao`);
 * - banco de staging exige a mesma confirmação, recusa URL pooled e
 *   recusa qualquer URL igual (host+banco) a uma URL de produção
 *   informada para comparação.
 *
 * Limite honesto: um host Neon de branch é indistinguível do host de
 * produção pelo nome. Por isso a confirmação explícita + a comparação
 * com a URL de produção (quando fornecida) são a trava — não existe
 * detecção mágica de "isto é staging".
 */

export const PRODUCTION_HOSTS = ["plutao-os.vercel.app"] as const;

export const STAGING_CONFIRM_VALUE = "staging-nao-producao";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function fail(code: string, detail: string): never {
  throw new Error(`${code}: ${detail}`);
}

export function assertStagingBaseUrl(
  raw: string | null | undefined,
  opts: { confirm?: string | null; productionBaseUrl?: string | null } = {},
): URL {
  if (!raw || !raw.trim()) {
    fail(
      "E2E_BASE_URL_MISSING",
      "informe explicitamente a URL de staging; não há default (nunca produção).",
    );
  }
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    fail("E2E_BASE_URL_INVALID", "E2E_BASE_URL não é uma URL válida.");
  }
  if (url.username || url.password) {
    fail("E2E_BASE_URL_INVALID", "E2E_BASE_URL não pode conter credencial embutida.");
  }
  const host = url.hostname.toLowerCase();
  if ((PRODUCTION_HOSTS as readonly string[]).includes(host)) {
    fail(
      "E2E_TARGET_IS_PRODUCTION",
      `host ${host} é produção; E2E autenticado só roda em staging/local.`,
    );
  }
  if (opts.productionBaseUrl) {
    try {
      const prod = new URL(opts.productionBaseUrl);
      if (prod.hostname.toLowerCase() === host) {
        fail(
          "E2E_TARGET_IS_PRODUCTION",
          "E2E_BASE_URL tem o mesmo host da URL de produção informada.",
        );
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("E2E_TARGET")) throw err;
      // URL de produção malformada não libera nada: o resto do guard segue.
    }
  }
  const isLocal = LOCAL_HOSTS.has(host);
  if (!isLocal && url.protocol !== "https:") {
    fail("E2E_BASE_URL_INVALID", "alvo remoto de staging exige https.");
  }
  if (isLocal && url.protocol !== "http:" && url.protocol !== "https:") {
    fail("E2E_BASE_URL_INVALID", "alvo local exige http/https.");
  }
  if (!isLocal && opts.confirm !== STAGING_CONFIRM_VALUE) {
    fail(
      "E2E_STAGING_NOT_CONFIRMED",
      `alvo remoto exige PLUTAO_E2E_STAGING_CONFIRM=${STAGING_CONFIRM_VALUE} (declaração explícita de que não é produção).`,
    );
  }
  return url;
}

function parseDbUrl(raw: string, code: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    fail(code, "URL de banco inválida.");
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    fail(code, "URL de banco precisa ser postgres:// ou postgresql://.");
  }
  return url;
}

export function assertStagingDatabaseUrl(
  raw: string | null | undefined,
  opts: {
    confirm?: string | null;
    productionUrls?: Array<string | null | undefined>;
  } = {},
): URL {
  if (!raw || !raw.trim()) {
    fail(
      "STAGING_DATABASE_URL_MISSING",
      "informe explicitamente o banco de staging; não há default.",
    );
  }
  const url = parseDbUrl(raw, "STAGING_DATABASE_URL_INVALID");
  const host = url.hostname.toLowerCase();
  if (host.includes("-pooler")) {
    fail(
      "STAGING_DATABASE_URL_POOLED",
      "use a URL direta (sem -pooler) para migrations/verificação em staging.",
    );
  }
  for (const prodRaw of opts.productionUrls ?? []) {
    if (!prodRaw || !prodRaw.trim()) continue;
    const prod = parseDbUrl(prodRaw, "PRODUCTION_DATABASE_URL_INVALID");
    if (
      prod.hostname.toLowerCase() === host &&
      prod.pathname === url.pathname
    ) {
      fail(
        "STAGING_TARGET_IS_PRODUCTION",
        "banco de staging é o mesmo host+banco da URL de produção informada.",
      );
    }
  }
  const isLocal = LOCAL_HOSTS.has(host);
  if (!isLocal && opts.confirm !== STAGING_CONFIRM_VALUE) {
    fail(
      "STAGING_NOT_CONFIRMED",
      `banco remoto exige PLUTAO_STAGING_CONFIRM=${STAGING_CONFIRM_VALUE} (declaração explícita de que não é produção).`,
    );
  }
  return url;
}

/**
 * Lê o ambiente do E2E autenticado de staging ou falha nomeando o que
 * falta (só nomes de variáveis, nunca valores). Sem skip silencioso:
 * quem chamou o E2E quer prova; ausência de credencial é falha.
 */
export function requireStagingE2EEnv(
  env: Record<string, string | undefined> = process.env,
): { baseUrl: URL; email: string; password: string } {
  const missing = ["E2E_BASE_URL", "E2E_EMAIL", "E2E_PASSWORD"].filter(
    (name) => !env[name] || !env[name]!.trim(),
  );
  if (missing.length > 0) {
    fail(
      "E2E_ENV_MISSING",
      `variáveis ausentes: ${missing.join(", ")} (sem skip silencioso).`,
    );
  }
  const baseUrl = assertStagingBaseUrl(env.E2E_BASE_URL, {
    confirm: env.PLUTAO_E2E_STAGING_CONFIRM,
    productionBaseUrl: env.PLUTAO_PRODUCTION_BASE_URL,
  });
  return { baseUrl, email: env.E2E_EMAIL!.trim(), password: env.E2E_PASSWORD! };
}
