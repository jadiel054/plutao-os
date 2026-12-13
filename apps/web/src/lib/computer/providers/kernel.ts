/**
 * Navegador hospedado do bot — Kernel Free (recomendado, dez/2026).
 *
 * Por que Kernel: crédito de US$ 5/mês recorrente, sessão longa (timeout de
 * inatividade configurável até 72 h, standby sem cobrança), live view e
 * perfil persistente. Headless custa ~US$ 0,06/h (≈83 h/mês no crédito);
 * headful custa 8× (~10 h) — por isso o padrão aqui é HEADLESS sempre.
 * O Browserless Free (sessão máxima de 2 min) vira legado; o Anchor Free
 * fica como reserva documentada (docs/NAVEGADOR_KERNEL_ROTEIRO.md). As
 * rodadas agendadas do Bot Loja seguem no GitHub Actions, sem chave.
 *
 * Integração pela API oficial (sem SDK novo):
 *   POST   https://api.onkernel.com/browsers   { headless, timeout_seconds }
 *     → { session_id, cdp_ws_url, browser_live_view_url }
 *   DELETE https://api.onkernel.com/browsers/{session_id}
 * A URL CDP devolvida carrega credencial efêmera: vive só em memória,
 * nunca é persistida, logada ou enviada ao cliente (mesmo contrato do
 * adaptador Browserless, cuja sessão CDP é reusada aqui).
 *
 * HONESTIDADE: sem a chave real do dono (KERNEL_API_KEY na Vercel) nada
 * abre — provedor não configurado, fail-closed. A prova de sessão real só
 * fecha quando ele criar a conta e uma sessão abrir de verdade.
 */
import { ComputerProviderError, type ComputerProvider } from "../provider";
import { createBrowserlessProvider } from "./browserless";
import { normalizeEnvValue } from "../env";

export const KERNEL_API_BASE = "https://api.onkernel.com";

/** Sessão local padrão: 30 min de uso contínuo (lease do Plutão). */
export const KERNEL_DEFAULT_MAX_SESSION_MS = 30 * 60 * 1000;
/** Teto local de segurança, mesmo se o ambiente pedir mais. */
export const KERNEL_MAX_SESSION_MS_CAP = 2 * 60 * 60 * 1000;
/**
 * Inatividade no Kernel antes de encerrar o browser remoto. A sessão do
 * Plutão renova por atividade; se o processo morrer sem DELETE, o browser
 * remoto se encerra sozinho depois desta janela em vez de ficar aberto.
 */
export const KERNEL_IDLE_TIMEOUT_SECONDS = 300;
/**
 * Orçamento mensal estimado em unidades de 30 s: US$ 5 de crédito a
 * ~US$ 0,06/h headless ≈ 83 h ≈ 9.960 unidades. É estimativa para o
 * medidor do painel — a cobrança real é do Kernel, por segundo ativo.
 */
export const KERNEL_MONTHLY_BUDGET_UNITS = 9960;

export type KernelConfig = {
  apiKey: string;
  maxSessionMs: number;
};

export function readKernelConfig(
  env: Record<string, string | undefined> = process.env
): KernelConfig | null {
  const apiKey = normalizeEnvValue(env.KERNEL_API_KEY);
  if (!apiKey) return null;
  const parsed = Number((env.KERNEL_MAX_SESSION_MS ?? "").trim());
  const requested =
    Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : KERNEL_DEFAULT_MAX_SESSION_MS;
  return {
    apiKey,
    maxSessionMs: Math.min(KERNEL_MAX_SESSION_MS_CAP, Math.max(10_000, requested)),
  };
}

export type KernelBrowser = {
  sessionId: string;
  cdpWsUrl: string;
};

type FetchLike = typeof fetch;

/**
 * Cria um browser headless no Kernel e devolve a URL CDP efêmera.
 * Erros viram ComputerProviderError sem vazar a chave nem a URL.
 */
