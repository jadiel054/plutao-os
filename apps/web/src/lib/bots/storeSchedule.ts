/**
 * Bot Loja v1 — agenda e orçamento (Groq free, 1 bot por vez).
 *
 * Documento de referência: ~/workspace/plutao/bot-loja-v1.md (versão Groq-only).
 *
 * 3 rodadas por dia, America/Sao_Paulo, disparadas pelo Cloud Scheduler no
 * worker (e2-micro) — nada roda 24h:
 *   09h triagem   — modelo 20B barato, top 20 por nicho
 *   14h ranking   — modelo 120B SÓ no top 5 + 1 roteiro de vídeo por
 *                   produto do top 5 (run #16 mostrou que só os 2
 *                   primeiros não bastam: o top 5 inteiro vira conteúdo)
 *   19h fechamento — modelo 120B, pouco, ranking do dia + próximos 5
 *
 * Modelos Groq (2026-12-10): a Groq DESLIGOU `llama-3.1-8b-instant` e
 * `llama-3.3-70b-versatile` em 2026-08-16 (free/developer tier) e recomenda
 * `openai/gpt-oss-20b` e `openai/gpt-oss-120b`. Os gpt-oss são modelos de
 * raciocínio: os tokens de raciocínio contam no orçamento de conclusão
 * (ver `client.ts`), por isso a reserva por chamada subiu para 6k.
 *
 * Orçamento diário (teto PRÓPRIO do app, conservador — não é o limite da
 * Groq; serve para nunca estourar o free):
 *   openai/gpt-oss-20b:    500k tokens/dia  (rodada usa ~30–50k)
 *   openai/gpt-oss-120b:   100k tokens/dia  (rodada usa ~45–60k)
 * O 120B é o gargalo: nunca reanalisar os 20 com ele. Se bater 429 no 120B,
 * o runner cai para o 20B na hora e continua — não para a rodada.
 *
 * Afiliado vs vendedor (separação obrigatória, corrigida pelo Jadiel):
 * o bot trabalha SÓ como afiliado — o anúncio já existe e é do vendedor
 * original; quem entrega e emite nota é ele. O bot NUNCA cria anúncio de
 * vendedor nem vende com estoque/envio/nota. Antes da PRIMEIRA rodada, o
 * produto teste que ativou a conta de vendedor no ML precisa estar pausado
 * ou excluído, a elegibilidade de Afiliados ML confirmada e a conta de
 * Afiliado Shopee criada — o runner recusa rodar sem a confirmação humana
 * (`checkStoreRunPreconditions`).
 */

export type StoreSlotId = "triage" | "ranking" | "closing";

export type StoreSlot = {
  id: StoreSlotId;
  /** Hora local (America/Sao_Paulo) em que o Scheduler dispara. */
  hour: number;
  label: string;
  model: "openai/gpt-oss-20b" | "openai/gpt-oss-120b";
  fallbackModel: "openai/gpt-oss-20b";
  /** Teto de tokens do modelo principal nesta rodada. */
  tokenBudget: number;
  /** Máx. de chamadas de modelo nesta rodada. */
  maxCalls: number;
};

export const STORE_TIMEZONE = "America/Sao_Paulo";

export const GROQ_DAILY_BUDGETS = {
  "openai/gpt-oss-20b": 500_000,
  "openai/gpt-oss-120b": 100_000,
} as const;

export const STORE_SLOTS: StoreSlot[] = [
  {
    id: "triage",
    hour: 9,
    label: "Triagem da manhã",
    model: "openai/gpt-oss-20b",
    fallbackModel: "openai/gpt-oss-20b",
    tokenBudget: 50_000,
    maxCalls: 25,
  },
  {
    id: "ranking",
    hour: 14,
    label: "Ranking + roteiros",
    model: "openai/gpt-oss-120b",
    fallbackModel: "openai/gpt-oss-20b",
    tokenBudget: 25_000,
    maxCalls: 10,
  },
  {
    id: "closing",
    hour: 19,
    label: "Fechamento do dia",
    model: "openai/gpt-oss-120b",
    fallbackModel: "openai/gpt-oss-20b",
    tokenBudget: 20_000,
    maxCalls: 8,
  },
];

