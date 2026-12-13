/**
 * POST /api/bots/store/run — dispara uma rodada do Bot Loja v1.
 *
 * Chamado pelo Cloud Scheduler no worker (09h/14h/19h America/Sao_Paulo),
 * com `Authorization: Bearer <CRON_SECRET>` — o mesmo segredo do worker
 * cron. Corpo opcional: `{ "slot": "triage" | "ranking" | "closing",
 * "confirmPreconditions": true }`. Sem `slot`, a rodada é resolvida pela
 * hora atual em America/Sao_Paulo; fora das 3 janelas, responde 204 sem rodar.
 *
 * Sem `confirmPreconditions` (ou `PLUTAO_STORE_PRECONDITIONS_OK=true` no
 * worker), a rodada recusa com 412 STORE_PRECONDITIONS_NOT_CONFIRMED:
 * produto teste do ML pausado, Afiliados ML elegível, conta Shopee criada,
 * GROQ_API_KEY ativa. O bot NUNCA vende como loja: só pontua listings
 * existentes e gera roteiros/links de afiliado para divulgação fora do ML.
 *
 * Modelos Groq por slot (resolveCloudModelConfig): triagem 20B, ranking e
 * fechamento 120B (com fallback 20B em 429, dentro do runner). Os gpt-oss
 * são modelos de raciocínio — a chamada usa max_completion_tokens +
 * reasoning_effort low (ver client.ts). Coleta, nesta
 * ordem por nicho: (1) sidecar do scraper omkarcloud
 * (`PLUTAO_ML_SCRAPER_URL`, provado na run #13: HTTP 200, 638 produtos —
 * ver `storeScraperCollect.ts`); (2) se o sidecar estiver fora do ar, der
 * erro ou voltar vazio, a coleta por navegador (`browserExecutor`) como
 * fallback. Sem backend de browser no ambiente, a coleta retorna vazia e
 * a rodada reporta isso — nunca inventa listings. A resposta inclui
 * `collectDiagnostics` (1 por nicho por tentativa): título da página, tamanho do texto, se parece muro de verificação, a URL final
 * após o navigate (`finalUrl`) e se ela é a parede de verificação
 * (`blockedByWall`), o erro real e uma amostra truncada a 500 caracteres
 * do texto da página pública de busca (`textSample`) — para diagnosticar
 * `collected: 0` identificando a página vista, sem expor cookies ou segredos.
 *
 * Painel (migration 0048): toda rodada — sucesso ou falha (412/500) — é
 * persistida em `store_runs` (best-effort; `persisted` na resposta) para
 * o painel /bots/loja. Pedidos de rodada manual feitos no painel sem
 * token de disparo (`store_run_requests` pendentes) são consumidos aqui:
 * o slot pedido roda logo após a rodada principal, com o worker de pé.
 *
 * Feed de atividade (F2, migration 0049): cada rodada emite eventos em
 * `store_activity_events` agrupados por `run_key` (início, coleta por
 * nicho, ranking, roteiros, fim/falha/skip) para o espaço do bot mostrar
 * o trabalho ao vivo/replay. No fallback por navegador, um screenshot
 * JPEG da página pública de busca acompanha a coleta de cada nicho
 * (coleta pelo sidecar não tem página para fotografar). Emitir é
 * best-effort: sem a tabela ou com o banco fora, a rodada segue normal.
 *
 * Agendamento (2026-12-11): o `schedule` do GitHub atrasa/descarta
 * disparos (em 2026-12-11 nenhuma das 3 rodadas disparou), então o
 * workflow tenta várias vezes por slot em minutos deslocados e manda
 * `"source": "schedule"`; se o slot já rodou OK nas últimas 3h, a
 * tentativa pula com 200 `{ skipped: true }` (deduplicação). Sem `slot`
 * no corpo, a resolução tolera disparo até 2h59 atrasado
 * (`resolveStoreSlotWithTolerance`).
 *
 * Aprendizado (F6, migration 0052): antes da rodada, os sinais do
 * livro de conversão são carregados best-effort e injetados no
 * ranking (bônus para produto/faixa que vendeu pelo link,
 * `daysWithoutSale` real). Sem lançamento ou com o livro fora do ar,
 * a rodada roda exatamente como antes — nunca quebra por aprendizado.
 */

