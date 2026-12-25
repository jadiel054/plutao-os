/**
 * Subagentes visíveis no chat principal (referência Manus, 2026-12-24).
 *
 * Fonte da verdade: missão REAL delegada a um bot (`missions.bot_id` +
 * missão-pai ou mensagem `delegation` na rede interna), ligada à
 * conversa. Nada aqui inventa subagente: sem missão delegada, sem
 * cartão. O run do condutor da conversa (runs/run_events, botId =
 * bot que conduz) NÃO é subagente e não entra — ele já aparece na
 * presença flutuante/card do navegador.
 *
 * Evidência só é apresentada como prova quando é resultado de
 * ferramenta produzido pelo executor (mesma regra de confiança da
 * #361); relato do próprio bot é rotulado como relatório, nunca como
 * evidência verificada. JSON cru/termo interno nunca vai à tela:
 * todo texto passa pelo humanizador central.
 */
import { humanizeActivityText } from "./humanizeActivity";
import { isTrustedToolResultEvidence } from "@/lib/missions/evidenceTrust";

export type SubagentState = "executando" | "ajudando" | "concluído" | "falhou";

export type SubagentActivityView = {
  /** Id da missão delegada (chave estável do cartão; nunca exibido). */
  id: string;
  botId: string;
  botName: string;
  botAvatar: string | null;
  botAvatarUrl: string | null;
  state: SubagentState;
  /** Fase/espera nomeada em português simples (ex.: "verificando o resultado"). */
  detail: string;
  /** Objetivo ou papel da delegação, humanizado. */
  task: string;
  /** Resumo da evidência verificada, ou a ausência dela nomeada. */
  evidenceSummary: string;
  /** Relatório do bot / motivo da falha, quando existe. */
  resultSummary: string | null;
  updatedAt: string | null;
};

export type SubagentMissionRow = {
  id: string;
  botId: string | null;
  objective: string;
  status: string;
  currentState: string | null;
  delegationRole: string | null;
  parentMissionId: string | null;
  evidence: unknown;
  errors: unknown;
  updatedAt: Date | string | null;
};

const EXECUTING_STATES = new Set([
  "UNDERSTANDING",
  "PLANNING",
  "EXECUTING",
  "VERIFYING",
  "CORRECTING",
  "RUNNING",
  "IN_PROGRESS",
]);

const PHASE_DETAILS: Record<string, string> = {
  UNDERSTANDING: "entendendo a parte dele na tarefa",
  PLANNING: "planejando a parte dele na tarefa",
  EXECUTING: "executando a parte dele na tarefa",
  VERIFYING: "verificando o resultado antes de entregar",
  CORRECTING: "corrigindo o que não passou na verificação",
  RUNNING: "executando a parte dele na tarefa",
  IN_PROGRESS: "executando a parte dele na tarefa",
  CREATED: "na fila para ajudar nesta tarefa",
  PENDING: "na fila para ajudar nesta tarefa",
  QUEUED: "na fila para ajudar nesta tarefa",
  BLOCKED: "parado num bloqueio — o motivo aparece no relatório dele",
  WAITING_APPROVAL: "esperando sua aprovação para continuar",
  WAITING_HUMAN: "esperando você para continuar",
  WAITING_HUMAN_LOGIN: "esperando seu login para continuar",
  WAITING_LOGIN: "esperando seu login para continuar",
  COMPLETED: "entregou a parte dele",
  FAILED: "não conseguiu concluir a parte dele",
  CANCELLED: "a parte dele foi cancelada",
  CANCELED: "a parte dele foi cancelada",
  INCONCLUSIVE: "terminou sem prova suficiente do resultado",
};

export function subagentStateOf(rawState: string | null | undefined): {
  state: SubagentState;
  detail: string;
} {
  const key = String(rawState ?? "").trim().toUpperCase();
  if (EXECUTING_STATES.has(key)) {
    return { state: "executando", detail: PHASE_DETAILS[key] };
  }
  if (key === "COMPLETED") return { state: "concluído", detail: PHASE_DETAILS[key] };
  if (key === "FAILED" || key === "CANCELLED" || key === "CANCELED" || key === "INCONCLUSIVE") {
    return { state: "falhou", detail: PHASE_DETAILS[key] };
  }
  if (PHASE_DETAILS[key]) return { state: "ajudando", detail: PHASE_DETAILS[key] };
  // Estado legado/desconhecido: a delegação é real, o estado não foi
  // confirmado — nomeia isso em vez de fingir execução.
  return { state: "ajudando", detail: "ajudando nesta tarefa — estado ainda não confirmado" };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function cleanSummary(raw: string, maxLength = 200): string {
  // Evidência do executor nasce "tool:<nome> → <saída>": o prefixo é
  // termo interno, a saída é o fato. Só a saída, humanizada, vai à tela.
  const withoutToolPrefix = raw.replace(/^\s*tool:[^\s→]+(?:\s+error)?\s*(?:→|:)\s*/i, "");
  return humanizeActivityText(withoutToolPrefix, { maxLength });
}

/** Resumo honesto da evidência: só resultado produzido pelo executor conta como prova. */
export function summarizeSubagentEvidence(evidence: unknown): string {
  const items = Array.isArray(evidence) ? evidence : [];
  const trusted = items
    .map(asRecord)
    .filter((item): item is Record<string, unknown> => item !== null)
    .filter((item) => isTrustedToolResultEvidence(item));
  if (trusted.length === 0) {
    return "Sem evidência verificada registrada ainda.";
  }
  const latest = trusted[trusted.length - 1];
  const content = typeof latest.content === "string" ? cleanSummary(latest.content) : "";
  const count =
    trusted.length === 1 ? "1 evidência verificada" : `${trusted.length} evidências verificadas`;
  return content ? `${count}. Última: ${content}` : `${count} registrada(s).`;
}

function summarizeErrors(errors: unknown): string | null {
  const items = Array.isArray(errors) ? errors : [];
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    const raw =
      typeof item === "string"
        ? item
        : (() => {
            const record = asRecord(item);
            if (!record) return "";
            for (const key of ["message", "content", "error", "detail"]) {
              if (typeof record[key] === "string" && (record[key] as string).trim()) {
                return record[key] as string;
              }
            }
            return "";
          })();
    const cleaned = raw ? cleanSummary(raw) : "";
    if (cleaned) return cleaned;
  }
  return null;
}

