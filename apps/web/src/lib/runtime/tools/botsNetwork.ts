/**
 * Tools internas da rede corporativa (0037) — executadas pelo runtime durável.
 *
 *  - bots.search  — localiza bots do usuário por nome, handle ou especialização.
 *  - bots.status  — status operacional (ocupado, falhas, último relatório).
 *  - bots.message — mensagem interna real para Nix, usuário ou outro bot.
 *  - bots.delegate — delega sub-tarefa a outro bot DENTRO de uma missão
 *                    autorizada (profundidade limitada; nunca escala permissão).
 *
 * Autorização: o remetente é resolvido server-side (missão com botId → bot;
 * sem botId → Nix). A allowlist do bot continua valendo no dispatcher e no
 * model step; conversas entre bots exigem que AMBOS pertençam ao mesmo usuário.
 */

import { and, eq } from "drizzle-orm";
import { agents, executions, missions } from "@plutao/db";
import { getDb } from "@/lib/db";
import { addBotMemory } from "@/lib/bots/memories";
import {
  listBotWorkspaceFiles,
  readBotWorkspaceFile,
  writeBotWorkspaceFile,
} from "@/lib/bots/workspaceFiles";
import {
  NETWORK_LIMITS,
  delegateTaskToBot,
  enqueueBotInboxProcessing,
  listBotDirectory,
  sendNetworkMessage,
  type BotDirectoryEntry,
} from "@/lib/bots/network";
import { getBotOperationalStatus } from "@/lib/bots/status";
import { getChildMissionSummary, getOfficeOverview } from "@/lib/bots/office";
import type { ToolName } from "./types";

type RunOpts = {
  executionId?: string;
  userId: string;
};

/**
 * Resolução de remetente FAIL-CLOSED: uma execução inválida ou uma falha de
 * consulta NUNCA é transformada em mensagem atribuída ao Nix.
 *  - nix_caller: contexto legítimo sem executionId (chamador real é o Nix);
 *  - nix_execution: execução válida de missão sem bot (Nix);
 *  - bot: execução válida de missão de bot;
 *  - execução inexistente/fora da conta ou falha de consulta → erro explícito,
 *    nenhuma mensagem é enviada.
 */
type ResolvedSender =
  | {
      ok: true;
      context: "nix_caller" | "nix_execution" | "bot";
      missionId: string | null;
      senderBotId: string | null;
      senderBotName: string | null;
    }
  | { ok: false; code: "SENDER_EXECUTION_NOT_FOUND" | "SENDER_LOOKUP_FAILED" };

async function resolveSender(opts: RunOpts): Promise<ResolvedSender> {
  if (!opts.executionId) {
    return { ok: true, context: "nix_caller", missionId: null, senderBotId: null, senderBotName: null };
  }
  let missionId: string | null;
  try {
    const rows = await getDb()
      .select({ missionId: executions.missionId })
      .from(executions)
      .where(and(eq(executions.id, opts.executionId), eq(executions.userId, opts.userId)))
      .limit(1);
    missionId = rows[0]?.missionId ?? null;
  } catch (err) {
    console.error("[bots/tools] consulta da execução falhou", err);
    return { ok: false, code: "SENDER_LOOKUP_FAILED" };
  }
  if (!missionId) {
    // executionId presente mas sem execução válida desta conta: recusar.
    return { ok: false, code: "SENDER_EXECUTION_NOT_FOUND" };
  }
  let botId: string | null;
  try {
    const missionRows = await getDb()
      .select({ botId: missions.botId })
      .from(missions)
      .where(and(eq(missions.id, missionId), eq(missions.userId, opts.userId)))
      .limit(1);
    botId = missionRows[0]?.botId ?? null;
  } catch (err) {
    console.error("[bots/tools] consulta da missão falhou", err);
    return { ok: false, code: "SENDER_LOOKUP_FAILED" };
  }
  if (!botId) {
    return { ok: true, context: "nix_execution", missionId, senderBotId: null, senderBotName: null };
  }
  // Nome é cosmético (listBotDirectory é fail-safe internamente); a identidade
  // do bot vem da missão resolvida server-side.
  const directory = await listBotDirectory(opts.userId);
  const botName = directory.find((entry) => entry.id === botId)?.name ?? null;
  return { ok: true, context: "bot", missionId, senderBotId: botId, senderBotName: botName };
}