import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { chatCompletion } from "@/lib/runtime/model/client";
import { resolveCloudModelConfig } from "@/lib/runtime/model/resolveConfig";
import { executeBrowserSteps, getLocalBrowserConfig, type BrowserSessionStateResult } from "@/lib/runtime/tools/browserExecutor";
import { BROWSER_SESSION_SCOPE_STORE } from "@/lib/computer/browserSessionState";
import {
  STORE_NICHES,
  STORE_SLOTS,
  resolveStoreSlotWithTolerance,
  type StoreSlot,
  type StoreSlotId,
} from "@/lib/bots/storeSchedule";
import { runStoreRound, type StoreListing } from "@/lib/bots/storeRun";
import {
  emitStoreActivityEvent,
  type StoreActivityEventKind,
} from "@/lib/bots/storeActivity";
import {
  buildCollectDiagnostic,
  buildScraperCollectDiagnostic,
  countPriceMatches,
  type StoreCollectDiagnostic,
} from "@/lib/bots/storeCollectDiagnostics";
import {
  buildMlScraperSearchUrl,
  fetchMlScraperListings,
  getMlScraperBaseUrl,
  MlScraperError,
} from "@/lib/bots/storeScraperCollect";
import {
  buildStoreRunFailureRow,
  buildStoreRunRow,
  listPendingStoreRunRequests,
  markStoreRunRequestsConsumed,
  persistStoreRun,
  recentOkStoreRun,
} from "@/lib/bots/storeRunHistory";
import { loadStoreLearningSignals } from "@/lib/bots/storeConversion";
import type { StoreLearningSignals } from "@/lib/bots/storeConversionView";

export const runtime = "nodejs";
export const maxDuration = 300;

function authorized(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  return Boolean(secret && req.headers.get("authorization") === `Bearer ${secret}`);
}

/**
 * Erro resumido para o feed de atividade: primeira linha, teto de 300
 * caracteres e qualquer cara de segredo redigida — o feed é visível no
 * painel e nunca carrega token/chave.
 */
function summarizeActivityError(message: string): string {
  return message
    .split("\n")[0]
    .replace(/Bearer\s+\S+/gi, "Bearer [redigido]")
    .replace(/(api[_-]?key|token|secret|password)\s*[:=]\s*\S+/gi, "$1=[redigido]")
    .slice(0, 300);
}

/** Emissor do feed de uma rodada (best-effort; `emitStoreActivityEvent` já não lança). */
function activityEmitter(runKey: string, slot: StoreSlotId) {
  return async (
    kind: StoreActivityEventKind,
    title: string,
    detail?: Record<string, unknown>,
    screenshotBase64?: string | null
  ): Promise<void> => {
    try {
      await emitStoreActivityEvent({ runKey, slot, kind, title, detail, screenshotBase64 });
    } catch {
      // Best-effort: o feed nunca derruba a rodada.
    }
  };
}

function groqConfig(model: "openai/gpt-oss-20b" | "openai/gpt-oss-120b") {
  const resolved = resolveCloudModelConfig(`groq/${model}`);
  if (!resolved.ok) throw new Error(`GROQ_MODEL_UNAVAILABLE: ${resolved.error}`);
  return resolved.config;
}

/**
 * Coleta via sidecar do scraper (fatia de integração da run #13).
 * Devolve os listings, ou null quando o sidecar falhou/vazio — null é o
 * sinal para cair para a coleta por navegador. O diagnóstico da tentativa
 * (sucesso ou erro) sempre é emitido; a falha nunca quebra a rodada.
 */
