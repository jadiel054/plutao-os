/**
 * Bot Loja — vídeos da fila de execução (F3 do executor), tipos e lógica
 * pura client-safe. O servidor (`storeVideo.ts`) produz estes formatos;
 * o painel valida o payload com o parser defensivo abaixo (mesmo padrão
 * de `storeRunHistoryView.ts`).
 *
 * Motor entregue nesta fatia: template ffmpeg no runner (foto do produto
 * + movimento + TTS offline + legendas queimadas), no formato visual
 * "provador" (abertura de encomenda → produto em destaque → demonstração
 * → CTA). Modelo gerada animada é encaixe futuro atrás da mesma
 * interface — hoje não há API generativa gratuita contínua viável, e o
 * painel nomeia o motor com honestidade (`engine`).
 */

import {
  EMPTY_STORE_RUN_ITEM_STATUS,
  isReadyToAnnounce,
  storeRunItemKey,
  type StoreRunRecord,
} from "./storeRunHistoryView";

export type StoreVideoState =
  | "pending"
  | "rendering"
  | "generated"
  | "approved"
  | "rejected"
  | "failed";

export const STORE_VIDEO_STATES: StoreVideoState[] = [
  "pending",
  "rendering",
  "generated",
  "approved",
  "rejected",
  "failed",
];

export const STORE_VIDEO_STATE_LABELS: Record<StoreVideoState, string> = {
  pending: "Na fila de render",
  rendering: "Gerando vídeo…",
  generated: "Vídeo gerado",
  approved: "Vídeo aprovado",
  rejected: "Vídeo descartado",
  failed: "Falha ao gerar",
};

export type StoreVideoRecord = {
  id: string;
  runId: string;
  itemKey: string;
  slot: string;
  productTitle: string;
  productUrl: string | null;
  imageUrl: string | null;
  affiliateLink: string;
  tag: string;
  sellerName: string | null;
  priceCents: number;
  previousPriceCents: number | null;
  discountPercent: number | null;
  installments: { count: number; amount: number; interestFree?: boolean } | null;
  script: string;
  caption: string | null;
  state: StoreVideoState;
  engine: string | null;
  voice: string | null;
  videoUrl: string | null;
  renderMs: number | null;
  durationSec: number | null;
  sizeBytes: number | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
};

export type StoreVideosPayload = {
  tableExists: boolean;
  videos: StoreVideoRecord[];
};

/** Transições permitidas pelo painel (aprovar/descartar/pedir de novo). */
export function canTransitionStoreVideo(
  from: StoreVideoState,
  to: StoreVideoState
): boolean {
  if (from === to) return false;
  switch (to) {
    case "approved":
    case "rejected":
      return from === "generated";
    case "pending":
      return from === "failed" || from === "rejected";
    default:
      return false;
  }
}

/**
 * Itens da rodada elegíveis a vídeo: aprovados com link (prontos para
 * anunciar, F1) e com foto https (sem foto não há o que mostrar — o
 * painel diz o motivo em vez de gerar vídeo vazio). Pura.
 */
export type StoreVideoCandidate = {
  itemKey: string;
  title: string;
  eligible: boolean;
  reason: string | null;
};

export function storeVideoCandidates(run: StoreRunRecord): StoreVideoCandidate[] {
  return run.ranked.map((item) => {
    const itemKey = storeRunItemKey(item);
    const status = run.itemStatus[itemKey] ?? EMPTY_STORE_RUN_ITEM_STATUS;
    if (!isReadyToAnnounce(status)) {
      return {
        itemKey,
        title: item.title,
        eligible: false,
        reason: "Aprove o produto e cole o link de afiliado primeiro.",
      };
    }
    if (!item.imageUrl?.startsWith("https://")) {
      return {
        itemKey,
        title: item.title,
        eligible: false,
        reason: "Produto sem foto na coleta — sem matéria-prima para o vídeo.",
      };
    }
    return { itemKey, title: item.title, eligible: true, reason: null };
  });
}