export const STORE_NICHES = [
  { id: "casa-util", label: "Casa útil", priceMin: 49, priceMax: 199 },
  { id: "tech-barato", label: "Tech barato", priceMin: 49, priceMax: 199 },
  { id: "beleza", label: "Beleza", priceMin: 49, priceMax: 199 },
  { id: "fitness", label: "Fitness", priceMin: 49, priceMax: 199 },
] as const;

/**
 * Qual rodada corresponde a esta hora local? O Scheduler dispara na hora
 * cheia; tolerância de 59 min (09:00–09:59 → triage). Fora das 3 janelas,
 * retorna null — o bot não roda fora de horário.
 */
export function resolveStoreSlot(date: Date, timeZone = STORE_TIMEZONE): StoreSlot | null {
  const hour = Number(
    new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hour12: false }).format(date)
  ) % 24;
  return STORE_SLOTS.find((s) => s.hour === hour) ?? null;
}

/**
 * Tolerância para disparo atrasado do agendador (frente do agendamento,
 * 2026-12-11): o `schedule` do GitHub Actions atrasa e descarta disparos
 * sob carga — pior no topo da hora (documentação do GitHub) — e em
 * 2026-12-11 NENHUMA das 3 rodadas disparou; a única execução do dia foi
 * um disparo atrasado às 01:57 recusado pela guarda de slot. Com a
 * tolerância, um disparo que chega até `STORE_SLOT_TOLERANCE_HOURS` horas
 * depois da hora do slot ainda roda AQUELE slot (09:00–11:59 → triage,
 * 14:00–16:59 → ranking, 19:00–21:59 → closing); fora disso, null — o
 * chamador pula sem erro em vez de falhar vermelho. A deduplicação
 * (`hasRecentOkStoreRun`) impede a rodada de rodar duas vezes quando
 * mais de uma tentativa redundante dispara.
 */
export const STORE_SLOT_TOLERANCE_HOURS = 2;

export function resolveStoreSlotWithTolerance(
  date: Date,
  timeZone = STORE_TIMEZONE
): StoreSlot | null {
  const hour = Number(
    new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hour12: false }).format(date)
  ) % 24;
  return (
    STORE_SLOTS.find(
      (s) => hour >= s.hour && hour <= s.hour + STORE_SLOT_TOLERANCE_HOURS
    ) ?? null
  );
}

/**
 * Pré-condições humanas da v1 (não verificáveis automaticamente — o código
 * NÃO inventa que elas foram cumpridas). A rodada só roda com
 * `PLUTAO_STORE_PRECONDITIONS_OK=true` no worker ou `confirmPreconditions`
 * explícito na chamada. Sem isso, o runner recusa com
 * STORE_PRECONDITIONS_NOT_CONFIRMED.
 */
export const STORE_PRECONDITIONS = [
  "Produto teste que ativou a conta de vendedor no ML está PAUSADO ou EXCLUÍDO (ninguém compra sem querer).",
  "Elegibilidade de Afiliados ML confirmada no painel Afiliados e Criadores.",
  "Conta de Afiliado Shopee criada.",
  "GROQ_API_KEY ativa (sem exibir o valor).",
] as const;

export function checkStoreRunPreconditions(opts?: { confirmPreconditions?: boolean }): {
  ok: boolean;
  missing: string[];
} {
  const confirmed =
    opts?.confirmPreconditions === true || process.env.PLUTAO_STORE_PRECONDITIONS_OK === "true";
  return { ok: confirmed, missing: confirmed ? [] : [...STORE_PRECONDITIONS] };
}
