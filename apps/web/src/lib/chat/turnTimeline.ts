/**
 * Timeline do turno a partir dos eventos REAIS (action/observation),
 * não de texto genérico de raciocínio.
 *
 * Causa da timeline genérica na bateria: o fluxo do navegador emite
 * `tool_result` SEM `tool_start` prévio (action+observation num evento
 * só) e o cliente descartava o resultado por não achar o tool_call;
 * depois o `done` do navegador trazia `steps` como string[] e o
 * cliente substituía os passos estruturados por strings, apagando a
 * timeline inteira ("Como eu pensei" sem nenhum passo do navegador).
 *
 * Regras aqui:
 *  - tool_result órfão vira passo de ferramenta (observation real);
 *  - status do servidor normalizado ("success" → "ok");
 *  - done.steps string[] são detalhes reais: entram como passos de
 *    timeline deduplicados, nunca apagam o que já foi exibido;
 *  - done.steps estruturado só substitui se trouxer passos de verdade;
 *  - a timeline exibida junta reasoning + observações de ferramenta
 *    sem repetir o mesmo texto.
 */
import type { ToolCallItem } from "@/components/chat/ActionCards";
import type { ReasoningStepItem } from "@/components/chat/ReasoningBlock";
import { humanizeActivityText } from "./humanizeActivity";

export type TimelineStep =
  | { type: "reasoning"; reasoning: ReasoningStepItem }
  | { type: "tool_call"; toolCall: ToolCallItem }
  | { type: "artifact"; artifact: { id: string; name: string; type: string } };

const TOOL_STATUSES: readonly ToolCallItem["status"][] = [
  "executing",
  "ok",
  "error",
  "GATE_PENDING",
  "approved",
  "executed",
  "rejected",
  "failed",
];

export function normalizeToolStatus(raw: unknown): ToolCallItem["status"] {
  if (raw === "success") return "ok";
  return (TOOL_STATUSES as readonly string[]).includes(String(raw))
    ? (raw as ToolCallItem["status"])
    : "ok";
}

/** Passo de raciocínio sem duplicar id nem texto já exibido. */
export function appendReasoningStep(
  steps: readonly TimelineStep[],
  step: ReasoningStepItem
): TimelineStep[] {
  const text = step.text?.trim();
  if (!text) return [...steps];
  const duplicate = steps.some(
    (s) =>
      s.type === "reasoning" &&
      ((step.id && s.reasoning.id === step.id) || s.reasoning.text.trim() === text)
  );
  if (duplicate) return [...steps];
  return [...steps, { type: "reasoning", reasoning: { ...step, text } }];
}

export type ToolResultEvent = {
  id?: unknown;
  provider?: unknown;
  capability?: unknown;
  status?: unknown;
  summaryInput?: unknown;
  summaryOutput?: unknown;
  fullInput?: unknown;
  fullOutput?: unknown;
  durationMs?: unknown;
  gateId?: string;
};

/**
 * Observation de ferramenta: atualiza o tool_call aberto (action) ou
 * cria o passo quando o resultado chega órfão (navegador emite
 * action+observation juntos). Nunca descarta evento real.
 */
export function upsertToolResult(
  steps: readonly TimelineStep[],
  event: ToolResultEvent
): TimelineStep[] {
  const id = typeof event.id === "string" && event.id ? event.id : `tool-${steps.length}`;
  const patch: Partial<ToolCallItem> = {
    status: normalizeToolStatus(event.status),
    ...(typeof event.provider === "string" && event.provider
      ? { provider: event.provider }
      : {}),
    ...(typeof event.capability === "string" && event.capability
      ? { capability: event.capability }
      : {}),
    ...(typeof event.summaryOutput === "string"
      ? { summaryOutput: event.summaryOutput }
      : {}),
    ...(event.fullInput !== undefined ? { fullInput: event.fullInput } : {}),
    ...(event.fullOutput !== undefined ? { fullOutput: event.fullOutput } : {}),
    ...(typeof event.durationMs === "number" ? { durationMs: event.durationMs } : {}),
    ...(event.gateId ? { gateId: event.gateId } : {}),
  };
  let found = false;
  const next = steps.map((step) => {
    if (step.type === "tool_call" && step.toolCall.id === id) {
      found = true;
      return { ...step, toolCall: { ...step.toolCall, ...patch } };
    }
    return step;
  });
  if (found) return next;
  return [
    ...next,
    {
      type: "tool_call",
      toolCall: {
        id,
        provider: typeof event.provider === "string" && event.provider ? event.provider : "computer",
        capability:
          typeof event.capability === "string" && event.capability
            ? event.capability
            : "browser_step",
        summaryInput: typeof event.summaryInput === "string" ? event.summaryInput : undefined,
        ...patch,
      } as ToolCallItem,
    },
  ];
}

