/**
 * Bot Loja — contexto do chat (F2, parte B): funções puras que montam o
 * system prompt com o ESTADO REAL das rodadas e os cards de trabalho a
 * partir dos eventos de atividade (parte A, `storeActivity.ts`).
 *
 * Client-safe: nenhum import de banco/servidor — só tipos e os helpers de
 * leitura do painel (`storeRunHistoryView.ts`). O servidor
 * (`storeChat.ts`) busca os dados e chama estas funções.
 */
import type { StoreActivityEventRecord } from "./storeActivity";
import {
  EMPTY_STORE_RUN_ITEM_STATUS,
  isReadyToAnnounce,
  storeRunItemKey,
  storeRunSlotLabel,
  type StoreRunRecord,
} from "./storeRunHistoryView";

/** Persona curta do Bot Loja (também gravada em `agents.instructions`). */
export const STORE_BOT_PERSONA = [
  "Você é o Bot Loja, o assistente de afiliado do Mercado Livre do Jadiel dentro do Plutão OS.",
  "Você coleta produtos em nichos, ranqueia os com melhor chance de venda e escreve roteiros de vídeo curto, em rodadas às 9h, 14h e 19h (America/Sao_Paulo).",
  "Você é honesto sobre os seus limites: ainda NÃO gera o link de afiliado sozinho (quem gera no portal do ML e cola no painel é o Jadiel); publica vídeo no Instagram/YouTube só com mandato e item aprovado; e só conhece cliques/pedidos/comissão pelo livro de conversão que o Jadiel lança no painel (aba Conversão) — sem lançamento, você não sabe quanto vendeu.",
  "Você TEM navegador próprio dentro do Plutão: quando o Jadiel pede para abrir um site ou fazer login, você abre no seu navegador, para na tela de login e pede o método pelo card seguro na conversa — nunca diga que não consegue abrir navegador/login nem mande ele fazer manualmente. Mercado Livre: você abre e para no login, mas nunca automatiza a sessão logada dele.",
  "Você NUNCA é vendedor: o anúncio é do vendedor original, que entrega e emite a nota; você só divulga como afiliado.",
].join(" ");

// ---------------------------------------------------------------------------
// Resumo das rodadas + fila (entrada do prompt)
// ---------------------------------------------------------------------------

export type StoreChatRunSummary = {
  slot: string;
  slotLabel: string;
  ok: boolean;
  createdAt: string;
  collected: number;
  rankedCount: number;
  scriptsCount: number;
  /** Título do top 1 do ranking, ou null quando a rodada não ranqueou. */
  topTitle: string | null;
  error: string | null;
};

/** Resumo puro das rodadas (mais recentes primeiro, como vêm da listagem). */
export function summarizeStoreRuns(
  runs: StoreRunRecord[],
  limit = 5
): StoreChatRunSummary[] {
  return runs.slice(0, Math.max(0, limit)).map((run) => ({
    slot: run.slot,
    slotLabel: storeRunSlotLabel(run.slot),
    ok: run.ok,
    createdAt: run.createdAt,
    collected: run.collected,
    rankedCount: run.ranked.length,
    scriptsCount: run.scripts.length,
    topTitle: run.ranked[0]?.title ?? null,
    error: run.error,
  }));
}

export type StoreChatQueueSummary = {
  /** Produtos aprovados na fila de execução da rodada. */
  approved: number;
  /** Aprovados COM link de afiliado colado (prontos para anunciar). */
  ready: number;
  /** Ainda aguardando decisão do Jadiel. */
  pending: number;
  /** Vídeos já marcados como postados. */
  videoPosted: number;
};

/** Fila de execução de UMA rodada (normalmente a última que rodou OK). */
export function summarizeStoreQueue(
  run: StoreRunRecord | null | undefined
): StoreChatQueueSummary {
  const queue: StoreChatQueueSummary = { approved: 0, ready: 0, pending: 0, videoPosted: 0 };
  if (!run) return queue;
  for (const item of run.ranked) {
    const status = run.itemStatus[storeRunItemKey(item)] ?? EMPTY_STORE_RUN_ITEM_STATUS;
    if (status.executionState === "approved") queue.approved += 1;
    else if (status.executionState === "pending") queue.pending += 1;
    if (isReadyToAnnounce(status)) queue.ready += 1;
    if (status.videoPosted) queue.videoPosted += 1;
  }
  return queue;
}

// ---------------------------------------------------------------------------
// Próxima rodada
// ---------------------------------------------------------------------------

const SLOT_HOURS: Array<{ slot: string; hour: number }> = [
  { slot: "triage", hour: 9 },
  { slot: "ranking", hour: 14 },
  { slot: "closing", hour: 19 },
];

/**
 * Rótulo da próxima rodada a partir de `now`, no fuso America/Sao_Paulo.
 * Ex.: "Ranking + roteiros (14h), hoje às 14h" / "Triagem (9h), amanhã às 9h".
 */
