/**
 * Workspace de Navegador — estado HONESTO do provedor e listagem de sessões.
 *
 * Regra central: quando nenhum provedor está executável, o workspace diz
 * EXATAMENTE o que falta em cada provedor e não abre nada. Nenhuma tela
 * é simulada. Nomes de variáveis são públicos; VALORES nunca saem daqui.
 *
 * Seleção (decisão do Jadiel, 2026-12-13): detecção automática — o
 * provedor ativo é o que estiver detectado como executável/disponível no
 * servidor, sem prioridade fixa a um específico.
 * PLUTAO_COMPUTER_PROVIDER é só PREFERÊNCIA opcional: se o preferido não
 * estiver executável, cai para o disponível e a tela diz qual está ativo
 * e por quê. Bloqueado só quando nenhum provedor é executável.
 */
import {
  COMPUTE_PROVIDER_ENV,
  BROWSERLESS_ENV_NAMES,
  KERNEL_ENV_NAMES,
  SELF_HOSTED_ENV_NAMES,
  normalizeEnvValue,
} from "./env";

export { normalizeEnvValue } from "./env";
import type { ComputerProviderKind } from "./provider";
import { isLiveStatus, type UserSessionSummary } from "./store";

export type ProviderEnv = Record<string, string | undefined>;

export type DetectedProvider = {
  kind: ComputerProviderKind;
  /** Executável = configurado e válido na forma (não prova a chave no provedor). */
  configured: boolean;
  /** Variáveis obrigatórias ausentes (apenas NOMES). */
  missingEnvNames: string[];
  /** Variáveis presentes mas inválidas na forma (apenas NOMES). */
  invalidEnvNames: string[];
};

export type ComputerProviderStatus = {
  /** Provedor que o servidor usaria agora (fallback de exibição quando bloqueado). */
  kind: ComputerProviderKind;
  /** Provedor ativo detectado como executável; null quando nenhum é. */
  activeKind: ComputerProviderKind | null;
  /** Preferência declarada em PLUTAO_COMPUTER_PROVIDER (null = nenhuma/inválida). */
  preferredKind: ComputerProviderKind | null;
  configured: boolean;
  /** Variáveis ausentes do provedor de exibição (apenas NOMES). */
  missingEnvNames: string[];
  /** Detecção por provedor — o que a tela mostra, sem texto fixo. */
  detected: DetectedProvider[];
  /** Por que este provedor está ativo (ou por que nenhum está). */
  reason: string;
  /** Explicação honesta do bloqueio (null quando configurado). */
  message: string | null;
};

const PROVIDER_KINDS: ComputerProviderKind[] = ["kernel", "self-hosted", "browserless"];

function isProviderKind(value: string): value is ComputerProviderKind {
  return (PROVIDER_KINDS as string[]).includes(value);
}

/** Preferência opcional declarada no ambiente; inválida vira null. */
export function preferredProviderFromEnv(
  env: ProviderEnv = process.env
): ComputerProviderKind | null {
  const selected = normalizeEnvValue(env[COMPUTE_PROVIDER_ENV.name]).toLowerCase();
  return isProviderKind(selected) ? selected : null;
}

function isValidEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    return ["ws:", "wss:", "http:", "https:"].includes(url.protocol) && Boolean(url.host);
  } catch {
    return false;
  }
}

/** Detecção de executabilidade por provedor, só pela forma da configuração. */
export function detectComputerProviders(env: ProviderEnv = process.env): DetectedProvider[] {
  const kernelKey = normalizeEnvValue(env[KERNEL_ENV_NAMES.apiKey]);
  const browserlessToken = normalizeEnvValue(env[BROWSERLESS_ENV_NAMES.token]);
  const selfHostedEndpoint = normalizeEnvValue(env[SELF_HOSTED_ENV_NAMES.endpoint]);

  return [
    {
      kind: "kernel",
      configured: Boolean(kernelKey),
      missingEnvNames: kernelKey ? [] : [KERNEL_ENV_NAMES.apiKey],
      invalidEnvNames: [],
    },
    {
      kind: "self-hosted",
      configured: Boolean(selfHostedEndpoint) && isValidEndpoint(selfHostedEndpoint),
      missingEnvNames: selfHostedEndpoint ? [] : [SELF_HOSTED_ENV_NAMES.endpoint],
      invalidEnvNames:
        selfHostedEndpoint && !isValidEndpoint(selfHostedEndpoint)
          ? [SELF_HOSTED_ENV_NAMES.endpoint]
          : [],
    },
    {
      kind: "browserless",
      configured: Boolean(browserlessToken),
      missingEnvNames: browserlessToken ? [] : [BROWSERLESS_ENV_NAMES.token],
      invalidEnvNames: [],
    },
  ];
}

