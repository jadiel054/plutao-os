/**
 * Executor local de navegador para o worker do Plutão (e2-micro / VPS).
 *
 * O runtime do Plutão até aqui só PLANEJAVA ações de browser
 * (`planBrowserAction` em browser.ts): não havia backend que executasse
 * navigate/extract/screenshot de verdade em produção. Este módulo é o
 * backend mínimo funcional para o Bot Loja v1:
 *
 *  - Playwright (`playwright-core`) com import DINÂMICO — o mesmo padrão do
 *    fix PR #226: o `browsers.json` nunca é carregado no import do módulo,
 *    então nada quebra no serverless da Vercel por importar esta lib.
 *  - Chromium local via `PLAYWRIGHT_CHROMIUM_PATH` (no e2-micro: chromium
 *    instalado via apt ou `npx playwright install chromium`) — 1 navegador
 *    por vez, como cabe no free.
 *  - Perfil PERSISTENTE via `chromium.launchPersistentContext`
 *    (`PLUTAO_BROWSER_PROFILE_DIR`): cookies/login sobrevivem entre runs do
 *    bot, sem re-autenticar a cada execução — MAS SÓ NO MESMO HOST. No
 *    GitHub Actions o perfil é fresco a cada execução (ver
 *    M2_PERSISTENT_COMPUTER_FREE.md). Por isso existe o modo sessão (M2):
 *    com `session: { scope }`, o `storageState` é restaurado do Neon
 *    (cifrado) num contexto efêmero e persistido ao fim — é o que sobrevive
 *    entre execuções do runner.
 *  - Só executa ações read-only (navigate/extract/screenshot/wait) e SOMENTE
 *    as aprovadas por `planBrowserAction` (URL validada contra SSRF, limite
 *    de 20 passos). Não existe ação de escrita neste executor: clicar,
 *    digitar ou submeter formulário exige approval gate + implementação
 *    futura — nunca acontece por acidente.
 *
 * NÃO é para o serverless da Vercel: lá não há binário Chromium nem disco
 * persistente. O executor só fica `enabled` quando
 * `PLUTAO_BROWSER_LOCAL=true` ou `PLAYWRIGHT_CHROMIUM_PATH` está definido
 * (ver `browserCapabilityStatus` em browser.ts).
 */

import os from "node:os";
import path from "node:path";
import { isForbiddenNavigateUrl } from "@/lib/computer/urlGuard";
import { BROWSER_MAX_STEPS, planBrowserAction, type BrowserAction } from "./browser";
import {
  BrowserSessionStateError,
  loadBrowserSessionState,
  saveBrowserSessionState,
  type BrowserStorageState,
} from "@/lib/computer/browserSessionState";
import type { BrowserContext, BrowserContextOptions, Page } from "playwright-core";

export type BrowserStepResult = {
  action: BrowserAction;
  ok: boolean;
  /** Texto extraído (extract) ou título da página após navigate. */
  text?: string;
  /** URL final da página após o navigate (após redirects e a espera best-effort). */
  url?: string;
  /** Screenshot em base64 (screenshot): PNG por padrão, JPEG se pedido. */
  screenshotBase64?: string;
  error?: string;
};

/**
 * Opções de contexto "parecidas com humano" (sem novas deps).
 *
 * Evidência (run #11, 2026-12-09): o edge do ML detecta o tráfego de bot
 * e responde 302 para a parede de verificação
 * (`/captcha/wall/web-risk-verification`, header `x-is-search-bot: true`).
 * Antes desta fatia o executor lançava o Chromium sem nenhuma
 * personalização (sem userAgent, viewport, locale ou timezone), o que
 * facilita a detecção. Estas opções aproximam o navegador do runner
 * (Ubuntu) de um Chrome real em Linux — não garantem passar pela parede
 * (ver M2_PERSISTENT_COMPUTER_FREE.md §3d).
 */
export const HUMAN_LIKE_CONTEXT_OPTIONS: BrowserContextOptions = {
  userAgent:
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  viewport: { width: 1280, height: 720 },
  locale: "pt-BR",
  timezoneId: "America/Sao_Paulo",
  extraHTTPHeaders: { "Accept-Language": "pt-BR,pt;q=0.9" },
};

export type LocalBrowserConfig = {
  enabled: boolean;
  executablePath?: string;
  profileDir: string;
};

export function getLocalBrowserConfig(): LocalBrowserConfig {
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH?.trim() || undefined;
  const enabled =
    process.env.PLUTAO_BROWSER_LOCAL === "true" || Boolean(executablePath);
  return {
    enabled,
    executablePath,
    profileDir:
      process.env.PLUTAO_BROWSER_PROFILE_DIR?.trim() ||
      path.join(os.tmpdir(), "plutao-browser-profile"),
  };
}

/**
 * Escopo do estado durável da sessão (ver browserSessionState.ts).
 */
