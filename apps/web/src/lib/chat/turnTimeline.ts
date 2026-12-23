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
  const text = typeof step.text === "string" ? step.text.trim() : "";
  if (!text) return [...steps];
  const duplicate = steps.some(
    (s) =>
      s.type === "reasoning" &&
      ((step.id && s.reasoning.id === step.id) || typeof s.reasoning.text === "string" && s.reasoning.text.trim() === text)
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

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function strOr(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value : fallback;
}

/**
 * Fronteira de leitura do histórico: `metadata` é jsonb arbitrário e
 * mensagem legada de conversa de bot pode trazer steps/trace fora da
 * forma atual (não-array, entrada null, toolCall sem capability,
 * summaryOutput não-string). Copiar cru para o estado derrubava o
 * render inteiro do /chat?bot= (crash reproduzido em produção).
 * Aqui só entra passo bem-formado; campo faltante ganha padrão seguro
 * e o resto é descartado — nunca lança.
 */
export function normalizeLoadedToolCall(value: unknown, index: number): ToolCallItem | null {
  const tc = asRecord(value);
  if (!tc) return null;
  return {
    id: strOr(tc.id, `tool-${index}`),
    provider: strOr(tc.provider, "computer"),
    capability: strOr(tc.capability, "browser_step"),
    status: normalizeToolStatus(tc.status),
    ...(typeof tc.summaryInput === "string" ? { summaryInput: tc.summaryInput } : {}),
    ...(typeof tc.summaryOutput === "string" ? { summaryOutput: tc.summaryOutput } : {}),
    ...(tc.fullInput !== undefined ? { fullInput: tc.fullInput } : {}),
    ...(tc.fullOutput !== undefined ? { fullOutput: tc.fullOutput } : {}),
    ...(typeof tc.durationMs === "number" ? { durationMs: tc.durationMs } : {}),
    ...(typeof tc.gateId === "string" ? { gateId: tc.gateId } : {}),
  };
}

export function normalizeLoadedSteps(value: unknown): TimelineStep[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const steps: TimelineStep[] = [];
  value.forEach((raw, index) => {
    const step = asRecord(raw);
    if (!step) return;
    if (step.type === "reasoning") {
      const reasoning = asRecord(step.reasoning);
      if (reasoning && typeof reasoning.text === "string" && reasoning.text.trim()) {
        steps.push({
          type: "reasoning",
          reasoning: {
            id: strOr(reasoning.id, `reasoning-${index}`),
            index: typeof reasoning.index === "number" ? reasoning.index : index,
            text: reasoning.text,
          },
        });
      }
      return;
    }
    if (step.type === "tool_call") {
      const toolCall = normalizeLoadedToolCall(step.toolCall, index);
      if (toolCall) steps.push({ type: "tool_call", toolCall });
      return;
    }
    if (step.type === "artifact") {
      const artifact = asRecord(step.artifact);
      if (artifact && typeof artifact.id === "string") {
        steps.push({
          type: "artifact",
          artifact: {
            id: artifact.id,
            name: strOr(artifact.name, "arquivo"),
            type: strOr(artifact.type, "application/octet-stream"),
          },
        });
      }
    }
  });
  return steps.length > 0 ? steps : undefined;
}

export function normalizeLoadedTrace(
  value: unknown
): { toolCalls?: ToolCallItem[] } | undefined {
  const trace = asRecord(value);
  if (!trace || !Array.isArray(trace.toolCalls)) return undefined;
  const toolCalls = trace.toolCalls
    .map((tc, index) => normalizeLoadedToolCall(tc, index))
    .filter((tc): tc is ToolCallItem => tc !== null);
  return toolCalls.length > 0 ? { toolCalls } : undefined;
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
  if (!Array.isArray(steps)) return [];
  const seen = new Set<string>();
  const timeline: ReasoningStepItem[] = [];
  for (const step of steps) {
    let item: ReasoningStepItem | null = null;
    if (step?.type === "reasoning" && typeof step.reasoning?.text === "string" && step.reasoning.text.trim()) {
      item = { ...step.reasoning, text: humanizeActivityText(step.reasoning.text) };
    } else if (step?.type === "tool_call" && step.toolCall) {
      const observation =
        (typeof step.toolCall.summaryOutput === "string" ? step.toolCall.summaryOutput.trim() : "") ||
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