async function collectFromScraper(
  niche: { id: string; label: string },
  baseUrl: string,
  onDiagnostic?: (diagnostic: StoreCollectDiagnostic) => void
): Promise<StoreListing[] | null> {
  const query = `${niche.label} barato`;
  const url = buildMlScraperSearchUrl(baseUrl, query);
  try {
    const { listings, totalCount, httpStatus } = await fetchMlScraperListings(baseUrl, query);
    try {
      onDiagnostic?.(
        buildScraperCollectDiagnostic({
          niche: niche.id,
          url,
          httpStatus,
          totalCount,
          collected: listings.length,
        })
      );
    } catch {
      // Best-effort: falha do diagnóstico não invalida a coleta.
    }
    return listings.length > 0 ? listings : null;
  } catch (error) {
    const message = error instanceof Error ? error.message : "SCRAPER_FAILED";
    const httpStatus = error instanceof MlScraperError ? (error.httpStatus ?? 0) : 0;
    try {
      onDiagnostic?.(
        buildScraperCollectDiagnostic({
          niche: niche.id,
          url,
          httpStatus,
          totalCount: 0,
          collected: 0,
          error: message,
        })
      );
    } catch {
      // Best-effort: falha do diagnóstico não invalida a coleta.
    }
    return null;
  }
}

/**
 * Coleta de um nicho, nesta ordem: (1) sidecar do scraper, quando
 * `PLUTAO_ML_SCRAPER_URL` está configurado (o workflow do browser-worker
 * sobe o sidecar antes da rodada); (2) coleta por navegador como
 * fallback, quando o scraper falhou ou voltou vazio. Sem a variável, só
 * o navegador — comportamento anterior a esta fatia.
 */
async function collectForNiche(
  niche: { id: string; label: string },
  onSessionState?: (sessionState: BrowserSessionStateResult | undefined) => void,
  onDiagnostic?: (diagnostic: StoreCollectDiagnostic) => void,
  onScreenshot?: (screenshotBase64: string) => void | Promise<void>
): Promise<StoreListing[]> {
  const scraperBaseUrl = getMlScraperBaseUrl();
  if (scraperBaseUrl) {
    const fromScraper = await collectFromScraper(niche, scraperBaseUrl, onDiagnostic);
    if (fromScraper) return fromScraper;
  }
  return collectFromBrowser(niche, onSessionState, onDiagnostic, onScreenshot);
}

