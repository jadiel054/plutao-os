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
 *   POST   https://api.onkernel.com/browsers   { headless, timeout_seconds, name }
 *     → { session_id, cdp_ws_url, browser_live_view_url }
 *   GET    https://api.onkernel.com/browsers/{id_ou_nome} → mesmo payload
 *   DELETE https://api.onkernel.com/browsers/{session_id}
 *
 * O browser nasce NOMEADO com o id durável da sessão do Plutão
 * (`computer_sessions.id`). É o que permite a outra instância serverless
 * RECONECTAR no MESMO browser (GET pelo nome devolve uma cdp_ws_url nova)
 * em vez de criar um browser novo a cada troca de instância e vazar o
 * anterior em standby — standby conta na concorrência do Free (5) por
 * toda a janela de inatividade, e era assim que as tentativas de ver a
 * tela esgotavam os slots e a sessão caía sem quadro (reteste
 * 2026-12-15). Nenhuma URL com credencial é persistida: o nome é o id
 * público da sessão e a URL é buscada de novo, autenticada, a cada uso.
 * Live view do Kernel só existe headful (8× o custo) — não é o caminho
 * da tela aqui; a tela é captura real via CDP (ver browserless.ts).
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
export const KERNEL_NAME_CONFLICT_DETAIL = "KERNEL_NAME_CONFLICT";

function parseKernelBrowser(data: unknown): KernelBrowser | null {
  const record = data as {
    session_id?: unknown;
    cdp_ws_url?: unknown;
    deleted_at?: unknown;
  } | null;
  if (record?.deleted_at) return null;
  const sessionId = typeof record?.session_id === "string" ? record.session_id : "";
  const cdpWsUrl = typeof record?.cdp_ws_url === "string" ? record.cdp_ws_url : "";
  if (!sessionId || !cdpWsUrl.startsWith("wss://")) return null;
  return { sessionId, cdpWsUrl };
}

export async function createKernelBrowser(
  config: KernelConfig,
  fetchImpl: FetchLike = fetch,
  name?: string
): Promise<KernelBrowser> {
  let response: Response;
  try {
    response = await fetchImpl(`${KERNEL_API_BASE}/browsers`, {
      method: "POST",
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        headless: true,
        timeout_seconds: KERNEL_IDLE_TIMEOUT_SECONDS,
        ...(name ? { name } : {}),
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
  if (response.status === 409 && name) {
    // Outra instância criou o browser nomeado primeiro — quem chama
    // recupera o existente pelo nome em vez de vazar um segundo browser.
    throw new ComputerProviderError(
      "PROVIDER_UNAVAILABLE",
      "Kernel já tem um navegador com este nome.",
      KERNEL_NAME_CONFLICT_DETAIL
    );
  }
  if (!response.ok) {
    throw new ComputerProviderError(
      "PROVIDER_UNAVAILABLE",
      `Kernel respondeu ${response.status} ao criar o navegador.`
    );
  }
  const browser = parseKernelBrowser(await response.json().catch(() => null));
  if (!browser) {
    throw new ComputerProviderError(
      "PROVIDER_UNAVAILABLE",
      "Kernel respondeu sem a URL de conexão do navegador."
    );
  }
  return browser;
}

/**
 * Recupera um browser existente pelo id OU pelo nome (GET autenticado
 * devolve cdp_ws_url nova). `null` = não existe (ou já foi deletado) —
 * quem chama cria. Erro de rede/autorização NÃO vira null: fingir que o
 * browser sumiu criaria um segundo browser e vazaria o primeiro.
 */
export async function getKernelBrowser(
  config: KernelConfig,
  idOrName: string,
  fetchImpl: FetchLike = fetch
): Promise<KernelBrowser | null> {
  let response: Response;
  try {
    response = await fetchImpl(
      `${KERNEL_API_BASE}/browsers/${encodeURIComponent(idOrName)}`,
      { headers: { Authorization: `Bearer ${config.apiKey}` }, signal: AbortSignal.timeout(10_000) }
    );
  } catch {
    throw new ComputerProviderError(
      "PROVIDER_UNAVAILABLE",
      "Não foi possível falar com o Kernel para recuperar o navegador."
    );
  }
  if (response.status === 404) return null;
  if (response.status === 401 || response.status === 403) {
    throw new ComputerProviderError(
      "NOT_AUTHORIZED",
      "O Kernel recusou a chave configurada (KERNEL_API_KEY). Confira a chave no painel do Kernel e na Vercel."
    );
  }
  if (!response.ok) {
    throw new ComputerProviderError(
      "PROVIDER_UNAVAILABLE",
      `Kernel respondeu ${response.status} ao recuperar o navegador.`
    );
  }
  return parseKernelBrowser(await response.json().catch(() => null));
}

/**
 * Browser da sessão durável: recupera o nomeado se ele ainda vive no
 * Kernel (mesma página, mesmo login), senão cria nomeado. `preExisting`
 * diz se o browser já existia — falha de conexão não deve deletar um
 * browser que outra tentativa ainda pode recuperar.
 */
export async function resolveKernelBrowser(
  config: KernelConfig,
  name: string,
  fetchImpl: FetchLike = fetch
): Promise<{ browser: KernelBrowser; preExisting: boolean }> {
  const existing = await getKernelBrowser(config, name, fetchImpl);
  if (existing) return { browser: existing, preExisting: true };
  try {
    return { browser: await createKernelBrowser(config, fetchImpl, name), preExisting: false };
  } catch (error) {
    if (
      error instanceof ComputerProviderError &&
      error.detail === KERNEL_NAME_CONFLICT_DETAIL
    ) {
      const raced = await getKernelBrowser(config, name, fetchImpl);
      if (raced) return { browser: raced, preExisting: true };
    }
    throw error;
  }
}

/** Libera o browser remoto. Best-effort: falha aqui não derruba o fechar. */
export async function deleteKernelBrowser(
  config: KernelConfig,
  sessionId: string,
  fetchImpl: FetchLike = fetch
): Promise<void> {
  await fetchImpl(`${KERNEL_API_BASE}/browsers/${encodeURIComponent(sessionId)}`, {
    method: "DELETE",
    signal: AbortSignal.timeout(10_000),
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
    createSession: ({ conversationId, userId, sessionId, attachOnly }) => {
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
          // Nomeado pelo id durável: re-attach de outra instância
          // reconecta no MESMO browser em vez de criar (e vazar) outro.
          const { browser, preExisting } = sessionId
            ? await resolveKernelBrowser(config, sessionId, fetchImpl)
            : {
                browser: await createKernelBrowser(config, fetchImpl),
                preExisting: false,
              };
          return {
            url: browser.cdpWsUrl,
            preExisting,
            dispose: () => deleteKernelBrowser(config, browser.sessionId, fetchImpl),
          };
        },
      }).createSession({ conversationId, userId, sessionId, attachOnly });
    },
  };
}
