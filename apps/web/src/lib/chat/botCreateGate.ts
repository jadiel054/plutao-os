/**
 * Gate de criação de bot pelo chat (F3 do teste de fogo).
 *
 * Fluxo: o pedido reconhecido no chat abre um card de aprovação
 * (provider "system", capability "bots.create") e NADA nasce antes do
 * sim. A aprovação executa a criação real pelo mesmo caminho da rota
 * POST /api/bots (createBotForUser) e anuncia o bot na conversa de
 * origem; rejeição e falha também são anunciadas, sem fingir sucesso.
 *
 * O conversationId vai no payload — nunca em executionId, para a decisão
 * deste card não ser injetada numa criação de sistema aguardando.
 *
 * Dependências injetáveis para teste sem banco; os padrões são os reais.
 */
import type { WriteGateRow } from "@plutao/db";
import {
  createWriteGate,
  finalizeGateExecution,
  listPendingGates,
} from "@/lib/connectors/gates";
import { createBotForUser, type CreateBotResult } from "@/lib/bots/createBot";
import { validateBotCreate } from "@/lib/bots/validation";
import { persistAssistantMessage } from "./persistChatMessages";
import {
  BOT_CREATE_GATE_CAPABILITY,
  BOT_CREATE_GATE_PROVIDER,
  BOT_CREATE_GATE_TTL_MS,
  botCreateBodyFromRequest,
  botCreateGatePreview,
  botCreateGateSummary,
  parseBotCreateGatePayload,
  type BotCreateGatePayload,
} from "./botCreateRequest";

export type BotCreateGateDeps = {
  listPendingGates: typeof listPendingGates;
  createWriteGate: typeof createWriteGate;
  createBotForUser: typeof createBotForUser;
  finalizeGateExecution: typeof finalizeGateExecution;
  persistAssistantMessage: typeof persistAssistantMessage;
};

const defaultDeps: BotCreateGateDeps = {
  listPendingGates,
  createWriteGate,
  createBotForUser,
  finalizeGateExecution,
  persistAssistantMessage,
};

export type RequestBotCreationResult =
  | { ok: true; gate: WriteGateRow; duplicate: boolean; request: BotCreateGatePayload }
  | { ok: false; error: string };

function sameBotName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * Abre o card de aprovação para criar o bot — ou devolve o card igual
 * já pendente (mesmo nome), sem duplicar. Nome/propósito passam pela
 * validação existente antes de ir para o payload: o card mostra
 * exatamente o que a aprovação criaria.
 */
export async function requestBotCreationGate(
  opts: {
    userId: string;
    conversationId: string | null;
    name: string;
    purpose: string | null;
  },
  deps: BotCreateGateDeps = defaultDeps
): Promise<RequestBotCreationResult> {
  const validated = validateBotCreate(
    botCreateBodyFromRequest({ name: opts.name, purpose: opts.purpose })
  );
  if (!validated.ok) return { ok: false, error: validated.error };

  const request: BotCreateGatePayload = {
    name: validated.value.name,
    purpose: validated.value.description,
    conversationId: opts.conversationId,
  };

  const pending = await deps.listPendingGates(opts.userId);
  const existing = pending.find((gate) => {
    if (gate.provider !== BOT_CREATE_GATE_PROVIDER) return false;
    if (gate.capability !== BOT_CREATE_GATE_CAPABILITY) return false;
    const payload = parseBotCreateGatePayload(gate.payload);
    return payload !== null && sameBotName(payload.name, request.name);
  });
  if (existing) return { ok: true, gate: existing, duplicate: true, request };

  const gate = await deps.createWriteGate({
    userId: opts.userId,
    missionId: null,
    executionId: null,
    provider: BOT_CREATE_GATE_PROVIDER,
    capability: BOT_CREATE_GATE_CAPABILITY,
    target: request.name,
    summary: botCreateGateSummary(request),
    payload: { ...request },
    contentPreview: botCreateGatePreview(request),
    ttlMs: BOT_CREATE_GATE_TTL_MS,
  });
  return { ok: true, gate, duplicate: false, request };
}

export type ExecuteBotCreateGateResult =
  | { ok: true; output: string; botId: string; botName: string; botPath: string }
  | { ok: false; error: string };

/**
 * Executa um gate de criação JÁ aprovado pelo humano (a rota do gate
 * faz approveGate antes; gate já decidido nem chega aqui). Cria o bot
 * de verdade, finaliza o gate com o resultado e anuncia na conversa.
 * Falha (limite, validação, banco) finaliza como falha honesta.
 */
export async function executeBotCreateGate(
  opts: { userId: string; gateId: string; payload: unknown },
  deps: BotCreateGateDeps = defaultDeps
): Promise<ExecuteBotCreateGateResult> {
  const request = parseBotCreateGatePayload(opts.payload);
  if (!request) {
    const error = "O pedido de criação guardado neste card está incompleto; nenhum bot foi criado.";
    await deps.finalizeGateExecution(opts.gateId, opts.userId, { ok: false, error });
    return { ok: false, error };
  }

  let result: CreateBotResult;
  try {
    result = await deps.createBotForUser(opts.userId, botCreateBodyFromRequest(request));
  } catch (err) {
    console.error("[botCreateGate] falha inesperada ao criar bot:", err);
    result = {
      ok: false,
      status: 400,
      error: "Aconteceu um erro inesperado ao criar o bot. Nenhum bot foi criado; tente de novo em instantes.",
    };
  }

  if (!result.ok) {
    await deps.finalizeGateExecution(opts.gateId, opts.userId, {
      ok: false,
      error: result.error,
    });
    await deps.persistAssistantMessage(
      request.conversationId,
      `Não consegui criar o bot **${request.name}**: ${result.error} Nenhum bot novo foi criado.`
    );
    return { ok: false, error: result.error };
  }

  const botPath = `/bots/${result.bot.id}`;
  const output = `Bot "${result.bot.name}" criado. Espaço do bot: ${botPath}`;
  await deps.finalizeGateExecution(opts.gateId, opts.userId, { ok: true, output });
  await deps.persistAssistantMessage(
    request.conversationId,
    [
      `Pronto: o bot **${result.bot.name}** nasceu com espaço, chat e memória próprios${request.purpose ? `, com a missão de ${request.purpose}` : ""}.`,
      "",
      `[Abrir o espaço do ${result.bot.name}](${botPath}) — lá você conversa com ele, vê as tarefas, a memória e o computador dele. O cofre próprio dele chega numa próxima etapa; por enquanto ele não guarda senhas.`,
    ].join("\n")
  );
  return { ok: true, output, botId: result.bot.id, botName: result.bot.name, botPath };
}

/** Rejeição no card: avisa na conversa que nada nasceu. */
export async function announceBotCreateRejection(
  opts: { payload: unknown },
  deps: Pick<BotCreateGateDeps, "persistAssistantMessage"> = defaultDeps
): Promise<void> {
  const request = parseBotCreateGatePayload(opts.payload);
  if (!request) return;
  await deps.persistAssistantMessage(
    request.conversationId,
    `Você recusou a criação do bot **${request.name}** no card — nada foi criado. Se quiser outro nome ou outra missão, é só pedir de novo.`
  );
}

export function isBotCreateGate(gate: {
  provider: string;
  capability: string;
}): boolean {
  return (
    gate.provider === BOT_CREATE_GATE_PROVIDER &&
    gate.capability === BOT_CREATE_GATE_CAPABILITY
  );
}