export type ResolvedComputerProvider = {
  /** Provedor ativo executável; null quando nenhum é executável. */
  kind: ComputerProviderKind | null;
  preferredKind: ComputerProviderKind | null;
  detected: DetectedProvider[];
  reason: string;
};

/**
 * Resolve o provedor ativo por detecção automática:
 * 1. preferência declarada E executável → ela;
 * 2. preferência declarada mas não executável → o executável disponível;
 * 3. sem preferência válida → o executável detectado;
 * 4. nenhum executável → null (bloqueado, com o que falta por provedor).
 * Entre vários executáveis sem preferência, o desempate é pela capacidade
 * de sessão (hospedado/próprio antes do legado de 2 min) — nunca por um
 * provedor fixo quando só um está disponível.
 */
export function resolveComputerProvider(
  env: ProviderEnv = process.env
): ResolvedComputerProvider {
  const detected = detectComputerProviders(env);
  const preferredKind = preferredProviderFromEnv(env);
  const executable = detected.filter((provider) => provider.configured);

  if (preferredKind && executable.some((provider) => provider.kind === preferredKind)) {
    return {
      kind: preferredKind,
      preferredKind,
      detected,
      reason: `preferência ${COMPUTE_PROVIDER_ENV.name}=${preferredKind} e ele está detectado como executável no servidor`,
    };
  }
  if (executable.length > 0) {
    const chosen = executable[0];
    return {
      kind: chosen.kind,
      preferredKind,
      detected,
      reason: preferredKind
        ? `preferência ${preferredKind} não está executável no servidor; ${chosen.kind} foi detectado como executável e assumiu automaticamente`
        : `${chosen.kind} detectado automaticamente como executável no servidor (sem preferência declarada)`,
    };
  }
  return {
    kind: null,
    preferredKind,
    detected,
    reason: "nenhum provedor de navegador detectado como executável no servidor",
  };
}

/**
 * Provedor que o servidor usaria agora. Quando nenhum é executável, devolve
 * a preferência declarada (ou o legado) só para nomear o bloqueio — nada
 * abre sem configuração (fail-closed no sessionManager).
 */
export function providerKindFromEnv(env: ProviderEnv = process.env): ComputerProviderKind {
  const resolved = resolveComputerProvider(env);
  return resolved.kind ?? resolved.preferredKind ?? COMPUTE_PROVIDER_ENV.fallback;
}

/** Nomes das variáveis obrigatórias ainda ausentes para um provedor. */
export function missingProviderEnvNames(
  kind: ComputerProviderKind,
  env: ProviderEnv = process.env
): string[] {
  return detectComputerProviders(env).find((provider) => provider.kind === kind)
    ?.missingEnvNames ?? [];
}

export function describeComputerProviderStatus(
  env: ProviderEnv = process.env
): ComputerProviderStatus {
  const resolved = resolveComputerProvider(env);
  const kind = resolved.kind ?? resolved.preferredKind ?? COMPUTE_PROVIDER_ENV.fallback;
  const configured = resolved.kind !== null;
  return {
    kind,
    activeKind: resolved.kind,
    preferredKind: resolved.preferredKind,
    configured,
    missingEnvNames: configured ? [] : missingProviderEnvNames(kind, env),
    detected: resolved.detected,
    reason: resolved.reason,
    message: configured
      ? null
      : "Nenhum provedor de navegador está executável no servidor — a chave nunca é digitada nesta tela; ela mora só nas variáveis de ambiente da Vercel (Production) e exige redeploy para o servidor ler.",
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