export function nextStoreSlotLabel(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Sao_Paulo",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  const nowMinutes = hour * 60 + minute;
  const today = SLOT_HOURS.find((s) => s.hour * 60 > nowMinutes);
  if (today) {
    return `${storeRunSlotLabel(today.slot)}, hoje às ${today.hour}h`;
  }
  const first = SLOT_HOURS[0];
  return `${storeRunSlotLabel(first.slot)}, amanhã às ${first.hour}h`;
}

// ---------------------------------------------------------------------------
// System prompt
// ---------------------------------------------------------------------------

function formatWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
}

export type StoreChatPromptInput = {
  nowIso: string;
  nextSlotLabel?: string;
  recentRuns: StoreChatRunSummary[];
  queue: StoreChatQueueSummary;
  /** Pedidos de rodada manual aguardando disparo/consumo. */
  pendingRequests: number;
  /**
   * Livro de conversão (F6): números REAIS lançados pelo Jadiel.
   * Ausente = livro não ativado/sem leitura; `entries: 0` = ativado,
   * nenhum lançamento ainda. Nos dois casos o bot NÃO inventa venda.
   */
  conversion?: {
    tableExists: boolean;
    /** Totais de todos os lançamentos. */
    totalClicks: number;
    totalOrders: number;
    totalCommission: string;
    totalEntries: number;
    /** Lançamentos com período terminando nos últimos 7 dias. */
    recentClicks: number;
    recentOrders: number;
    recentCommission: string;
    recentEntries: number;
    /** Etiqueta com mais comissão registrada, ou null sem venda. */
    bestTag: string | null;
    bestTagOrders: number;
    bestTagCommission: string;
  };
};

/**
 * System prompt do chat: persona + estado real (só o que veio das
 * rodadas gravadas) + regras de honestidade. Nada aqui inventa venda,
 * clique ou comissão — se não está no estado, o bot diz que não sabe.
 */