/**
 * Linhas de narração/legenda a partir do roteiro: remove marcações de
 * cena entre colchetes/parênteses de direção, quebra em frases e limita
 * o total falado (~45s). O roteiro completo continua guardado; isto é
 * só o que a voz fala e a legenda mostra. Pura.
 */
export const MAX_STORE_VIDEO_NARRATION_CHARS = 700;

export function storeVideoNarrationLines(script: string): string[] {
  const spoken = script
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .filter((line) => !/^\[.*\]$/.test(line))
    .filter((line) => !/^(cena|imagem|visual|tela)\s*:/i.test(line))
    .map((line) => line.replace(/\[[^\]]*\]/g, "").trim())
    .filter((line) => line.length > 0)
    .join(" ");
  const sentences = spoken
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
  const lines: string[] = [];
  let total = 0;
  for (const sentence of sentences) {
    if (total + sentence.length > MAX_STORE_VIDEO_NARRATION_CHARS && lines.length > 0) {
      break;
    }
    lines.push(sentence);
    total += sentence.length + 1;
  }
  return lines;
}

/** Preço em centavos → "R$ 76,00" (pt-BR, sem depender de Intl no teste). */
export function formatStoreVideoPrice(cents: number): string {
  const reais = Math.floor(Math.abs(cents) / 100);
  const rest = Math.abs(cents) % 100;
  const grouped = String(reais).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `R$ ${grouped},${String(rest).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// Parser defensivo do payload (cliente)
// ---------------------------------------------------------------------------

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function parseStoreVideoRecord(value: unknown): StoreVideoRecord | null {
  const raw = asRecord(value);
  if (!raw) return null;
  const id = asString(raw.id);
  const runId = asString(raw.runId);
  const itemKey = asString(raw.itemKey);
  const state = STORE_VIDEO_STATES.find((candidate) => candidate === raw.state);
  if (!id || !runId || !itemKey || !state) return null;
  const installmentsRaw = asRecord(raw.installments);
  const installments =
    installmentsRaw &&
    asNumber(installmentsRaw.count) !== null &&
    asNumber(installmentsRaw.amount) !== null
      ? {
          count: asNumber(installmentsRaw.count) as number,
          amount: asNumber(installmentsRaw.amount) as number,
          interestFree: installmentsRaw.interestFree === true,
        }
      : null;
  return {
    id,
    runId,
    itemKey,
    slot: asString(raw.slot) ?? "",
    productTitle: asString(raw.productTitle) ?? "",
    productUrl: asString(raw.productUrl),
    imageUrl: asString(raw.imageUrl),
    affiliateLink: asString(raw.affiliateLink) ?? "",
    tag: asString(raw.tag) ?? "",
    sellerName: asString(raw.sellerName),
    priceCents: asNumber(raw.priceCents) ?? 0,
    previousPriceCents: asNumber(raw.previousPriceCents),
    discountPercent: asNumber(raw.discountPercent),
    installments,
    script: asString(raw.script) ?? "",
    caption: asString(raw.caption),
    state,
    engine: asString(raw.engine),
    voice: asString(raw.voice),
    videoUrl: asString(raw.videoUrl),
    renderMs: asNumber(raw.renderMs),
    durationSec: asNumber(raw.durationSec),
    sizeBytes: asNumber(raw.sizeBytes),
    error: asString(raw.error),
    createdAt: asString(raw.createdAt) ?? "",
    updatedAt: asString(raw.updatedAt) ?? "",
  };
}

export function parseStoreVideosBody(value: unknown): StoreVideosPayload | null {
  const raw = asRecord(value);
  if (!raw || typeof raw.tableExists !== "boolean" || !Array.isArray(raw.videos)) {
    return null;
  }
  const videos: StoreVideoRecord[] = [];
  for (const entry of raw.videos) {
    const parsed = parseStoreVideoRecord(entry);
    if (parsed) videos.push(parsed);
  }
  return { tableExists: raw.tableExists, videos };
}