const SENDER_FAILURE_MESSAGES: Record<string, string> = {
  SENDER_EXECUTION_NOT_FOUND: "Execução inválida ou fora da sua conta; ação recusada por segurança.",
  SENDER_LOOKUP_FAILED: "Falha ao validar a execução atual; a ação não foi realizada. Tente novamente.",
};

function parseJson(input: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(input);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function ok(tool: ToolName, input: string, output: string) {
  return { ok: true as const, tool, input, output, durationMs: 0 };
}

function fail(tool: ToolName, input: string, error: string, message?: string) {
  return { ok: false as const, tool, input, error, message, durationMs: 0 };
}

function directoryToText(entries: BotDirectoryEntry[], query: string | null): string {
  const usable = entries.filter((entry) => !entry.isArchived && entry.status !== "archived");
  const filtered = query
    ? usable.filter((entry) => {
        const haystack = `${entry.name} ${entry.handle ?? ""} ${entry.description ?? ""} ${entry.tools.join(" ")}`.toLowerCase();
        return haystack.includes(query.toLowerCase());
      })
    : usable;
  if (filtered.length === 0) {
    return `Nenhum bot ativo encontrado${query ? ` para "${query}"` : ""}.`;
  }
  return [
    `Bots disponíveis (${filtered.length}):`,
    ...filtered.map(
      (entry) =>
        `- ${entry.name} | handle: ${entry.handle ?? "(sem handle)"} | id: ${entry.id} | ferramentas: ${
          entry.tools.join(", ") || "nenhuma"
        }${entry.description ? ` | ${entry.description}` : ""}`
    ),
  ].join("\n");
}

export async function runBotsSearch(input: string, opts: RunOpts) {
  const parsed = parseJson(input);
  const query = typeof parsed.query === "string" ? parsed.query.trim().slice(0, 120) || null : null;
  const directory = await listBotDirectory(opts.userId);
  return ok("bots.search", input, directoryToText(directory, query));
}

export async function runBotsStatus(input: string, opts: RunOpts) {
  const parsed = parseJson(input);
  const sender = await resolveSender(opts);
  if (!sender.ok) {
    return fail("bots.status", input, sender.code, SENDER_FAILURE_MESSAGES[sender.code]);
  }
  const targetBotId = typeof parsed.botId === "string" && parsed.botId ? parsed.botId : sender.senderBotId;
  if (!targetBotId) {
    return ok("bots.status", input, "Informe botId para consultar um bot; sem botId, esta missão não pertence a um bot.");
  }
  const status = await getBotOperationalStatus(targetBotId, opts.userId);
  return ok(
    "bots.status",
    input,
    [
      `Bot ${targetBotId}: ${status.presence?.label ?? (status.availability === "busy" ? "ocupado" : "disponível")}.`,
      `Execuções ativas: ${status.activeExecutions ?? status.runningMissions} | Missões: ${status.totalMissions} total | ${status.completedMissions} concluídas | ${status.failedMissions} falhadas.`,
      status.lastReport
        ? `Último relatório: ${status.lastReport.body.slice(0, 600)}`
        : "Sem relatórios registrados ainda.",
    ].join("\n")
  );
}

export async function runBotsMessage(input: string, opts: RunOpts) {
  const parsed = parseJson(input);
  const sender = await resolveSender(opts);
  if (!sender.ok) {
    return fail("bots.message", input, sender.code, SENDER_FAILURE_MESSAGES[sender.code]);
  }
  const to = typeof parsed.to === "string" ? parsed.to.trim().toLowerCase() : "";
  const body = typeof parsed.body === "string" ? parsed.body : "";
  const kind = typeof parsed.kind === "string" ? parsed.kind : "message";

  const senderParty = sender.senderBotId
    ? ({ kind: "bot" as const, id: sender.senderBotId, label: sender.senderBotName })
    : ({ kind: "nix" as const, label: "Nix" });

  let recipient: { kind: "nix" | "bot" | "user"; id?: string | null; label?: string | null };
  if (to === "nix") {
    recipient = { kind: "nix", label: "Nix" };
  } else if (to === "user") {
    recipient = { kind: "user", label: "Você" };
  } else if (to) {
    const directory = await listBotDirectory(opts.userId);
    const target = directory.find(
      (entry) => entry.id === to || (entry.handle ?? "").toLowerCase() === to || entry.name.toLowerCase() === to
    );
    if (!target) {
      return fail("bots.message", input, "RECIPIENT_NOT_FOUND", `Nenhum bot do usuário corresponde a "${to}".`);
    }
    recipient = { kind: "bot", id: target.id, label: target.name };
  } else {
    return fail("bots.message", input, "INVALID_RECIPIENT", 'Informe "to": "nix" | "user" | id/handle/nome de um bot.');
  }

  const result = await sendNetworkMessage({
    userId: opts.userId,
    sender: senderParty,
    recipient,
    kind: (["message", "status", "report", "approval_request", "handoff"].includes(kind) ? kind : "message") as
      | "message"
      | "status"
      | "report"
      | "approval_request"
      | "handoff",
    subject: typeof parsed.subject === "string" ? parsed.subject : undefined,
    body,
    missionId: sender.missionId,
  });
  if (!result.ok) {
    const messages: Record<string, string> = {
      INVALID_BODY: `Corpo da mensagem vazio ou acima de ${NETWORK_LIMITS.maxBody} caracteres.`,
      INVALID_RECIPIENT: "Destinatário inválido ou fora da sua conta.",
      INVALID_SENDER: "Remetente inválido.",
      RECIPIENT_ARCHIVED: "O bot destinatário está arquivado e não recebe mensagens.",
      MISSION_LIMIT_REACHED: `Teto de ${NETWORK_LIMITS.maxMessagesPerMission} mensagens por missão atingido.`,
      PERSIST_FAILED: "Falha ao persistir a mensagem.",
    };
    return fail("bots.message", input, result.code, messages[result.code]);
  }
  // Persistir NÃO é entregar: mensagem destinada a um BOT passa pelo inbox
  // idempotente e é processada como missão durável do runtime.
  if (recipient.kind === "bot" && recipient.id) {
    const delivery = await enqueueBotInboxProcessing({ messageId: result.message.id, userId: opts.userId });
    if (delivery.ok) {
      const state = delivery.deduplicated ? "já enfileirada (idempotente)" : `enfileirada como missão ${delivery.missionId}`;
      return ok(
        "bots.message",
        input,
        `Mensagem registrada e ${state}; o bot ${recipient.label ?? recipient.id} processará via runtime durável (${result.message.id}).`
      );
    }
    if (delivery.code === "DEPTH_LIMIT_REACHED") {
      return fail(
        "bots.message",
        input,
        "DEPTH_LIMIT_REACHED",
        "Mensagem registrada, mas NÃO processada: profundidade máxima de cadeia atingida (guarda anti-loop)."
      );
    }
    if (delivery.code === "ALREADY_PROCESSED") {
      return ok("bots.message", input, `Mensagem registrada (${result.message.id}); destinatário já a processou anteriormente.`);
    }
    return fail(
      "bots.message",
      input,
      delivery.code,
      "Mensagem registrada na rede, mas o enfileiramento do processamento falhou; o destinatário NÃO recebeu ainda."
    );
  }
  return ok(
    "bots.message",
    input,
    `Mensagem registrada na rede interna para ${recipient.label ?? recipient.kind} (${result.message.id}).`
  );
}

export async function runBotsDelegate(input: string, opts: RunOpts) {
  const parsed = parseJson(input);
  const sender = await resolveSender(opts);
  if (!sender.ok) {
    return fail("bots.delegate", input, sender.code, SENDER_FAILURE_MESSAGES[sender.code]);
  }
  const botId = typeof parsed.botId === "string" ? parsed.botId.trim() : "";
  const objective = typeof parsed.objective === "string" ? parsed.objective : "";
  if (!botId || !objective) {
    return fail("bots.delegate", input, "INVALID_INPUT", 'Informe "botId" (id/handle/nome) e "objective" (3-500 caracteres).');
  }
  const directory = await listBotDirectory(opts.userId);
  const target = directory.find(
    (entry) => entry.id === botId || (entry.handle ?? "").toLowerCase() === botId.toLowerCase() || entry.name.toLowerCase() === botId.toLowerCase()
  );
  if (!target) {
    return fail("bots.delegate", input, "BOT_NOT_FOUND", `Nenhum bot do usuário corresponde a "${botId}".`);
  }

  const idempotencyKey =
    typeof parsed.idempotencyKey === "string" && parsed.idempotencyKey.trim()
      ? parsed.idempotencyKey.trim().slice(0, 80)
      : `${sender.missionId ?? "nix"}:${target.id}:${objective.slice(0, 60)}`.replace(/\s+/g, "-").slice(0, 160);

  const result = await delegateTaskToBot({
    userId: opts.userId,
    botId: target.id,
    objective,
    context: typeof parsed.context === "string" ? parsed.context : "",
    parentMissionId: sender.missionId,
    delegationRole: typeof parsed.role === "string" ? parsed.role : "",
    idempotencyKey,
  });
  if (!result.ok) {
    const messages: Record<string, string> = {
      BOT_NOT_FOUND: "Bot não encontrado ou arquivado.",
      BOT_NOT_ACTIVE: "O bot existe mas não está ativo; ative-o antes de delegar.",
      INVALID_OBJECTIVE: "O objetivo deve ter de 3 a 500 caracteres.",
      DEPTH_LIMIT_REACHED: `Profundidade máxima de ${NETWORK_LIMITS.maxDelegationDepth} delegações em cadeia atingida — trate o trabalho nesta missão.`,
      PARENT_MISSION_NOT_FOUND: "Missão de origem inválida ou fora da sua conta; delegação recusada.",
      ENQUEUE_FAILED: "Falha ao enfileirar a missão do bot.",
    };
    return fail("bots.delegate", input, result.code, messages[result.code]);
  }
  if (result.deduplicated) {
    return ok("bots.delegate", input, `Delegação já registrada (idempotente): missão ${result.missionId} (${result.status}).`);
  }
  return ok(
    "bots.delegate",
    input,
    `Tarefa delegada a ${target.name}: missão ${result.missionId}, job ${result.jobId || "(em fila)"} status ${result.status}. Consulte bots.status para acompanhar e reporte o resultado via bots.message (kind: report).`
  );
}

/**
 * Workspace durável do bot durante a missão (0038).
 *
 * O bot só acessa o PRÓPRIO workspace (botId resolvido server-side da missão;
 * sem bot na missão a tool falha). Caminhos são sanitizados (sem traversal),
 * escritas são persistidas no Postgres com source "mission" e missionId —
 * nada de filesystem efêmero como armazenamento permanente.
 */

async function requireMissionBot(opts: RunOpts): Promise<
  | { ok: true; botId: string; botName: string | null; missionId: string | null }
  | { ok: false; code: "NO_MISSION_BOT" | "SENDER_EXECUTION_NOT_FOUND" | "SENDER_LOOKUP_FAILED" }
> {
  const sender = await resolveSender(opts);
  if (!sender.ok) return sender;
  if (!sender.senderBotId) return { ok: false, code: "NO_MISSION_BOT" };
  return { ok: true, botId: sender.senderBotId, botName: sender.senderBotName, missionId: sender.missionId };
}

const MISSION_BOT_FAILURE_MESSAGES: Record<string, string> = {
  NO_MISSION_BOT: "Ação restrita a missões de bot com executor válido.",
  ...SENDER_FAILURE_MESSAGES,
};

export async function runBotsWorkspaceList(input: string, opts: RunOpts) {
  const bot = await requireMissionBot(opts);
  if (!bot.ok) {
    return fail("bots.workspace.list", input, bot.code, MISSION_BOT_FAILURE_MESSAGES[bot.code]);
  }
  const files = await listBotWorkspaceFiles(bot.botId, opts.userId);
  if (files.length === 0) {
    return ok("bots.workspace.list", input, `[WORKSPACE ${bot.botName ?? bot.botId}] Vazio. Use bots.workspace.write para criar arquivos.`);
  }
  const lines = files.map((file) => `- ${file.path} (${file.size}B, origem ${file.source}${file.missionId ? ", missão atual" : ""})`);
  return ok("bots.workspace.list", input, `[WORKSPACE ${bot.botName ?? bot.botId}]\n${lines.join("\n")}`);
}

export async function runBotsWorkspaceRead(input: string, opts: RunOpts) {
  const bot = await requireMissionBot(opts);
  if (!bot.ok) {
    return fail("bots.workspace.read", input, bot.code, MISSION_BOT_FAILURE_MESSAGES[bot.code]);
  }
  const parsed = parseJson(input);
  const path = typeof parsed.path === "string" ? parsed.path : "";
  if (!path) return fail("bots.workspace.read", input, "INVALID_PATH", 'Informe "path" do arquivo do seu workspace.');
  const file = await readBotWorkspaceFile(bot.botId, opts.userId, path);
  if (!file) {
    return fail(
      "bots.workspace.read",
      input,
      "NOT_FOUND",
      `Arquivo "${path}" não existe no seu workspace ou o caminho é inválido (use bots.workspace.list).`
    );
  }
  return ok("bots.workspace.read", input, `[WORKSPACE ${file.path}]\n${file.content}`);
}

export async function runBotsWorkspaceWrite(input: string, opts: RunOpts) {
  const bot = await requireMissionBot(opts);
  if (!bot.ok) {
    return fail("bots.workspace.write", input, bot.code, MISSION_BOT_FAILURE_MESSAGES[bot.code]);
  }
  const parsed = parseJson(input);
  const path = typeof parsed.path === "string" ? parsed.path : "";
  const content = typeof parsed.content === "string" ? parsed.content : "";
  if (!path || !content) {
    return fail("bots.workspace.write", input, "INVALID_PATH", 'Informe "path" e "content" (texto).');
  }
  const result = await writeBotWorkspaceFile(bot.botId, opts.userId, {
    path,
    content,
    source: "mission",
    missionId: bot.missionId,
  });
  if (!result.ok) {
    const messages: Record<string, string> = {
      INVALID_PATH: "Caminho inválido (absoluto, traversal ou caracteres não permitidos).",
      TOO_LARGE: "Conteúdo acima do limite por arquivo.",
      LIMIT_REACHED: "Teto de arquivos do workspace atingido.",
      PERSIST_FAILED: "Falha ao persistir o arquivo no workspace.",
    };
    return fail("bots.workspace.write", input, result.code, messages[result.code]);
  }
  return ok(
    "bots.workspace.write",
    input,
    `Arquivo "${result.file.path}" persistido no workspace${bot.missionId ? " como artefato da missão" : ""}.`
  );
}

/**
 * Memória durável autorizada: o bot registra APENAS conhecimento de trabalho
 * útil (fatos/decisões), nunca dump de conversa. Respeita memoryEnabled,
 * limites por bot e orçamento de recall no contexto da próxima missão.
 */
export async function runBotsRemember(input: string, opts: RunOpts) {
  const bot = await requireMissionBot(opts);
  if (!bot.ok) {
    return fail("bots.remember", input, bot.code, MISSION_BOT_FAILURE_MESSAGES[bot.code]);
  }
  const profileRows = await getDb()
    .select({ memoryEnabled: agents.memoryEnabled })
    .from(agents)
    .where(and(eq(agents.id, bot.botId), eq(agents.userId, opts.userId)))
    .limit(1);
  if (!profileRows[0]?.memoryEnabled) {
    return fail("bots.remember", input, "MEMORY_DISABLED", "Este bot tem memória desativada pelo usuário.");
  }
  const parsed = parseJson(input);
  const content = typeof parsed.content === "string" ? parsed.content : "";
  if (!content.trim()) {
    return fail("bots.remember", input, "INVALID_CONTENT", 'Informe "content" com o fato/conhecimento útil (não conversa).');
  }
  const result = await addBotMemory(bot.botId, opts.userId, {
    content,
    kind: typeof parsed.kind === "string" ? parsed.kind : "inferred",
    source: "mission",
    missionId: bot.missionId,
  });
  if (!result.ok) {
    const messages: Record<string, string> = {
      INVALID_CONTENT: "Conteúdo vazio ou acima do limite de memória.",
      LIMIT_REACHED: "Teto de memórias do bot atingido; peça ao usuário para revisar.",
      PERSIST_FAILED: "Falha ao persistir a memória.",
    };
    return fail("bots.remember", input, result.code, messages[result.code]);
  }
  return ok("bots.remember", input, `Memória registrada (${result.memory.kind}): "${result.memory.content.slice(0, 120)}".`);
}

/**
 * bots.overview — supervisão consolidada da equipe (Escritório Digital, 0040).
 * Somente leitura; derive tudo de dados persistidos. O Nix usa esta visão
 * para coordenar: quem está ocupado, quem precisa de intervenção, delegações
 * ativas e relatórios recentes. Falha de consulta PROPAGA como tool fail
 * (nunca uma equipe "vazia" falsa).
 */
export async function runBotsOverview(input: string, opts: RunOpts) {
  const sender = await resolveSender(opts);
  if (!sender.ok) {
    return fail("bots.overview", input, sender.code, SENDER_FAILURE_MESSAGES[sender.code]);
  }
  try {
    const overview = await getOfficeOverview(opts.userId);
    const lines: string[] = [
      `EQUIPE (${overview.team.active} ativos, ${overview.team.archived} arquivados):`,
    ];
    for (const bot of overview.bots) {
      if (bot.isArchived) continue;
      const state =
        bot.officeStatus === "trabalhando" || bot.officeStatus === "colaborando"
          ? `TRABALHANDO em "${bot.currentMission?.objective.slice(0, 120)}"`
          : bot.officeStatus === "aguardando_aprovacao"
            ? "AGUARDANDO APROVAÇÃO do usuário"
            : bot.officeStatus === "problema"
              ? `COM PROBLEMA (${bot.failedMissions} falhas)`
              : bot.officeStatus === "concluiu"
                ? "concluiu tarefa recentemente"
                : "disponível";
      const role = bot.currentMission?.delegationRole ? ` [papel: ${bot.currentMission.delegationRole}]` : "";
      lines.push(`- ${bot.name} (${bot.handle ?? bot.id}): ${state}${role}.`);
    }
    if (overview.needsAttention.length) {
      lines.push(
        "PRECISAM DE INTERVENÇÃO:",
        ...overview.needsAttention.map((entry) => `- ${entry.name}: ${entry.reason}`)
      );
    } else {
      lines.push("Nenhum bot precisa de intervenção agora.");
    }
    lines.push(
      `Delegações ativas na equipe: ${overview.team.activeDelegations}. Missões do Nix em execução: ${overview.nix.runningMissions}.`
    );
    return ok("bots.overview", input, lines.join("\n").slice(0, 4000));
  } catch (err) {
    console.error("[bots/overview] falhou", err);
    return fail("bots.overview", input, "OVERVIEW_FAILED", "Falha ao consultar o estado da equipe.");
  }
}

/**
 * 0040 — Árvore de delegação da missão do próprio execution (ou da missão
 * informada, desde que pertença ao usuário). O Nix usa esta tool para
 * ACOMPANHAR as missões-filhas com estados reais, IDENTIFICAR falhas para
 * redistribuir (nova delegação com nova idempotencyKey — nunca reusar a
 * chave da tentativa falhada) e saber quando TODAS as filhas terminaram,
 * momento de consolidar o resultado na missão principal.
 *
 * Fail-closed: falha de consulta NUNCA é apresentada como "sem filhas".
 */
const CHILD_STATE_LABELS: Record<string, string> = {
  RUNNING: "EM EXECUÇÃO",
  COMPLETED: "CONCLUÍDA",
  FAILED: "FALHOU",
  CANCELLED: "CANCELADA",
  PENDING: "PENDENTE",
  OTHER: "EM OUTRO ESTADO",
};

export async function runBotsChildren(input: string, opts: RunOpts) {
  const sender = await resolveSender(opts);
  if (!sender.ok) {
    return fail("bots.children", input, sender.code, SENDER_FAILURE_MESSAGES[sender.code]);
  }
  const parsed = parseJson(input);
  const requested = typeof parsed.missionId === "string" ? parsed.missionId.trim() : "";
  const missionId = requested || sender.missionId;
  if (!missionId) {
    return fail(
      "bots.children",
      input,
      "NO_MISSION",
      'Sem missão no contexto atual. Informe "missionId" (id da missão principal) para consultar a árvore de delegação.'
    );
  }

  // Ownership: a missão informada precisa pertencer ao usuário (fail-closed;
  // falha de consulta é distinta de "missão inexistente").
  try {
    const owned = await getDb()
      .select({ id: missions.id })
      .from(missions)
      .where(and(eq(missions.id, missionId), eq(missions.userId, opts.userId)))
      .limit(1);
    if (!owned[0]) {
      return fail("bots.children", input, "MISSION_NOT_FOUND", "Missão não encontrada nesta conta.");
    }
  } catch (err) {
    console.error("[bots/children] consulta da missão falhou", err);
    return fail("bots.children", input, "LOOKUP_FAILED", "Falha ao validar a missão; tente novamente.");
  }

  try {
    const summary = await getChildMissionSummary(opts.userId, missionId);
    if (summary.counts.total === 0) {
      return ok(
        "bots.children",
        input,
        `Nenhuma missão-filha registrada para a missão ${missionId}. Use bots.delegate com "role" para distribuir responsabilidades — cada delegação cria uma missão-filha vinculada.`
      );
    }
    const lines: string[] = [
      `MISSÕES-FILHAS de ${missionId} (${summary.counts.total}): ${summary.counts.running} em execução, ${summary.counts.completed} concluídas, ${summary.counts.failed} falharam, ${summary.counts.cancelled} canceladas.`,
    ];
    for (const child of summary.children) {
      lines.push(
        `- [${CHILD_STATE_LABELS[child.state] ?? child.state}] "${child.objective.slice(0, 140)}" — bot ${child.botId ?? "(sem bot)"}${child.delegationRole ? ` | papel: ${child.delegationRole}` : ""} | missão: ${child.id}`
      );
    }
    if (summary.needsAttention.length) {
      lines.push(
        "FALHAS QUE EXIGEM AÇÃO:",
        ...summary.needsAttention.map(
          (child) =>
            `- "${child.objective.slice(0, 120)}" (${child.id}) falhou/cancelou. Para redistribuir, delegue NOVAMENTE com bots.delegate usando uma idempotencyKey NOVA (nunca a chave da tentativa falhada) e registre o impedimento com bots.message.`
        )
      );
    }
    lines.push(
      summary.allTerminal
        ? "TODAS as missões-filhas terminaram: consolide os resultados na missão principal e conclua-a com as evidências recebidas (relatórios em bots.message / rede interna)."
        : `Ainda há ${summary.counts.running} missão(ões)-filha em execução: acompanhe com bots.children antes de consolidar.`
    );
    return ok("bots.children", input, lines.join("\n").slice(0, 4000));
  } catch (err) {
    console.error("[bots/children] falhou", err);
    return fail("bots.children", input, "CHILDREN_FAILED", "Falha ao consultar a árvore de delegação.");
  }
}