/** Coleta best-effort v1: navega na busca e extrai o texto da página. */
async function collectFromBrowser(
  niche: { id: string; label: string },
  onSessionState?: (sessionState: BrowserSessionStateResult | undefined) => void,
  onDiagnostic?: (diagnostic: StoreCollectDiagnostic) => void,
  onScreenshot?: (screenshotBase64: string) => void | Promise<void>
): Promise<StoreListing[]> {
  const browser = getLocalBrowserConfig();
  const query = encodeURIComponent(`${niche.label} barato`);
  // Busca pública do ML (subdomínio de lista). Shopee (prioridade do v1
  // segundo o doc) entra como segunda fonte quando a sessão de afiliado
  // estiver logada no perfil do navegador do worker.
  const url = `https://lista.mercadolivre.com.br/${query}`;
  // Diagnóstico best-effort (runs #7/#8/#10: collected 0 sem nenhuma pista):
  // registra o que a coleta viu por nicho — título, tamanho do texto, se
  // parece muro de verificação, o erro real e uma amostra truncada a 500
  // caracteres do texto da página pública (`textSample`, que flui de
  // `buildCollectDiagnostic` a partir do `text` já passado aqui). Nunca
  // quebra a rodada e nunca inclui o texto completo, cookies ou segredos.
  const emitDiagnostic = (diagnostic: StoreCollectDiagnostic) => {
    try {
      onDiagnostic?.(diagnostic);
    } catch {
      // Best-effort: falha do diagnóstico não invalida a coleta.
    }
  };
  if (!browser.enabled) {
    emitDiagnostic(
      buildCollectDiagnostic({
        niche: niche.id,
        url,
        browserEnabled: false,
        navigateOk: false,
        pageTitle: "",
        text: "",
        priceMatches: 0,
        error: "BROWSER_BACKEND_NOT_CONFIGURED",
      })
    );
    return [];
  }
  try {
    // M2 (caminho gratuito): a sessão do navegador (cookies/localStorage)
    // sobrevive entre execuções do runner no Neon (cifrada, escopo "store").
    // Sem a chave de cifragem ou sem a migration 0046, a coleta segue em
    // páginas públicas e o estado é reportado (nunca falha silenciosamente).
    const { results, sessionState } = await executeBrowserSteps(
      [
        { type: "navigate", url },
        { type: "extract", selector: "body" },
        // F2: foto da página pública de busca para o feed de atividade
        // (JPEG pequeno; o teto de tamanho é aplicado na emissão).
        { type: "screenshot", format: "jpeg" },
      ],
      { session: { scope: BROWSER_SESSION_SCOPE_STORE } }
    );
    onSessionState?.(sessionState);
    const screenshotBase64 = results[2]?.screenshotBase64;
    if (screenshotBase64) {
      try {
        await onScreenshot?.(screenshotBase64);
      } catch {
        // Best-effort: o feed nunca invalida a coleta.
      }
    }
    const text = results[1]?.text ?? "";
    // Erro do screenshot não polui o diagnóstico da coleta.
    const stepError = results.slice(0, 2).find((r) => !r.ok)?.error;
    emitDiagnostic(
      buildCollectDiagnostic({
        niche: niche.id,
        url,
        browserEnabled: true,
        navigateOk: results[0]?.ok ?? false,
        pageTitle: results[0]?.text ?? "",
        text,
        priceMatches: countPriceMatches(text),
        finalUrl: results[0]?.url,
        ...(stepError ? { error: stepError } : {}),
      })
    );
    if (!text) return [];
    // Parser tolerante v1: pares (título, preço R$) no texto extraído.
    // Seletores exatos de ML/Shopee mudam com frequência; o texto é a fonte
    // estável. Sem preço confiável, o item não entra (não inventa).
    const listings: StoreListing[] = [];
    const priceRe = /R\$\s?([\d.]+,\d{2})/g;
    let match: RegExpExecArray | null;
    while ((match = priceRe.exec(text)) !== null && listings.length < 20) {
      const price = Number(match[1].replace(/\./g, "").replace(",", "."));
      if (!Number.isFinite(price) || price <= 0) continue;
      // Título = última linha não vazia antes do preço no texto extraído.
      const before = text.slice(0, match.index).split("\n").map((l) => l.trim()).filter(Boolean);
      const title = before[before.length - 1] ?? `Produto ${listings.length + 1}`;
      listings.push({ title: title.slice(0, 120), price, source: "mercado-livre" });
    }
    return listings;
  } catch (error) {
    emitDiagnostic(
      buildCollectDiagnostic({
        niche: niche.id,
        url,
        browserEnabled: true,
        navigateOk: false,
        pageTitle: "",
        text: "",
        priceMatches: 0,
        error: error instanceof Error ? error.message : "BROWSER_COLLECT_FAILED",
      })
    );
    return [];
  }
}

/**
 * Executa UMA rodada do slot e persiste o resultado no Neon
 * (`store_runs`, migration 0048) para o painel /bots/loja — sucesso ou
 * falha (412/500 também viram linha, com `ok: false`). Persistir é
 * best-effort: falha ao gravar nunca derruba a rodada; o retorno carrega
 * `persisted` para a verificação ao vivo enxergar.
 */
