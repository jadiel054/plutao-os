/**
 * Bot Loja v1 — execução de uma rodada (triagem / ranking / fechamento).
 *
 * Esqueleto executável, com dependências injetadas para ser testável sem
 * rede, sem Groq e sem navegador:
 *   - `complete`: chamada de modelo (chatCompletion com config Groq);
 *   - `collect`: coleta de listings (navegador local no worker).
 *
 * Regras que o runner impõe (não são sugestão no prompt):
 *   - Orçamento de tokens por rodada E por dia (120B: 100k/dia; 20B: 500k/dia).
 *     Ao atingir o teto, a rodada para com `budgetExhausted: true` — nunca
 *     estoura o free.
 *   - 429 no 120B → cai para o 20B na hora e continua (fallbackModel).
 *   - Afiliado apenas: o runner NUNCA cria anúncio de vendedor, NUNCA
 *     publica produto e NUNCA finaliza compra. Só pontua listings existentes
 *     e gera roteiros/links de afiliado para divulgação FORA do ML/Shopee.
 *   - 7 dias sem venda = fora da lista (o `daysWithoutSale` vem do
 *     histórico; sem histórico, o item entra como novo e é observado).
 *     Desde a F6 o histórico é o livro de conversão
 *     (`storeConversionView.ts`): produto/faixa que vendeu pelo link
 *     ganha bônus com motivo, produto anunciado há 7+ dias com
 *     lançamento e zero pedidos ganha `daysWithoutSale` real. Sem
 *     lançamento, nenhum sinal — score idêntico ao de antes da F6.
 */

import {
  GROQ_DAILY_BUDGETS,
  checkStoreRunPreconditions,
  type StoreSlot,
} from "./storeSchedule";
import {
  PRICE_BAND_LABELS,
  priceBand,
  storeProductLearningKey,
  type StoreLearningSignals,
} from "./storeConversionView";

export type StoreListing = {
  title: string;
  price: number;
  sold?: number;
  rating?: number;
  commissionRate?: number;
  url?: string;
  source: "mercado-livre" | "shopee";
  daysWithoutSale?: number;
  /**
   * Matéria-prima de execução (F1 do executor, 2026-12-12): campos que a
   * coleta já recebia e descartava. Todos opcionais/aditivos — rodadas
   * antigas persistidas sem eles continuam válidas no painel.
   */
  /** Id do anúncio na plataforma (ex.: "MLB4794045293"). */
  externalId?: string;
  /** Id do produto de catálogo (ex.: "MLB56339017"), quando houver. */
  productId?: string;
  /** Foto principal do anúncio (URL https) — miniatura e futuro vídeo. */
  imageUrl?: string;
  /** Nome do vendedor do anúncio. */
  sellerName?: string;
  /** Vendedor é loja oficial da marca. */
  sellerOfficialStore?: boolean;
  /** Preço anterior (antes do desconto), quando o anúncio informa. */
  previousPrice?: number;
  /** Percentual de desconto informado pelo anúncio (ex.: 13 = -13%). */
  discountPercent?: number;
  /** Parcelamento informado pelo anúncio. */
  installments?: { count: number; amount: number; interestFree?: boolean };
};

export type StoreScript = {
  product: string;
  script: string;
  /**
   * Legenda pronta para o post (hashtags + #publi + preço datado),
   * gerada junto do roteiro (F1). Ausente em roteiros antigos e quando o
   * modelo não devolve a seção de legenda (ver `captionFailures`).
   */
  caption?: string;
};

export type StoreListingScore = StoreListing & {
  score: number;
  reasons: string[];
};

export type StoreRoundReport = {
  slot: StoreSlot["id"];
  collected: number;
  ranked: StoreListingScore[];
  scripts: StoreScript[];
  /** Títulos do top 5 sem roteiro (chamada de modelo falhou ou voltou vazia). */
  scriptFailures: string[];
  /**
   * Títulos com roteiro mas SEM legenda (modelo não devolveu a seção).
   * Não derruba a rodada nem o roteiro — o painel mostra "sem legenda"
   * derivando da ausência de `caption` no roteiro persistido.
   */
  captionFailures: string[];
  dropped: string[];
  tokensUsed: { "openai/gpt-oss-20b": number; "openai/gpt-oss-120b": number };
  callsMade: number;
  fellBackTo8B: boolean;
  budgetExhausted: boolean;
  note?: string;
  /**
   * Lançamentos do livro de conversão que alimentaram o ranking (F6).
   * Ausente/0 = rodada sem aprendizado (comportamento anterior).
   */
  learningEntries?: number;
};

type ModelFn = (args: {
  model: "openai/gpt-oss-20b" | "openai/gpt-oss-120b";
  prompt: string;
}) => Promise<{ content: string; tokensUsed: number }>;