export type BrowserSessionOptions = {
  scope: string;
};

/**
 * O que aconteceu com o estado da sessão nesta execução — sempre visível no
 * retorno quando `session` foi pedido: nunca silencioso.
 */
export type BrowserSessionStateResult = {
  /** Um estado salvo foi restaurado no contexto desta execução. */
  restored: boolean;
  /** O estado ao fim da execução foi persistido no Neon. */
  persisted: boolean;
  /** Falha ao carregar (ex.: BROWSER_STATE_CORRUPT) — segue com navegador fresco. */
  loadError?: string;
  /** Falha ao persistir (ex.: BROWSER_STATE_ENCRYPTION_UNAVAILABLE) — a coleta não é invalidada por isso. */
  persistError?: string;
};

export type BrowserExecutionOptions = {
  config?: LocalBrowserConfig;
  navigationTimeoutMs?: number;
  /**
   * Modo sessão (M2, caminho gratuito): quando presente, o executor restaura
   * o `storageState` do escopo no Neon (cifrado) e persiste o estado ao fim
   * da execução — em vez do perfil persistente no disco do runner, que é
   * fresco a cada execução do GitHub Actions. Sem `session`, o comportamento
   * é o anterior (perfil persistente no disco).
   */
  session?: BrowserSessionOptions;
};

export type BrowserExecutionResult = {
  results: BrowserStepResult[];
  ok: boolean;
  /** Só quando `session` foi pedido. */
  sessionState?: BrowserSessionStateResult;
};

/** Loop de passos compartilhado pelos dois modos (perfil em disco e sessão Neon). */
async function runBrowserSteps(
  page: Page,
  actions: BrowserAction[],
  decisions: ReturnType<typeof planBrowserAction>[],
  navigationTimeoutMs: number
): Promise<BrowserStepResult[]> {
  const results: BrowserStepResult[] = [];
  for (let i = 0; i < actions.length; i += 1) {
    const action = actions[i];
    const decision = decisions[i];
    if (!decision.allowed) {
      results.push({ action, ok: false, error: decision.code });
      continue;
    }
    try {
      if (decision.action.type === "navigate") {
        await page.goto(decision.action.url, {
          waitUntil: "domcontentloaded",
          timeout: navigationTimeoutMs,
        });
        // Best-effort (run #11): a parede de verificação do ML roda JS e,
        // se o navegador parecer humano o bastante, redireciona de volta
        // ao go_url — dar tempo ao redirect sem nunca falhar o passo.
        try {
          await page.waitForLoadState("networkidle", { timeout: 15_000 });
        } catch {
          // Ignorado: a coleta segue com a página como está.
        }
        results.push({
          action,
          ok: true,
          text: await page.title().catch(() => ""),
          url: page.url(),
        });
      } else if (decision.action.type === "extract") {
        const el = page.locator(decision.action.selector).first();
        await el.waitFor({ state: "attached", timeout: 10_000 });
        const text = decision.action.attribute
          ? await el.getAttribute(decision.action.attribute)
          : await el.textContent();
        results.push({ action, ok: true, text: text ?? "" });
      } else if (decision.action.type === "screenshot") {
        // JPEG (qualidade 60) quando pedido — feed de atividade do Bot
        // Loja (F2), onde o PNG estouraria o teto de tamanho; padrão PNG.
        const shot =
          decision.action.format === "jpeg"
            ? await page.screenshot({ type: "jpeg", quality: 60 })
            : await page.screenshot({ type: "png" });
        results.push({ action, ok: true, screenshotBase64: shot.toString("base64") });
      } else {
        // wait
        await page.waitForTimeout(decision.action.milliseconds);
        results.push({ action, ok: true });
      }
    } catch (error) {
      results.push({
        action,
        ok: false,
        error: error instanceof Error ? error.message : "BROWSER_STEP_FAILED",
      });
    }
  }
  return results;
}

/**
 * Executa uma sequência de ações de browser (máx. BROWSER_MAX_STEPS),
 * cada uma validada por planBrowserAction antes de rodar.
 *
 * Dois modos (ver M2_PERSISTENT_COMPUTER_FREE.md):
 * - sem `session`: abre um contexto persistente no disco — o PERFIL
 *   (cookies/login) permanece em `config.profileDir` (só sobrevive no mesmo
 *   host; no GitHub Actions o perfil é fresco a cada execução);
 * - com `session: { scope }`: restaura o `storageState` do escopo no Neon
 *   (cifrado) num contexto efêmero e persiste o estado ao fim — é o que
 *   sobrevive entre execuções do runner. Falha de carga/persistência é
 *   registrada em `sessionState` e NÃO invalida a coleta.
 */