async function executeAndPersistRound(
  slot: StoreSlot,
  confirmPreconditions?: boolean,
  source?: string
): Promise<{
  ok: boolean;
  status: number;
  persisted: boolean;
  runKey: string;
  report?: Awaited<ReturnType<typeof runStoreRound>>;
  browserSession?: BrowserSessionStateResult;
  collectDiagnostics?: StoreCollectDiagnostic[];
  error?: string;
}> {
  // F2: identidade da rodada no feed de atividade (migration 0049).
  const runKey = randomUUID();
  const emitActivity = activityEmitter(runKey, slot.id);
  await emitActivity("round_started", `Rodada ${slot.label} começou`, {
    slot: slot.id,
    label: slot.label,
    ...(source ? { source } : {}),
  });
  // A coleta roda 1x por nicho; o resumo da sessão agrega as chamadas
  // (restaurou em alguma? persistiu em alguma? primeiro erro visto).
  // O diagnóstico agrega 1 entrada por nicho (título, tamanho do texto,
  // muro de verificação, erro real e amostra truncada do texto) — ver
  // storeCollectDiagnostics.ts.
  let browserSession: BrowserSessionStateResult | undefined;
  const collectDiagnostics: StoreCollectDiagnostic[] = [];
  // F6: sinais do livro de conversão, best-effort — falha aqui nunca
  // derruba a rodada (ranking segue sem aprendizado).
  let learning: StoreLearningSignals | undefined;
  try {
    learning = await loadStoreLearningSignals();
  } catch (error) {
    console.warn(
      "[store/run] carregar aprendizado falhou (rodada segue sem):",
      error instanceof Error ? error.message : "unknown"
    );
  }
  try {
    const report = await runStoreRound({
      slot,
      niches: [...STORE_NICHES],
      confirmPreconditions,
      learning,
      onEvent: (event) => emitActivity(event.kind, event.title, event.detail),
      complete: async ({ model, prompt }) => {
        const res = await chatCompletion(groqConfig(model), [
          { role: "user", content: prompt },
        ]);
        const tokensUsed =
          (res.usage?.promptTokens ?? 0) + (res.usage?.completionTokens ?? 0);
        return { content: res.content, tokensUsed };
      },
      collect: (niche) =>
        collectForNiche(
          niche,
          (sessionState) => {
            if (!sessionState) return;
            browserSession = {
              restored: browserSession?.restored || sessionState.restored,
              persisted: browserSession?.persisted || sessionState.persisted,
              loadError: browserSession?.loadError ?? sessionState.loadError,
              persistError: browserSession?.persistError ?? sessionState.persistError,
            };
          },
          (diagnostic) => {
            collectDiagnostics.push(diagnostic);
          },
          (screenshotBase64) =>
            emitActivity(
              "screenshot",
              `Página de busca: ${niche.label}`,
              { niche: niche.id, nicheLabel: niche.label },
              screenshotBase64
            )
        ),
    });
    const { persisted } = await persistStoreRun(
      buildStoreRunRow(report, collectDiagnostics, browserSession)
    );
    await emitActivity(
      "round_finished",
      `Rodada ${slot.label} terminou: ${report.collected} coletado(s), top ${report.ranked.length}, ${report.scripts.length} roteiro(s)`,
      {
        collected: report.collected,
        ranked: report.ranked.length,
        scripts: report.scripts.length,
        scriptFailures: report.scriptFailures,
        captionFailures: report.captionFailures,
        persisted,
      }
    );
    return { ok: true, status: 200, persisted, runKey, report, browserSession, collectDiagnostics };
  } catch (error) {
    const message = error instanceof Error ? error.message : "STORE_RUN_FAILED";
    const status = message.startsWith("STORE_PRECONDITIONS_NOT_CONFIRMED") ? 412 : 500;
    const { persisted } = await persistStoreRun(buildStoreRunFailureRow(slot.id, message));
    await emitActivity("round_failed", `Rodada ${slot.label} falhou`, {
      error: summarizeActivityError(message),
      status,
      persisted,
    });
    return { ok: false, status, persisted, runKey, error: message };
  }
}

