/**
 * HANDOFF do navegador do bot para o agente — decisão PURA (client-safe).
 *
 * Causa diagnosticada (2026-12-16): ao devolver o controle, a retomada só
 * olhava o checkpoint do computador e rodava com history: [] — o contexto
 * da conversa selecionada (ex.: "auditoria Plutão") nunca chegava ao
 * agente; sem checkpoint, um objetivo genérico ("intervenção humana…")
 * era fabricado e o agente "executava" sem tarefa, com a tela anunciando
 * sucesso do mesmo jeito. Regra agora:
 *  1. pedido explícito do usuário → executa esse pedido;
 *  2. checkpoint real de tarefa → retoma do checkpoint;
 *  3. conversa com contexto (título com significado ou mensagens) →
 *     prossegue sozinho a partir desse contexto, sem pedir repetição;
 *  4. sem nada disso → NÃO inventa tarefa: needs_instruction, e a tela
 *     pergunta num balão flutuante o que fazer.
 */
import {
  buildResumeDirective,
  type ComputerCheckpoint,
} from "./computerFlowView";

/** Objetivo fabricado na devolução sem tarefa — nunca é contexto real. */
export const GENERIC_CHECKPOINT_OBJECTIVE = "intervenção humana no navegador remoto";

export type HandoffMessage = { role: string; content: string };

export type BrowserHandoffDecision =
  | {
      kind: "instruction" | "checkpoint" | "conversation";
      directive: string;
      /** Rótulo curto para a tela ("contexto da conversa X"). */
      label: string;
    }
  | { kind: "needs_instruction"; directive: null; label: string };

/** Título padrão não é contexto: "Nova conversa", "Navegador — 16/12/2026". */
export function isDefaultConversationTitle(title: string | null | undefined): boolean {
  const t = (title ?? "").trim();
  if (!t) return true;
  if (/^nova conversa$/i.test(t)) return true;
  if (/^navegador(\s*—.*)?$/i.test(t)) return true;
  return false;
}

export function hasMeaningfulCheckpoint(
  checkpoint: ComputerCheckpoint | null | undefined
): checkpoint is ComputerCheckpoint {
  return Boolean(
    checkpoint &&
      checkpoint.objective.trim() &&
      checkpoint.objective.trim() !== GENERIC_CHECKPOINT_OBJECTIVE
  );
}

export function decideBrowserHandoff(input: {
  instruction?: string | null;
  checkpoint?: ComputerCheckpoint | null;
  conversationTitle?: string | null;
  messages?: HandoffMessage[];
  pageUrl?: string | null;
}): BrowserHandoffDecision {
  const instruction = input.instruction?.trim();
  const title = input.conversationTitle?.trim() || null;
  const meaningfulTitle = title && !isDefaultConversationTitle(title) ? title : null;
  const userMessages = (input.messages ?? []).filter(
    (m) => m.role === "user" && m.content.trim().length >= 3
  );
  const pageLine = input.pageUrl ? `\nPágina atual do navegador: ${input.pageUrl}` : "";

  // Checkpoint real manda: o texto do usuário aí é o resultado da
  // intervenção (ex.: "login concluído"), não uma tarefa nova.
  if (hasMeaningfulCheckpoint(input.checkpoint)) {
    const directive = buildResumeDirective(input.checkpoint, instruction ?? null);
    if (directive) {
      return { kind: "checkpoint", label: "tarefa em andamento", directive: directive + pageLine };
    }
  }

  if (instruction) {
    return {
      kind: "instruction",
      label: "seu pedido",
      directive:
        `O usuário passou o navegador remoto para você com este pedido: ${instruction}\n` +
        `Execute agora usando o navegador (tool "computer") e o contexto desta conversa` +
        `${meaningfulTitle ? ` (“${meaningfulTitle}”)` : ""}. Não peça para repetir o pedido.${pageLine}`,
    };
  }

  if (meaningfulTitle || userMessages.length > 0) {
    return {
      kind: "conversation",
      label: meaningfulTitle ? `contexto da conversa “${meaningfulTitle}”` : "contexto da conversa",
      directive:
        `O usuário passou o navegador remoto para você sem escrever nada novo: ` +
        `prossiga sozinho a partir do contexto desta conversa` +
        `${meaningfulTitle ? ` (“${meaningfulTitle}”)` : ""} e das mensagens anteriores. ` +
        `Olhe a página atual do navegador, identifique o próximo passo do objetivo já ` +
        `combinado e execute com a tool "computer". Não peça para o usuário repetir o ` +
        `que a conversa já registra; só pare para intervenção humana se travar em login ` +
        `sem credencial autorizada.${pageLine}`,
    };
  }

  return {
    kind: "needs_instruction",
    directive: null,
    label: "sem contexto ainda",
  };
}