type CollectFn = (niche: { id: string; label: string }) => Promise<StoreListing[]>;

/**
 * Evento de progresso da rodada para o feed de atividade (F2). O runner
 * só emite os passos que ele conhece (coleta/ranking/roteiro); início,
 * fim, falha, skip e screenshot são da rota. Emitir é best-effort: erro
 * do `onEvent` nunca derruba a rodada.
 */
export type StoreRoundEvent = {
  kind: "niche_collected" | "ranking_ready" | "script_generated";
  title: string;
  detail?: Record<string, unknown>;
};

/**
 * Roteiros por rodada de ranking: 1 por produto do top 5 (antes: só os 2
 * primeiros — run #16 gerou 2 roteiros para 5 produtos ranqueados).
 */
export const RANKING_SCRIPT_COUNT = 5;

/**
 * Teto de caracteres por roteiro no relatório: um roteiro completo de 30s
 * tem ~2,5–3 mil caracteres. O teto antigo (2000) cortava o roteiro no meio
 * da frase — os 2 roteiros da run #16 tinham exatamente 2000 caracteres
 * (o corte era do `slice`, não do teto de tokens do modelo: 2576 tokens em
 * 3 chamadas, longe dos 4096 de conclusão por chamada). 6000 dá folga e
 * ainda limita o tamanho do JSON do relatório.
 */
export const MAX_SCRIPT_CHARS = 6000;

/** Marcador que separa roteiro e legenda na resposta do modelo (F1). */
export const SCRIPT_CAPTION_MARKER = "---LEGENDA---";

/** Teto da legenda (limite do Instagram é 2200; folga para o rodapé datado). */
export const MAX_CAPTION_CHARS = 2000;

/**
 * Separa roteiro e legenda da resposta do modelo. Sem o marcador, tudo é
 * roteiro e a legenda vem undefined (compatível com respostas antigas).
 * Função pura.
 */
export function splitScriptAndCaption(content: string): {
  script: string;
  caption?: string;
} {
  const markerAt = content.indexOf(SCRIPT_CAPTION_MARKER);
  if (markerAt === -1) return { script: content.trim() };
  const script = content.slice(0, markerAt).trim();
  const caption = content.slice(markerAt + SCRIPT_CAPTION_MARKER.length).trim();
  return caption ? { script, caption } : { script };
}

/**
 * Normaliza a legenda com garantias determinísticas (não dependem do
 * modelo obedecer o prompt): `#publi` sempre presente (divulgação de
 * afiliado é publicidade) e rodapé com preço + data da rodada, para o
 * post nunca prometer preço velho sem data. Função pura.
 */