/**
 * Consome pedidos de rodada manual feitos no painel sem token de disparo
 * (`store_run_requests` pendentes): roda cada slot pedido (distinto do
 * slot que acabou de rodar — pedido do mesmo slot já foi satisfeito pela
 * rodada atual) logo após a rodada principal, enquanto o worker/sidecar
 * ainda estão de pé. Best-effort de ponta a ponta: nada aqui pode quebrar
 * a resposta da rodada principal.
 */
async function consumePendingStoreRunRequests(
  justRanSlot: StoreSlotId
): Promise<Array<{ slot: string; ok: boolean }>> {
  const consumed: Array<{ slot: string; ok: boolean }> = [];
  try {
    const pending = await listPendingStoreRunRequests();
    if (pending.length === 0) return consumed;
    const slotsToRun = new Map<StoreSlotId, StoreSlot>();
    for (const request of pending) {
      if (request.slot === justRanSlot) continue;
      const slot = STORE_SLOTS.find((s) => s.id === request.slot);
      if (slot) slotsToRun.set(slot.id, slot);
    }
    for (const slot of slotsToRun.values()) {
      const result = await executeAndPersistRound(slot, undefined, "pending-request");
      consumed.push({ slot: slot.id, ok: result.ok });
    }
    await markStoreRunRequestsConsumed(pending.map((request) => request.id));
  } catch (error) {
    console.warn(
      "[store/run] consumir pedidos pendentes falhou (rodada principal intacta):",
      error instanceof Error ? error.message : "unknown"
    );
  }
  return consumed;
}

export async function POST(req: NextRequest) {
  if (!authorized(req)) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }
  const body = (await req.json().catch(() => ({}))) as {
    slot?: StoreSlotId;
    confirmPreconditions?: boolean;
    /** "schedule" = tentativa do agendador (deduplicável); resto = manual. */
    source?: string;
  };
  const slot: StoreSlot | null = body.slot
    ? STORE_SLOTS.find((s) => s.id === body.slot) ?? null
    : resolveStoreSlotWithTolerance(new Date());
  if (!slot) {
    return new NextResponse(null, { status: 204 });
  }

  // Deduplicação das tentativas agendadas (frente do agendamento,
  // 2026-12-11): o schedule do GitHub dispara várias tentativas
  // redundantes por slot porque atrasa/descarta disparos; se este slot já
  // rodou OK nas últimas 3h, esta tentativa pula sem rodar (200, não é
  // erro). Rodada manual nunca deduplica. Pedidos pendentes do painel
  // são consumidos mesmo no skip — o worker já está de pé.
  if (body.source === "schedule") {
    const alreadyRanAt = await recentOkStoreRun(slot.id);
    if (alreadyRanAt) {
      const runKey = randomUUID();
      await activityEmitter(runKey, slot.id)(
        "round_skipped",
        `Rodada ${slot.label} pulada: já rodou há pouco`,
        { reason: "ALREADY_RAN_RECENTLY", alreadyRanAt: alreadyRanAt.toISOString() }
      );
      const consumedRequests = await consumePendingStoreRunRequests(slot.id);
      return NextResponse.json({
        ok: true,
        skipped: true,
        reason: "ALREADY_RAN_RECENTLY",
        slot: slot.id,
        runKey,
        alreadyRanAt: alreadyRanAt.toISOString(),
        consumedRequests,
      });
    }
  }

  const result = await executeAndPersistRound(
    slot,
    body.confirmPreconditions,
    body.source ?? "manual"
  );
  const consumedRequests = await consumePendingStoreRunRequests(slot.id);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, persisted: result.persisted, runKey: result.runKey, consumedRequests },
      { status: result.status }
    );
  }
  return NextResponse.json({
    ok: true,
    runKey: result.runKey,
    report: result.report,
    browserSession: result.browserSession,
    collectDiagnostics: result.collectDiagnostics,
    persisted: result.persisted,
    consumedRequests,
  });
}