export async function executeBrowserSteps(
  actions: BrowserAction[],
  opts?: BrowserExecutionOptions
): Promise<BrowserExecutionResult> {
  const config = opts?.config ?? getLocalBrowserConfig();
  if (!config.enabled) {
    return {
      ok: false,
      results: actions.map((action) => ({
        action,
        ok: false,
        error: "BROWSER_BACKEND_NOT_CONFIGURED",
      })),
    };
  }
  if (actions.length > BROWSER_MAX_STEPS) {
    return {
      ok: false,
      results: [
        {
          action: actions[BROWSER_MAX_STEPS] ?? actions[0],
          ok: false,
          error: "BROWSER_STEP_LIMIT",
        },
      ],
    };
  }

  // Validação ANTES de subir o navegador: URL/selector/limite bloqueados
  // nunca chegam a lançar o Chromium (fail fast, sem custo de processo).
  // Segunda camada para navigate: o urlGuard do Computador bloqueia ranges
  // privados/metadata/loopback opaco que o validateBrowserUrl do planner
  // (só localhost/127.0.0.1) não cobre — SSRF para a rede interna do worker.
  const decisions = actions.map((action, i) => {
    const decision = planBrowserAction(action, i);
    if (
      decision.allowed &&
      decision.action.type === "navigate" &&
      isForbiddenNavigateUrl(decision.action.url)
    ) {
      return { allowed: false as const, code: "BROWSER_URL_BLOCKED", message: "URL bloqueada pela política de navegação" };
    }
    return decision;
  });
  const blocked = decisions.find((d) => !d.allowed);
  if (blocked) {
    return {
      ok: false,
      results: decisions.map((d, i) =>
        d.allowed
          ? { action: actions[i], ok: false, error: "BROWSER_NOT_EXECUTED" }
          : { action: actions[i], ok: false, error: d.code }
      ),
    };
  }

  // Import dinâmico (padrão PR #226): playwright-core só é carregado aqui,
  // nunca no import deste módulo.
  const { chromium } = await import("playwright-core");
  const navigationTimeoutMs = opts?.navigationTimeoutMs ?? 30_000;

  if (opts?.session) {
    return executeBrowserStepsWithSession(actions, decisions, navigationTimeoutMs, opts.session, chromium);
  }

  const context = await chromium.launchPersistentContext(config.profileDir, {
    headless: true,
    ...HUMAN_LIKE_CONTEXT_OPTIONS,
    ...(config.executablePath ? { executablePath: config.executablePath } : {}),
  });
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    const results = await runBrowserSteps(page, actions, decisions, navigationTimeoutMs);
    return { results, ok: results.every((r) => r.ok) };
  } finally {
    await context.close().catch(() => null);
  }
}

/**
 * Modo sessão (M2): o estado vive no Neon, não no disco do runner.
 * Carrega → contexto efêmero com o storageState → passos → captura o estado
 * ao fim → persiste. Erro de carga (ex.: BROWSER_STATE_CORRUPT, tabela
 * 0046 ainda não aplicada) NÃO derruba a execução: segue com contexto
 * fresco e registra o código em `sessionState.loadError`. Erro de
 * persistência (ex.: sem chave de cifragem) também não invalida a coleta:
 * vai para `sessionState.persistError`.
 */
async function executeBrowserStepsWithSession(
  actions: BrowserAction[],
  decisions: ReturnType<typeof planBrowserAction>[],
  navigationTimeoutMs: number,
  session: BrowserSessionOptions,
  chromium: { launch: (options: Record<string, unknown>) => Promise<{ newContext: (options?: Record<string, unknown>) => Promise<BrowserContext>; close: () => Promise<void> }> }
): Promise<BrowserExecutionResult> {
  const sessionState: BrowserSessionStateResult = { restored: false, persisted: false };
  let saved: BrowserStorageState | null = null;
  try {
    saved = await loadBrowserSessionState(session.scope);
    sessionState.restored = saved !== null;
  } catch (error) {
    sessionState.loadError =
      error instanceof BrowserSessionStateError ? error.code : "BROWSER_STATE_LOAD_FAILED";
  }

  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      ...HUMAN_LIKE_CONTEXT_OPTIONS,
      ...(saved ? { storageState: saved } : {}),
    });
    try {
      const page = context.pages()[0] ?? (await context.newPage());
      const results = await runBrowserSteps(page, actions, decisions, navigationTimeoutMs);
      const next = await context.storageState().catch(() => null);
      if (next) {
        try {
          await saveBrowserSessionState(session.scope, next);
          sessionState.persisted = true;
        } catch (error) {
          sessionState.persistError =
            error instanceof BrowserSessionStateError ? error.code : "BROWSER_STATE_PERSIST_FAILED";
        }
      }
      return { results, ok: results.every((r) => r.ok), sessionState };
    } finally {
      await context.close().catch(() => null);
    }
  } finally {
    await browser.close().catch(() => null);
  }
}