function isStructuredStep(value: unknown): value is TimelineStep {
  if (!value || typeof value !== "object") return false;
  const step = value as Record<string, unknown>;
  if (step.type === "reasoning") {
    const reasoning = step.reasoning as Record<string, unknown> | undefined;
    return typeof reasoning?.text === "string" && reasoning.text.trim().length > 0;
  }
  if (step.type === "tool_call") {
    const toolCall = step.toolCall as Record<string, unknown> | undefined;
    return typeof toolCall?.id === "string";
  }
  return step.type === "artifact";
}

/**
 * Merge do evento `done`: o que já foi exibido ao vivo é a base.
 * - steps string[] (detalhes reais do navegador) entram deduplicados;
 * - steps estruturados substituem só se trouxerem ao menos um passo
 *   real de ferramenta/raciocínio (senão apagariam a timeline viva);
 * - qualquer outra forma mantém os passos atuais.
 */
export function mergeDoneSteps(
  current: readonly TimelineStep[],
  doneSteps: unknown
): TimelineStep[] {
  if (!Array.isArray(doneSteps) || doneSteps.length === 0) return [...current];
  if (doneSteps.every((s) => typeof s === "string")) {
    let merged = [...current];
    doneSteps.forEach((text, index) => {
      merged = appendReasoningStep(merged, {
        id: `done-step-${index}`,
        index,
        text: String(text),
      });
    });
    return merged;
  }
  const structured = doneSteps.filter(isStructuredStep);
  if (structured.length === 0) return [...current];
  // Estruturado do servidor vence, mas observações vivas que ele não
  // conhece (ex.: passo do navegador) não somem da timeline.
  const knownIds = new Set(
    structured.flatMap((s) =>
      s.type === "tool_call" ? [s.toolCall.id] : s.type === "reasoning" ? [s.reasoning.id] : []
    )
  );
  const extras = current.filter(
    (s) =>
      (s.type === "tool_call" && !knownIds.has(s.toolCall.id)) ||
      (s.type === "reasoning" && !knownIds.has(s.reasoning.id))
  );
  return [...structured, ...extras];
}

/**
 * Passos exibidos em "Como eu pensei": reasoning real + observações
 * das ferramentas (o que o navegador/conector fez de verdade), na
 * ordem dos eventos e sem repetir texto.
 */
export function deriveTimelineReasoning(
  steps: readonly TimelineStep[] | undefined
): ReasoningStepItem[] {
  if (!steps) return [];
  const seen = new Set<string>();
  const timeline: ReasoningStepItem[] = [];
  for (const step of steps) {
    let item: ReasoningStepItem | null = null;
    if (step.type === "reasoning" && step.reasoning.text.trim()) {
      item = { ...step.reasoning, text: humanizeActivityText(step.reasoning.text) };
    } else if (step.type === "tool_call") {
      const observation =
        step.toolCall.summaryOutput?.trim() ||
        (typeof step.toolCall.fullOutput === "string"
          ? step.toolCall.fullOutput.trim()
          : "");
      if (observation) {
        const text = humanizeActivityText(observation);
        // Dump interno (model/org/tool) humanizado vira frase genérica
        // de registro: não é observação real, não entra na timeline.
        if (!text.startsWith("Registrei o resultado da ação")) {
          item = {
            id: `observation-${step.toolCall.id}`,
            index: timeline.length,
            text,
          };
        }
      }
    }
    if (!item) continue;
    const key = item.text.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    timeline.push(item);
  }
  return timeline;
}
