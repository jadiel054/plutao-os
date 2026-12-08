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
 * Modelos Groq por slot (resolveCloudModelConfig): triagem 8B, ranking e
 * fechamento 70B (com fallback 8B em 429, dentro do runner). Coleta via
 * executor local de navegador (browserExecutor); sem backend de browser no
 * ambiente, a coleta retorna vazia e a rodada reporta isso — nunca inventa
 * listings.
 */

import { NextResponse, type NextRequest } from "next/server";
import { chatCompletion } from "@/lib/runtime/model/client";
import { resolveCloudModelConfig } from "@/lib/runtime/model/resolveConfig";
import { executeBrowserSteps, getLocalBrowserConfig, type BrowserSessionStateResult } from "@/lib/runtime/tools/browserExecutor";
import { BROWSER_SESSION_SCOPE_STORE } from "@/lib/computer/browserSessionState";
import {
  STORE_NICHES,
  STORE_SLOTS,
  resolveStoreSlot,
  type StoreSlot,
  type StoreSlotId,
} from "@/lib/bots/storeSchedule";
import { runStoreRound, type StoreListing } from "@/lib/bots/storeRun";

export const runtime = "nodejs";
export const maxDuration = 300;

function authorized(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  return Boolean(secret && req.headers.get("authorization") === `Bearer ${secret}`);
}

function groqConfig(model: "llama-3.1-8b-instant" | "llama-3.3-70b-versatile") {
  const resolved = resolveCloudModelConfig(`groq/${model}`);
  if (!resolved.ok) throw new Error(`GROQ_MODEL_UNAVAILABLE: ${resolved.error}`);
  return resolved.config;
}

/** Coleta best-effort v1: navega na busca e extrai o texto da página. */
async function collectFromBrowser(
  niche: { id: string; label: string },
  onSessionState?: (sessionState: BrowserSessionStateResult | undefined) => void
): Promise<StoreListing[]> {
  const browser = getLocalBrowserConfig();
  if (!browser.enabled) return [];
  const query = encodeURIComponent(`${niche.label} barato`);
  // Busca pública do ML (subdomínio de lista). Shopee (prioridade do v1
  // segundo o doc) entra como segunda fonte quando a sessão de afiliado
  // estiver logada no perfil do navegador do worker.
  const url = `https://lista.mercadolivre.com.br/${query}`;
  try {
    // M2 (caminho gratuito): a sessão do navegador (cookies/localStorage)
    // sobrevive entre execuções do runner no Neon (cifrada, escopo "store").
    // Sem a chave de cifragem ou sem a migration 0046, a coleta segue em
    // páginas públicas e o estado é reportado (nunca falha silenciosamente).
    const { results, sessionState } = await executeBrowserSteps(
      [
        { type: "navigate", url },
        { type: "extract", selector: "body" },
      ],
      { session: { scope: BROWSER_SESSION_SCOPE_STORE } }
    );
    onSessionState?.(sessionState);
    const text = results[1]?.text ?? "";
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
  } catch {
    return [];
  }
}

export async function POST(req: NextRequest) {
  if (!authorized(req)) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }
  const body = (await req.json().catch(() => ({}))) as {
    slot?: StoreSlotId;
    confirmPreconditions?: boolean;
  };
  const slot: StoreSlot | null = body.slot
    ? STORE_SLOTS.find((s) => s.id === body.slot) ?? null
    : resolveStoreSlot(new Date());
  if (!slot) {
    return new NextResponse(null, { status: 204 });
  }

  try {
    // A coleta roda 1x por nicho; o resumo da sessão agrega as chamadas
    // (restaurou em alguma? persistiu em alguma? primeiro erro visto).
    let browserSession: BrowserSessionStateResult | undefined;
    const report = await runStoreRound({
      slot,
      niches: [...STORE_NICHES],
      confirmPreconditions: body.confirmPreconditions,
      complete: async ({ model, prompt }) => {
        const res = await chatCompletion(groqConfig(model), [
          { role: "user", content: prompt },
        ]);
        const tokensUsed =
          (res.usage?.promptTokens ?? 0) + (res.usage?.completionTokens ?? 0);
        return { content: res.content, tokensUsed };
      },
      collect: (niche) =>
        collectFromBrowser(niche, (sessionState) => {
          if (!sessionState) return;
          browserSession = {
            restored: browserSession?.restored || sessionState.restored,
            persisted: browserSession?.persisted || sessionState.persisted,
            loadError: browserSession?.loadError ?? sessionState.loadError,
            persistError: browserSession?.persistError ?? sessionState.persistError,
          };
        }),
    });
    return NextResponse.json({ ok: true, report, browserSession });
  } catch (error) {
    const message = error instanceof Error ? error.message : "STORE_RUN_FAILED";
    const status = message.startsWith("STORE_PRECONDITIONS_NOT_CONFIRMED") ? 412 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