export function projectSubagentActivity(input: {
  mission: SubagentMissionRow;
  bot: { name: string; avatar: string | null; avatarUrl: string | null } | null;
  /** Relatório final do bot (bot_messages kind=report), quando existe. */
  reportBody?: string | null;
}): SubagentActivityView | null {
  const { mission, bot } = input;
  if (!mission.botId || !bot?.name?.trim()) return null;
  const { state, detail } = subagentStateOf(mission.currentState ?? mission.status);
  const taskSource = mission.delegationRole?.trim() || mission.objective;
  const report = input.reportBody ? cleanSummary(input.reportBody, 240) : "";
  const errorSummary = state === "falhou" ? summarizeErrors(mission.errors) : null;
  return {
    id: mission.id,
    botId: mission.botId,
    botName: bot.name.trim(),
    botAvatar: bot.avatar,
    botAvatarUrl: bot.avatarUrl,
    state,
    detail,
    task: humanizeActivityText(taskSource, { maxLength: 160 }) || "ajudando nesta tarefa",
    evidenceSummary: summarizeSubagentEvidence(mission.evidence),
    resultSummary: report
      ? `Relatório de ${bot.name.trim()}: ${report}`
      : errorSummary
        ? `Motivo registrado: ${errorSummary}`
        : null,
    updatedAt:
      mission.updatedAt instanceof Date
        ? mission.updatedAt.toISOString()
        : typeof mission.updatedAt === "string"
          ? mission.updatedAt
          : null,
  };
}

const STATE_ORDER: Record<SubagentState, number> = {
  executando: 0,
  ajudando: 1,
  "concluído": 2,
  falhou: 2,
};

/** Vivos primeiro (quem ajuda agora), terminais depois; recência dentro do grupo. */
export function sortSubagentActivity(
  views: readonly SubagentActivityView[]
): SubagentActivityView[] {
  return [...views].sort((a, b) => {
    const byState = STATE_ORDER[a.state] - STATE_ORDER[b.state];
    if (byState !== 0) return byState;
    return new Date(b.updatedAt ?? 0).getTime() - new Date(a.updatedAt ?? 0).getTime();
  });
}

const SUBAGENT_STATES: readonly SubagentState[] = ["executando", "ajudando", "concluído", "falhou"];

/**
 * Fronteira de leitura do cliente: payload malformado/legado nunca
 * derruba o chat nem vira cartão inventado — só entra item completo.
 */
export function normalizeSubagentActivityPayload(value: unknown): SubagentActivityView[] {
  const record = asRecord(value);
  const items = record && Array.isArray(record.subagents) ? record.subagents : [];
  const views: SubagentActivityView[] = [];
  for (const raw of items) {
    const item = asRecord(raw);
    if (!item) continue;
    if (
      typeof item.id !== "string" ||
      typeof item.botId !== "string" ||
      typeof item.botName !== "string" ||
      !item.botName.trim() ||
      typeof item.state !== "string" ||
      !SUBAGENT_STATES.includes(item.state as SubagentState)
    ) {
      continue;
    }
    views.push({
      id: item.id,
      botId: item.botId,
      botName: item.botName,
      botAvatar: typeof item.botAvatar === "string" ? item.botAvatar : null,
      botAvatarUrl: typeof item.botAvatarUrl === "string" ? item.botAvatarUrl : null,
      state: item.state as SubagentState,
      detail: typeof item.detail === "string" ? item.detail : "",
      task: typeof item.task === "string" ? item.task : "",
      evidenceSummary: typeof item.evidenceSummary === "string" ? item.evidenceSummary : "",
      resultSummary: typeof item.resultSummary === "string" ? item.resultSummary : null,
      updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : null,
    });
  }
  return views;
}
