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
 *    bot, sem re-autenticar a cada execução.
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

export type BrowserStepResult = {
  action: BrowserAction;
  ok: boolean;
  /** Texto extraído (extract) ou título da página após navigate. */
  text?: string;
  /** Screenshot PNG em base64 (screenshot). */
  screenshotBase64?: string;
  error?: string;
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
 * Executa uma sequência de ações de browser (máx. BROWSER_MAX_STEPS),
 * cada uma validada por planBrowserAction antes de rodar. Abre um contexto
 * persistente, executa e fecha — o PERFIL (cookies/login) permanece em disco.
 */
export async function executeBrowserSteps(
  actions: BrowserAction[],
  opts?: { config?: LocalBrowserConfig; navigationTimeoutMs?: number }
): Promise<{ results: BrowserStepResult[]; ok: boolean }> {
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
  const results: BrowserStepResult[] = [];

  const context = await chromium.launchPersistentContext(config.profileDir, {
    headless: true,
    ...(config.executablePath ? { executablePath: config.executablePath } : {}),
  });
  try {
    const page = context.pages()[0] ?? (await context.newPage());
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
          results.push({ action, ok: true, text: await page.title().catch(() => "") });
        } else if (decision.action.type === "extract") {
          const el = page.locator(decision.action.selector).first();
          await el.waitFor({ state: "attached", timeout: 10_000 });
          const text = decision.action.attribute
            ? await el.getAttribute(decision.action.attribute)
            : await el.textContent();
          results.push({ action, ok: true, text: text ?? "" });
        } else if (decision.action.type === "screenshot") {
          const shot = await page.screenshot({ type: "png" });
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
  } finally {
    await context.close().catch(() => null);
  }

  return { results, ok: results.every((r) => r.ok) };
}
