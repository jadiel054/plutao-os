/**
 * Runner Bots — coordenação operacional do Nix com a equipe de bots no Chat.
 *
 * Detecta intenção de delegação/status/mensagem/listagem na linguagem natural
 * e executa AÇÕES REAIS da rede interna (0037): cria missão durável vinculada
 * ao bot (`missions.bot_id`), grava mensagens em `bot_messages` e devolve
 * contexto ao modelo. Nada é simulado: sem bot compatível, a intenção não
 * executa e o modelo recebe a lista real de bots disponíveis.
 */

import { and, desc, eq } from "drizzle-orm";
import { missions } from "@plutao/db";
import { getDb } from "@/lib/db";
import {
  delegateTaskToBot,
  listBotDirectory,
  listUserNetworkMessages,
} from "@/lib/bots/network";
import { getBotOperationalStatus } from "@/lib/bots/status";
import { randomUUID } from "node:crypto";

export type BotsToolExecutionResult = {
  executed: boolean;
  missingArgs?: boolean;
  action?: "search" | "delegate" | "status" | "messages";
  contextText?: string;
  suggestedFollowUps?: Array<{ id: string; label: string; prompt: string }>;
};

function wantsBotsDelegation(text: string): boolean {
  const t = text.toLowerCase();
  if (!t.includes("bot")) return false;
  return (
    /\b(deleg\w*|encaminh\w*|pass\w*\s+(para|pro|ao|à|a)\s+o?\s*bot|pe\w+\s+(ao|para|pro)\s+bot|solicit\w*\s+(ao|para|pro)\s+bot)\b/.test(t) ||
    (t.includes("bot") && (t.includes("tarefa") || t.includes("missão")) && (t.includes("criar") || t.includes("executar")))
  );
}

function wantsBotsStatus(text: string): boolean {
  const t = text.toLowerCase();
  if (!t.includes("bot")) return false;
  return /\b(status|situaç\w+|andamento|progresso|relat\w+|está (ocupado|trabalhando))\b/.test(t);
}

function wantsBotsList(text: string): boolean {
  const t = text.toLowerCase();
  return (
    (t.includes("bots") || t.includes("equipe")) &&
    /\b(quais|quem|liste|listar|tenho|existe|dispon\w+|equipe)\b/.test(t)
  );
}

function wantsBotsMessages(text: string): boolean {
  const t = text.toLowerCase();
  if (!t.includes("bot")) return false;
  return /\b(comunicaç\w+|mensagens internas|histórico de mensagens|o que (os )?bots (conversaram|falaram|trocaram))\b/.test(t);
}