export function normalizeCaption(
  caption: string,
  product: { price: number },
  now: Date = new Date()
): string {
  let text = caption.trim().slice(0, MAX_CAPTION_CHARS);
  if (!/#publi\b/i.test(text)) text = `${text}\n\n#publi`;
  const date = now.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
  const price = product.price.toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
  return `${text}\nPreço em ${date}: ${price} — confira o valor atual no link.`;
}

export function scoreListing(
  l: StoreListing,
  learning?: StoreLearningSignals
): StoreListingScore {
  const reasons: string[] = [];
  let score = 0;
  const sold = l.sold ?? 0;
  if (sold >= 100) { score += 40; reasons.push("muitas vendas recentes"); }
  else if (sold >= 20) { score += 25; reasons.push("vendas recentes"); }
  else if (sold > 0) { score += 10; reasons.push("algumas vendas"); }
  const rating = l.rating ?? 0;
  if (rating >= 4.8) { score += 25; reasons.push("avaliação 4.8+"); }
  else if (rating >= 4.5) { score += 15; reasons.push("avaliação 4.5+"); }
  if (l.price >= 49 && l.price <= 199) { score += 20; reasons.push("preço de impulso R$ 49–199"); }
  else if (l.price < 49) { score += 5; reasons.push("preço baixo"); }
  const commission = l.commissionRate ?? 0;
  if (commission >= 0.1) { score += 15; reasons.push("comissão alta"); }
  else if (commission > 0) { score += 5; reasons.push("com comissão"); }

  // Aprendizado do livro de conversão (F6): só com lançamento real.
  // Motivos em pt-BR simples — o painel mostra o porquê, sem caixa-preta.
  let daysWithoutSale = l.daysWithoutSale;
  if (learning && learning.entriesCount > 0) {
    const key = storeProductLearningKey(l);
    const soldEvidence = learning.soldProducts[key];
    if (soldEvidence) {
      score += 30;
      reasons.push(
        `já vendeu pelo seu link (${soldEvidence.orders} pedido(s) no lote ${soldEvidence.tag})`
      );
    } else {
      const band = priceBand(l.price);
      const bandOrders = learning.priceBandOrders[band] ?? 0;
      if (bandOrders >= 2) {
        score += 10;
        reasons.push(
          `faixa de preço que já converteu (${PRICE_BAND_LABELS[band]}, ${bandOrders} pedido(s) registrados)`
        );
      }
      const stale = learning.staleProducts[key];
      if (stale) {
        score -= 15;
        daysWithoutSale = Math.max(daysWithoutSale ?? 0, stale.daysWithoutSale);
        reasons.push(
          `anunciado há ${stale.daysWithoutSale} dias sem venda registrada (${stale.clicks} clique(s), etiqueta ${stale.tag})`
        );
      }
    }
  }
  return { ...l, daysWithoutSale, score, reasons };
}

export class StoreTokenBudget {
  private used = { "openai/gpt-oss-20b": 0, "openai/gpt-oss-120b": 0 };
  constructor(private dailyUsed: { "openai/gpt-oss-20b": number; "openai/gpt-oss-120b": number } = { "openai/gpt-oss-20b": 0, "openai/gpt-oss-120b": 0 }) {}
  remaining(model: keyof typeof GROQ_DAILY_BUDGETS): number {
    return GROQ_DAILY_BUDGETS[model] - this.dailyUsed[model] - this.used[model];
  }
  canSpend(model: keyof typeof GROQ_DAILY_BUDGETS, tokens: number): boolean {
    return this.remaining(model) >= tokens;
  }
  spend(model: keyof typeof GROQ_DAILY_BUDGETS, tokens: number): void {
    this.used[model] += tokens;
  }
  snapshot(): { "openai/gpt-oss-20b": number; "openai/gpt-oss-120b": number } {
    return { ...this.used };
  }
}

export async function runStoreRound(opts: {
  slot: StoreSlot;
  complete: ModelFn;
  collect: CollectFn;
  niches: Array<{ id: string; label: string }>;
  dailyUsed?: { "openai/gpt-oss-20b": number; "openai/gpt-oss-120b": number };
  confirmPreconditions?: boolean;
  /** Feed de atividade (F2): progresso da rodada, best-effort. */
  onEvent?: (event: StoreRoundEvent) => void | Promise<void>;
  /**
   * Sinais do livro de conversão (F6), carregados pela rota
   * best-effort. Ausente/vazio → ranking idêntico ao anterior.
   */
  learning?: StoreLearningSignals;
}): Promise<StoreRoundReport> {
  const emitEvent = async (event: StoreRoundEvent): Promise<void> => {
    try {
      await opts.onEvent?.(event);
    } catch {
      // Best-effort: o feed nunca derruba a rodada.
    }
  };
  const pre = checkStoreRunPreconditions({ confirmPreconditions: opts.confirmPreconditions });
  if (!pre.ok) {
    throw new Error(
      "STORE_PRECONDITIONS_NOT_CONFIRMED: " + pre.missing.join(" | ")
    );
  }

  const budget = new StoreTokenBudget(opts.dailyUsed);
  const report: StoreRoundReport = {
    slot: opts.slot.id,
    collected: 0,
    ranked: [],
    scripts: [],
    scriptFailures: [],
    captionFailures: [],
    dropped: [],
    tokensUsed: { "openai/gpt-oss-20b": 0, "openai/gpt-oss-120b": 0 },
    callsMade: 0,
    fellBackTo8B: false,
    budgetExhausted: false,
  };

  // 1. Coleta (sem modelo): top listings por nicho, via navegador do worker.
  const all: StoreListing[] = [];
  for (const niche of opts.niches) {
    const listings = await opts.collect(niche);
    all.push(...listings);
    await emitEvent({
      kind: "niche_collected",
      title: `Coletou ${listings.length} produto(s) em ${niche.label}`,
      detail: { niche: niche.id, nicheLabel: niche.label, collected: listings.length },
    });
  }
  report.collected = all.length;

  // 2. Pontuação determinística (sem modelo, sem achismo). Com livro de
  // conversão lançado (F6), os sinais entram aqui com motivo legível.
  const learning = opts.learning;
  if (learning && learning.entriesCount > 0) {
    report.learningEntries = learning.entriesCount;
  }
  const scored = all
    .map((listing) => scoreListing(listing, learning))
    .sort((a, b) => b.score - a.score);
  report.dropped = scored
    .filter((s) => (s.daysWithoutSale ?? 0) >= 7 && (s.sold ?? 0) === 0)
    .map((s) => s.title);
  const active = scored.filter((s) => !report.dropped.includes(s.title));
  report.ranked = active.slice(0, opts.slot.id === "triage" ? 20 : 5);
  await emitEvent({
    kind: "ranking_ready",
    title: `Ranking pronto: top ${report.ranked.length} de ${report.collected} coletado(s)`,
    detail: {
      collected: report.collected,
      ranked: report.ranked.length,
      top: report.ranked.map((s) => ({ title: s.title, score: s.score, price: s.price })),
    },
  });

  // 3. Modelo só onde o slot pede: ranking/closing reavalia o top 5 com o
  // 120B; triagem (20B) não chama o modelo para pontuar — a pontuação já é
  // determinística. Roteiros (14h): 1 por produto do top 5.
  const needsModel = opts.slot.id !== "triage";
  if (needsModel && report.ranked.length > 0) {
    const top = report.ranked.slice(0, 5);
    const prompt =
      `Reavalie estes ${top.length} produtos afiliados (título, preço, vendidos, avaliação, comissão) e devolva o ranking final com 1 linha de motivo por produto. Não invente dados; use só os listados:\n` +
      top.map((s, i) => `${i + 1}. ${s.title} | R$ ${s.price} | vendidos ${s.sold ?? "?"} | nota ${s.rating ?? "?"} | comissão ${(s.commissionRate ?? 0) * 100}%`).join("\n");
    const model = opts.slot.model;
    // Reserva por chamada: 6k — cobre prompt + teto de conclusão do
    // gpt-oss (max_completion_tokens 4096, ver client.ts) com folga para
    // os tokens de raciocínio; o uso real vem do retorno.
    const reserve = 6_000;
    if (!budget.canSpend(model, reserve) || opts.slot.tokenBudget < reserve) {
      report.budgetExhausted = true;
      report.note = `Orçamento do ${model} insuficiente para a rodada.`;
    } else if (report.callsMade < opts.slot.maxCalls) {
      try {
        const res = await opts.complete({ model, prompt });
        budget.spend(model, res.tokensUsed);
        report.callsMade += 1;
        report.note = res.content.slice(0, 500);
      } catch (error) {
        const status = (error as Error & { httpStatus?: number }).httpStatus;
        if (status === 429 && model !== opts.slot.fallbackModel) {
          // 429 no 120B → cai para o 20B e continua.
          report.fellBackTo8B = true;
          const res = await opts.complete({ model: opts.slot.fallbackModel, prompt });
          budget.spend(opts.slot.fallbackModel, res.tokensUsed);
          report.callsMade += 1;
          report.note = res.content.slice(0, 500);
        } else {
          throw error;
        }
      }
    }
  }

  if (opts.slot.id === "ranking") {
    for (const product of report.ranked.slice(0, RANKING_SCRIPT_COUNT)) {
      if (report.callsMade >= opts.slot.maxCalls) break;
      const model: "openai/gpt-oss-120b" | "openai/gpt-oss-20b" = report.fellBackTo8B
        ? "openai/gpt-oss-20b"
        : "openai/gpt-oss-120b";
      if (!budget.canSpend(model, 6_000)) {
        report.budgetExhausted = true;
        break;
      }
      // Uma chamada de roteiro que falha (ou volta vazia) não derruba a
      // rodada nem os outros roteiros: registra o título em
      // `scriptFailures` e segue para o próximo produto. Antes, o erro
      // subia e a rodada inteira falhava com store 500.
      try {
        const res = await opts.complete({
          model,
          prompt:
            `Crie 1 roteiro de vídeo curto (20–40s, faceless, sem aparecer) para vender como AFILIADO o produto: ${product.title} (R$ ${product.price}). ` +
            `Estrutura do roteiro: gancho nos 3 primeiros segundos, benefícios SOMENTE os que o anúncio sustenta (não invente característica), chamada para ação para o link. Só texto falado + sugestão de imagens; não prometa o que o produto não faz.\n` +
            `Depois do roteiro, escreva exatamente a linha ${SCRIPT_CAPTION_MARKER} e em seguida a legenda pronta do post: 2–4 linhas curtas, hashtags do nicho e a hashtag #publi (é publicidade de afiliado). Não coloque preço na legenda — o preço datado é acrescentado pelo sistema.`,
        });
        if (!res.content.trim()) {
          report.scriptFailures.push(product.title);
          continue;
        }
        budget.spend(model, res.tokensUsed);
        report.callsMade += 1;
        const { script, caption } = splitScriptAndCaption(res.content);
        if (!script) {
          report.scriptFailures.push(product.title);
          continue;
        }
        const entry: StoreScript = {
          product: product.title,
          script: script.slice(0, MAX_SCRIPT_CHARS),
        };
        if (caption) {
          entry.caption = normalizeCaption(caption, product);
        } else {
          // Legenda faltando não derruba roteiro nem rodada.
          report.captionFailures.push(product.title);
        }
        report.scripts.push(entry);
        await emitEvent({
          kind: "script_generated",
          title: `Roteiro gerado: ${product.title}`,
          detail: { product: product.title, hasCaption: Boolean(entry.caption) },
        });
      } catch {
        report.scriptFailures.push(product.title);
      }
    }
  }

  report.tokensUsed = budget.snapshot();
  return report;
}