export async function createKernelBrowser(
  config: KernelConfig,
  fetchImpl: FetchLike = fetch
): Promise<KernelBrowser> {
  let response: Response;
  try {
    response = await fetchImpl(`${KERNEL_API_BASE}/browsers`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        headless: true,
        timeout_seconds: KERNEL_IDLE_TIMEOUT_SECONDS,
      }),
    });
  } catch {
    throw new ComputerProviderError(
      "PROVIDER_UNAVAILABLE",
      "Não foi possível falar com o Kernel para abrir o navegador."
    );
  }
  if (response.status === 401 || response.status === 403) {
    throw new ComputerProviderError(
      "NOT_AUTHORIZED",
      "O Kernel recusou a chave configurada (KERNEL_API_KEY). Confira a chave no painel do Kernel e na Vercel."
    );
  }
  if (response.status === 429) {
    throw new ComputerProviderError(
      "QUOTA_EXHAUSTED",
      "Kernel recusou nova sessão (limite de sessões simultâneas ou crédito do mês esgotado)."
    );
  }
  if (!response.ok) {
    throw new ComputerProviderError(
      "PROVIDER_UNAVAILABLE",
      `Kernel respondeu ${response.status} ao criar o navegador.`
    );
  }
  const data = (await response.json().catch(() => null)) as {
    session_id?: unknown;
    cdp_ws_url?: unknown;
  } | null;
  const sessionId = typeof data?.session_id === "string" ? data.session_id : "";
  const cdpWsUrl = typeof data?.cdp_ws_url === "string" ? data.cdp_ws_url : "";
  if (!sessionId || !cdpWsUrl.startsWith("wss://")) {
    throw new ComputerProviderError(
      "PROVIDER_UNAVAILABLE",
      "Kernel respondeu sem a URL de conexão do navegador."
    );
  }
  return { sessionId, cdpWsUrl };
}

/** Libera o browser remoto. Best-effort: falha aqui não derruba o fechar. */
export async function deleteKernelBrowser(
  config: KernelConfig,
  sessionId: string,
  fetchImpl: FetchLike = fetch
): Promise<void> {
  await fetchImpl(`${KERNEL_API_BASE}/browsers/${encodeURIComponent(sessionId)}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${config.apiKey}` },
  }).catch(() => undefined);
}

export function createKernelProvider(
  config: KernelConfig,
  fetchImpl: FetchLike = fetch
): ComputerProvider {
  return {
    kind: "kernel",
    isConfigured: () => Boolean(config.apiKey),
    limits: () => ({
      maxSessionMs: config.maxSessionMs,
      maxConcurrentSessions: 1,
      monthlyBudgetUnits: KERNEL_MONTHLY_BUDGET_UNITS,
      notes: [
        "Kernel Free: US$ 5 de crédito/mês; headless ≈83 h/mês (headful custa 8× — o Plutão abre sempre headless)",
        "Sessão longa com standby: esperando aprovação não queima crédito como sessão ativa",
        "Sem a chave (KERNEL_API_KEY na Vercel) nada abre; as rodadas do Bot Loja no GitHub Actions não precisam de chave",
      ],
    }),
    createSession: ({ conversationId, userId, sessionId }) => {
      if (!config.apiKey) {
        return Promise.reject(
          new ComputerProviderError(
            "PROVIDER_UNCONFIGURED",
            "Navegador Kernel não configurado (KERNEL_API_KEY ausente no servidor)."
          )
        );
      }
      // Mesma sessão CDP do adaptador Browserless (tela, input, egress
      // guard); o que muda é como a URL CDP nasce e morre.
      return createBrowserlessProvider({
        token: "",
        endpoint: "",
        maxSessionMs: config.maxSessionMs,
        monthlyBudgetUnits: KERNEL_MONTHLY_BUDGET_UNITS,
        providerKind: "kernel",
        resolveCdpEndpoint: async () => {
          const browser = await createKernelBrowser(config, fetchImpl);
          return {
            url: browser.cdpWsUrl,
            dispose: () => deleteKernelBrowser(config, browser.sessionId, fetchImpl),
          };
        },
      }).createSession({ conversationId, userId, sessionId });
    },
  };
}
