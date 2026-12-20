/**
 * Tipos e helpers de cliente para o hub `/bots` e o seletor do Chat.
 * Nenhuma regra de autorização mora aqui — o servidor é a fonte de verdade.
 */
import { PRESET_MODELS } from "@plutao/domain";
import type { BotStatus } from "./constants";
import type { BotToolSummary } from "./toolSummary";

export type { BotToolSummary };

export type BotListItem = {
  id: string;
  name: string;
  description: string | null;
  avatar: string | null;
  avatarUrl?: string | null;
  handle?: string | null;
  autonomyLevel?: string;
  operationalStatus?: BotOperationalStatusDTO | null;
  tools: string[];
  /** Derivado no servidor (toolSummary): allowlist + executor real. */
  toolSummary?: BotToolSummary;
  model: string | null;
  memoryEnabled: boolean;
  welcomeMessage: string | null;
  isFavorite: boolean;
  isArchived: boolean;
  status: BotStatus | string;
  createdAt?: string | null;
  updatedAt?: string | null;
};

export type BotOperationalStatusDTO = {
  botId: string;
  availability: "busy" | "available";
  runningMissions: number;
  /** Missões + tarefa do run (navegador/login) — contador único. */
  activeExecutions?: number;
  pendingApprovalMissions: number;
  failedMissions: number;
  completedMissions: number;
  totalMissions: number;
  presence?: {
    label: string;
    tone: string;
    waitingLogin: boolean;
    executing?: boolean;
    cancelledWait?: boolean;
    runStatus: string | null;
    objective: string | null;
    lastGateClosed?: { outcome: string; at: string } | null;
  };
  lastReport: {
    id: string;
    body: string;
    missionId: string | null;
    createdAt: string | null;
  } | null;
};

export type BotKnowledgeEntryDTO = { id: string; title: string; content: string };

export type BotDetail = BotListItem & {
  instructions: string | null;
  knowledge: BotKnowledgeEntryDTO[];
  kind: string;
};

export type BotDiagnosisDTO = {
  botId: string;
  botName: string;
  ok: boolean;
  checks: Array<{ id: string; label: string; status: "ok" | "warn" | "error"; detail: string }>;
  plan: string[];
  warnings: string[];
  executedTools: false;
  testedAt: string;
};

/** Modelos de nuvem do catálogo (os locais não servem para um bot). */
export function cloudModelOptions(): Array<{ id: string; name: string }> {
  return PRESET_MODELS.filter((model) => model.providerType === "cloud").map((model) => ({
    id: model.id,
    name: model.name,
  }));
}

/** Rótulo curto do modelo na UI ("Padrão da conta" quando null). */
export function modelLabel(model: string | null): string {
  if (!model) return "Modelo padrão";
  const tail = model.split("/").pop() ?? model;
  return tail;
}

export function statusLabel(bot: Pick<BotListItem, "isArchived" | "status">): string {
  if (bot.isArchived || bot.status === "archived") return "Arquivado";
  if (bot.status === "draft") return "Rascunho";
  return "Ativo";
}

export async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data?.error || `Falha na requisição (${res.status})`);
  }
  return data;
}