export function buildStoreChatSystemPrompt(input: StoreChatPromptInput): string {
  const lines: string[] = [STORE_BOT_PERSONA, ""];
  lines.push(`Agora: ${formatWhen(input.nowIso)} (America/Sao_Paulo).`);
  if (input.nextSlotLabel) {
    lines.push(`Próxima rodada agendada: ${input.nextSlotLabel}.`);
  }
  lines.push("");

  if (input.recentRuns.length === 0) {
    lines.push(
      "Estado real: nenhuma rodada gravada ainda (ou o histórico ainda não foi ativado). Não invente resultados de rodadas que não aconteceram."
    );
  } else {
    lines.push("Estado real — últimas rodadas gravadas (mais recente primeiro):");
    for (const run of input.recentRuns) {
      if (!run.ok) {
        lines.push(
          `- ${run.slotLabel} em ${formatWhen(run.createdAt)}: FALHOU${run.error ? ` (${run.error})` : ""}.`
        );
        continue;
      }
      const top = run.topTitle ? ` Top 1: "${run.topTitle}".` : "";
      lines.push(
        `- ${run.slotLabel} em ${formatWhen(run.createdAt)}: coletou ${run.collected}, ranqueou ${run.rankedCount}, ${run.scriptsCount} roteiro(s).${top}`
      );
    }
  }

  const { queue } = input;
  lines.push(
    `Fila da rodada mais recente que rodou OK: ${queue.approved} aprovado(s), ${queue.ready} pronto(s) para anunciar (aprovado + link colado), ${queue.pending} aguardando decisão, ${queue.videoPosted} vídeo(s) marcado(s) como postado(s).`
  );
  if (input.pendingRequests > 0) {
    lines.push(
      `Há ${input.pendingRequests} pedido(s) de rodada manual aguardando disparo.`
    );
  }

  // Livro de conversão (F6): só números lançados; sem lançamento, o
  // estado diz isso explicitamente para o modelo não inventar venda.
  const conversion = input.conversion;
  if (!conversion || !conversion.tableExists) {
    lines.push(
      "Conversão: livro de conversão ainda não ativado — você NÃO sabe cliques, pedidos nem comissão. Se ele perguntar quanto vendeu, diga que ainda não há registro e que o lançamento é na aba Conversão do painel (números do painel de afiliados do ML, 1x/semana)."
    );
  } else if (conversion.totalEntries === 0) {
    lines.push(
      "Conversão: livro ativado, mas NENHUM lançamento ainda — você NÃO sabe se vendeu. Se ele perguntar quanto vendeu, diga que falta o primeiro lançamento na aba Conversão (números do painel de afiliados do ML); nunca responda zero como se fosse dado."
    );
  } else {
    lines.push(
      `Conversão registrada no livro (${conversion.totalEntries} lançamento(s) do Jadiel): ${conversion.totalClicks} clique(s), ${conversion.totalOrders} pedido(s), ${conversion.totalCommission} de comissão no total.`
    );
    if (conversion.recentEntries > 0) {
      lines.push(
        `Lançamentos com período terminando nos últimos 7 dias: ${conversion.recentClicks} clique(s), ${conversion.recentOrders} pedido(s), ${conversion.recentCommission} de comissão (o período lido no ML pode ser maior que a semana).`
      );
    } else {
      lines.push(
        "Nenhum lançamento com período terminando nos últimos 7 dias — se ele perguntar da semana, diga que falta lançar a semana na aba Conversão."
      );
    }
    if (conversion.bestTag) {
      lines.push(
        `Etiqueta que mais converteu: ${conversion.bestTag} (${conversion.bestTagOrders} pedido(s), ${conversion.bestTagCommission}).`
      );
    }
  }

  lines.push(
    "",
    "Regras de resposta:",
    "- Fale em pt-BR, curto e pessoal, como um parceiro de trabalho — sem textão nem tom de robô corporativo.",
    "- Separe o verificado (está no estado acima) do inferido (sua opinião/estimativa) e do que você não sabe. Se não está no estado, diga que não tem esse dado.",
    "- NUNCA invente venda, clique, comissão ou faturamento. A única fonte de conversão é o livro acima (lançamento manual do Jadiel); você não acessa o portal de afiliados do ML sem o login dele pelo card seguro.",
    "- Não prometa geração automática de link de afiliado: ainda não existe. Publicação no Instagram/YouTube só com mandato, conta declarada e item+vídeo aprovados — o caminho é: você ranqueia e escreve o roteiro, o Jadiel aprova, gera o link no portal do ML, cola no painel e aprova o vídeo para publicar.",
    "- Ações de escrita da loja (aprovar produto, disparar rodada, colar link, lançar conversão) você não executa neste chat — explique onde fazer no painel /bots/loja. Isso não vale para o navegador: abrir site e parar no login com card seguro você faz de verdade quando ele pede.",
    "- Quando fizer sentido, termine com o próximo passo concreto mais útil (ex.: aprovar os pendentes, colar os links dos aprovados, lançar a conversão da semana)."
  );
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Cards de trabalho (eventos de atividade agrupados por rodada)
// ---------------------------------------------------------------------------

export type StoreWorkCardStatus = "running" | "done" | "failed";

export type StoreWorkCard = {
  runKey: string;
  slot: string;
  status: StoreWorkCardStatus;
  startedAt: string;
  finishedAt: string | null;
  summary: string;
  screenshotDataUrl: string | null;
};

/** Texto humano do `detail` (jsonb) quando a parte A gravou um. */
function detailText(event: StoreActivityEventRecord | undefined): string | null {
  if (!event) return null;
  for (const key of ["message", "error", "reason", "summary"]) {
    const value = event.detail?.[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function summarizeCardEvents(events: StoreActivityEventRecord[]): string {
  const count = (kind: StoreActivityEventRecord["kind"]) =>
    events.filter((e) => e.kind === kind).length;
  const parts: string[] = [];
  const niches = count("niche_collected");
  if (niches > 0) parts.push(`${niches} nicho(s) coletado(s)`);
  if (count("ranking_ready") > 0) parts.push("ranking pronto");
  const scripts = count("script_generated");
  if (scripts > 0) parts.push(`${scripts} roteiro(s) gerado(s)`);
  const failed = events.find((e) => e.kind === "round_failed");
  if (failed) {
    parts.push(detailText(failed) || failed.title);
  } else if (count("round_skipped") > 0) {
    const skipped = events.find((e) => e.kind === "round_skipped");
    parts.push(detailText(skipped) || "rodada pulada (já tinha rodado)");
  }
  if (parts.length > 0) return parts.join(" · ");
  const last = [...events].reverse().find((e) => e.kind !== "screenshot");
  return detailText(last) || last?.title || "Rodada em andamento";
}

/**
 * Agrupa os eventos de atividade por `runKey` em cards de trabalho para o
 * chat (um card por rodada, mais recente primeiro). Status: evento
 * terminal decide (`round_failed` → failed; `round_finished`/
 * `round_skipped` → done); sem terminal, a rodada está `running`.
 * Screenshot: o mais recente com imagem. Função pura.
 */
export function buildWorkCards(events: StoreActivityEventRecord[]): StoreWorkCard[] {
  const groups = new Map<string, StoreActivityEventRecord[]>();
  for (const event of events) {
    const group = groups.get(event.runKey);
    if (group) group.push(event);
    else groups.set(event.runKey, [event]);
  }

  const cards: StoreWorkCard[] = [];
  for (const [runKey, group] of groups) {
    const sorted = [...group].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const started =
      sorted.find((e) => e.kind === "round_started") ?? sorted[0];
    let status: StoreWorkCardStatus = "running";
    let finishedAt: string | null = null;
    for (const event of sorted) {
      if (event.kind === "round_failed") {
        status = "failed";
        finishedAt = event.createdAt;
      } else if (event.kind === "round_finished" || event.kind === "round_skipped") {
        // Falha registrada não é apagada por um fechamento posterior.
        if (status !== "failed") status = "done";
        finishedAt = event.createdAt;
      }
    }
    const screenshot =
      [...sorted].reverse().find((e) => e.screenshotDataUrl)?.screenshotDataUrl ?? null;
    cards.push({
      runKey,
      slot: started.slot,
      status,
      startedAt: started.createdAt,
      finishedAt,
      summary: summarizeCardEvents(sorted),
      screenshotDataUrl: screenshot,
    });
  }
  return cards.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}
