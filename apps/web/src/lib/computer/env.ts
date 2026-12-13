/**
 * Fases 1+4 — variáveis de ambiente do Computador do Plutão (apenas NOMES
 * aqui: valores vivem apenas no servidor; nunca imprimir valores).
 */
export const COMPUTE_PROVIDER_ENV = {
  name: "PLUTAO_COMPUTER_PROVIDER",
  fallback: "browserless",
} as const;

export const BROWSERLESS_ENV_NAMES = {
  token: "BROWSERLESS_API_TOKEN",
  endpoint: "BROWSERLESS_ENDPOINT",
  maxSessionMs: "BROWSERLESS_MAX_SESSION_MS",
  monthlyUnits: "PLUTAO_COMPUTER_MONTHLY_UNITS",
} as const;

export const KERNEL_ENV_NAMES = {
  apiKey: "KERNEL_API_KEY",
  maxSessionMs: "KERNEL_MAX_SESSION_MS",
} as const;

export const SELF_HOSTED_ENV_NAMES = {
  endpoint: "SELF_HOSTED_COMPUTER_ENDPOINT",
  token: "SELF_HOSTED_COMPUTER_TOKEN",
  maxSessionMs: "SELF_HOSTED_MAX_SESSION_MS",
} as const;

/** Nomes para mensagem/auditoria — os valores NUNCA saem do servidor. */
export const COMPUTER_ENV_NAMES = {
  provider: COMPUTE_PROVIDER_ENV.name,
  kernel: KERNEL_ENV_NAMES,
  browserless: BROWSERLESS_ENV_NAMES,
  selfHosted: SELF_HOSTED_ENV_NAMES,
} as const;

/**
 * Normaliza valor colado no painel da Vercel pelo celular: espaços nas
 * pontas e um par de aspas envolventes ("kernel" / 'kernel') não podem
 * fazer a detecção enxergar outra coisa. Não altera o miolo do valor.
 */
export function normalizeEnvValue(raw: string | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}
