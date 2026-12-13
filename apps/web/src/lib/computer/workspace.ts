/**
 * Workspace de Navegador — estado HONESTO do provedor e listagem de sessões.
 *
 * Regra central: quando o provedor não está configurado, o workspace diz
 * EXATAMENTE qual variável de ambiente falta e não abre nada. Nenhuma tela
 * é simulada. Nomes de variáveis são públicos; VALORES nunca saem daqui.
 */
import { COMPUTE_PROVIDER_ENV, BROWSERLESS_ENV_NAMES, KERNEL_ENV_NAMES, SELF_HOSTED_ENV_NAMES } from "./env";
import type { ComputerProviderKind } from "./provider";
import { isLiveStatus, type UserSessionSummary } from "./store";

export type ProviderEnv = Record<string, string | undefined>;

export type ComputerProviderStatus = {
  kind: ComputerProviderKind;
  configured: boolean;
  /** Variáveis de ambiente ausentes (apenas NOMES). */
  missingEnvNames: string[];
  /** Explicação honesta do bloqueio (null quando configurado). */
  message: string | null;
};

export function providerKindFromEnv(env: ProviderEnv = process.env): ComputerProviderKind {
  const selected = (env[COMPUTE_PROVIDER_ENV.name] ?? "").trim().toLowerCase();
  if (selected === "self-hosted") return "self-hosted";
  if (selected === "kernel") return "kernel";
  if (selected === "browserless") return "browserless";
  // Sem seleção explícita: Kernel (recomendado) quando a chave existe;
  // senão o legado Browserless, para não quebrar quem já configurou.
  return (env[KERNEL_ENV_NAMES.apiKey] ?? "").trim() ? "kernel" : COMPUTE_PROVIDER_ENV.fallback;
}

/** Nomes das variáveis obrigatórias ainda ausentes para o provedor ativo. */
export function missingProviderEnvNames(
  kind: ComputerProviderKind,
  env: ProviderEnv = process.env
): string[] {
  if (kind === "self-hosted") {
    const endpoint = (env[SELF_HOSTED_ENV_NAMES.endpoint] ?? "").trim();
    return endpoint ? [] : [SELF_HOSTED_ENV_NAMES.endpoint];
  }
  if (kind === "kernel") {
    const apiKey = (env[KERNEL_ENV_NAMES.apiKey] ?? "").trim();
    return apiKey ? [] : [KERNEL_ENV_NAMES.apiKey];
  }
  const token = (env[BROWSERLESS_ENV_NAMES.token] ?? "").trim();
  return token ? [] : [BROWSERLESS_ENV_NAMES.token];
}

export function describeComputerProviderStatus(
  env: ProviderEnv = process.env
): ComputerProviderStatus {
  const kind = providerKindFromEnv(env);
  const missingEnvNames = missingProviderEnvNames(kind, env);
  const configured = missingEnvNames.length === 0;
  return {
    kind,
    configured,
    missingEnvNames,
    message: configured
      ? null
      : kind === "self-hosted"
        ? "Provedor self-hosted selecionado, mas o endpoint do navegador próprio não está configurado no servidor."
        : kind === "kernel"
          ? "O navegador hospedado recomendado (Kernel) exige a chave configurada no servidor — ela não é digitada nesta tela."
          : "O navegador remoto exige o token do provedor configurado no servidor.",
  };
}

export type WorkspaceSessions = {
  live: UserSessionSummary[];
  recent: UserSessionSummary[];
};

/** Separa sessões vivas (em uso) do histórico recente. */
export function splitWorkspaceSessions(
  sessions: UserSessionSummary[],
  historyLimit = 10
): WorkspaceSessions {
  const live: UserSessionSummary[] = [];
  const recent: UserSessionSummary[] = [];
  for (const session of sessions) {
    if (session.closedAt === null && isLiveStatus(session.status)) {
      live.push(session);
    } else if (recent.length < historyLimit) {
      recent.push(session);
    }
  }
  return { live, recent };
}

/** Rótulos de status usados pela UI do workspace (mesma semântica do store). */
export const WORKSPACE_STATUS_LABELS: Record<string, string> = {
  creating: "conectando",
  ready: "pronta",
  reconnecting: "reconectando",
  closed: "encerrada",
  expired: "expirada",
  error: "erro",
};