/** Extrai `Bot: <nome>` ou "bot <nome>" para identificar o destinatário. */
function extractBotReference(text: string, directory: Awaited<ReturnType<typeof listBotDirectory>>): string | null {
  const quoted = text.match(/bot\s*[:\-]?\s*["“']([^"”']+)["”']/i) ?? text.match(/["“']([^"”']+)["”]/);
  const candidate = quoted?.[1]?.trim();
  if (candidate) {
    const lower = candidate.toLowerCase();
    const found = directory.find(
      (entry) =>
        entry.id === candidate ||
        entry.name.toLowerCase() === lower ||
        (entry.handle ?? "").toLowerCase() === lower ||
        entry.name.toLowerCase().includes(lower)
    );
    if (found) return found.id;
  }
  return null;
}

function extractObjective(text: string): string | null {
  const match = text.match(
    /(?:deleg\w+|encaminh\w+|pass\w+|pe\w+|solicit\w+)[^:]*?(?:bot[^:\n]*)?:\s*(.+)/i
  ) ?? text.match(/(?:tarefa|missão)\s*:\s*(.+)/i);
  const objective = match?.[1]?.trim();
  if (!objective) return null;
  // Remove o marcador de objetivo inventado pelo modelo (nunca aceitar JSON).
  if (objective.startsWith("{")) return null;
  return objective.slice(0, 500);
}

export async function detectAndExecuteBotsTool(opts: {
  text: string;
  userId: string;
  missionId?: string | null;
  /** Conversa do chat principal: a delegação nasce ligada a ela (subagente visível). */
  conversationId?: string | null;
}): Promise<BotsToolExecutionResult> {
  const text = opts.text ?? "";
  if (!text.toLowerCase().includes("bot")) return { executed: false };

  const directory = await listBotDirectory(opts.userId);
  const activeBots = directory.filter((entry) => !entry.isArchived && entry.status !== "archived");

  if (wantsBotsList(text)) {
    return {
      executed: true,
      action: "search",
      contextText: [
        "[EQUIPE DE BOTS]",
        directoryToText(activeBots),
        "Use esses nomes/handles para delegar tarefas reais (ex.: 'Delegue ao bot <nome>: <objetivo>').",
      ].join("\n"),
      suggestedFollowUps: activeBots.slice(0, 3).map((bot) => ({
        id: `bots-status-${bot.id}`,
        label: `Status de ${bot.name}`,
        prompt: `Status do bot ${bot.name}`,
      })),
    };
  }

  if (wantsBotsMessages(text)) {
    const network = await listUserNetworkMessages(opts.userId, 20);
    if (!network.ok) {
      return {
        executed: false,
        action: "messages",
        contextText: "[REDE INTERNA] Falha ao consultar o histórico de mensagens; tente novamente.",
      };
    }
    return {
      executed: true,
      action: "messages",
      contextText: [
        "[REDE INTERNA — ÚLTIMAS MENSAGENS]",
        network.messages.length
          ? network.messages.map((m) => `- (${m.kind}) ${m.senderLabel ?? m.senderKind} → ${m.recipientLabel ?? m.recipientKind}: ${m.body.slice(0, 200)}`).join("\n")
          : "Nenhuma comunicação interna registrada ainda.",
      ].join("\n"),
    };
  }

  if (wantsBotsStatus(text)) {
    const botId = extractBotReference(text, directory);
    const targets = botId ? [botId] : activeBots.slice(0, 5).map((b) => b.id);
    const lines: string[] = ["[STATUS OPERACIONAL]"];
    for (const target of targets) {
      const status = await getBotOperationalStatus(target, opts.userId);
      const bot = directory.find((entry) => entry.id === target);
      lines.push(
        `- ${bot?.name ?? target}: ${status.presence?.label ?? (status.availability === "busy" ? "ocupado" : "disponível")} | ${status.activeExecutions ?? status.runningMissions} em execução (missões: ${status.totalMissions} total, ${status.completedMissions} concluídas, ${status.failedMissions} falhadas)${status.lastReport ? ` | último relatório: ${status.lastReport.body.slice(0, 160)}` : ""}`
      );
    }
    return { executed: true, action: "status", contextText: lines.join("\n") };
  }

  if (wantsBotsDelegation(text)) {
    if (activeBots.length === 0) {
      return {
        executed: true,
        action: "search",
        contextText: "[EQUIPE DE BOTS]\nNenhum bot ativo. Crie bots em /bots antes de delegar tarefas.",
      };
    }
    const botId = extractBotReference(text, directory);
    const objective = extractObjective(text);
    if (!botId || !objective) {
      return {
        executed: true,
        missingArgs: true,
        action: "delegate",
        contextText: [
          "[DELEGAÇÃO A BOT]",
          "Para delegar de verdade, informe o bot e o objetivo no formato:",
          `Delegue ao bot <nome>: <objetivo da tarefa>`,
          `Bots ativos: ${activeBots.map((b) => b.name).join(", ") || "nenhum"}.`,
        ].join("\n"),
      };
    }
    const result = await delegateTaskToBot({
      userId: opts.userId,
      botId,
      objective,
      context: text.slice(0, 3000),
      parentMissionId: opts.missionId ?? null,
      conversationId: opts.conversationId ?? null,
      idempotencyKey: randomUUID(),
    });
    if (!result.ok) {
      const messages: Record<string, string> = {
        BOT_NOT_FOUND: "Bot não encontrado ou arquivado.",
        BOT_NOT_ACTIVE: "O bot não está ativo; peça ao usuário para ativá-lo em /bots.",
        INVALID_OBJECTIVE: "Objetivo inválido (3-500 caracteres).",
        DEPTH_LIMIT_REACHED: "Limite de delegações em cadeia atingido nesta missão.",
        ENQUEUE_FAILED: "Falha ao enfileirar a tarefa no runtime durável.",
      };
      return {
        executed: true,
        action: "delegate",
        contextText: `[DELEGAÇÃO A BOT]\n${messages[result.code] ?? result.code}\nInforme o problema com honestidade ao usuário.`,
      };
    }
    return {
      executed: true,
      action: "delegate",
      contextText: result.deduplicated
        ? `[DELEGAÇÃO A BOT]\nDelegação já registrada anteriormente (idempotente): missão ${result.missionId} (${result.status}).`
        : `[DELEGAÇÃO A BOT]\nTarefa enfileirada no runtime durável para o bot: missão ${result.missionId} (job ${result.jobId || "em fila"}, status ${result.status}).\nO bot vai executar com o próprio perfil (instruções, ferramentas e modelo). Acompanhe com 'status do bot'.`,
      suggestedFollowUps: [
        { id: "bots-status-after", label: "Ver status do bot", prompt: "Status do bot" },
      ],
    };
  }

  return { executed: false };
}

function directoryToText(bots: Awaited<ReturnType<typeof listBotDirectory>>): string {
  if (bots.length === 0) return "Nenhum bot ativo.";
  return bots
    .map(
      (bot) =>
        `- ${bot.name} (${bot.handle ?? "sem handle"}) — ${bot.description ?? "sem descrição"} | ferramentas: ${bot.tools.join(", ") || "nenhuma"}`
    )
    .join("\n");
}
