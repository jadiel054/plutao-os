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
import { executions, missions } from "@plutao/db";
import { getDb } from "@/lib/db";
import {
  NETWORK_LIMITS,
  delegateTaskToBot,
  listBotDirectory,
  sendNetworkMessage,
  type BotDirectoryEntry,
} from "@/lib/bots/network";
import { getBotOperationalStatus } from "@/lib/bots/status";
import type { ToolName } from "./types";

type RunOpts = {
  executionId?: string;
  userId: string;
};

type ResolvedSender = {
  missionId: string | null;
  senderBotId: string | null;
  senderBotName: string | null;
};

async function resolveSender(opts: RunOpts): Promise<ResolvedSender> {
  if (!opts.executionId) {
    return { missionId: null, senderBotId: null, senderBotName: null };
  }
  try {
    const rows = await getDb()
      .select({ missionId: executions.missionId })
      .from(executions)
      .where(and(eq(executions.id, opts.executionId), eq(executions.userId, opts.userId)))
      .limit(1);
    const missionId = rows[0]?.missionId ?? null;
    if (!missionId) return { missionId: null, senderBotId: null, senderBotName: null };
    const missionRows = await getDb()
      .select({ botId: missions.botId })
      .from(missions)
      .where(and(eq(missions.id, missionId), eq(missions.userId, opts.userId)))
      .limit(1);
    const botId = missionRows[0]?.botId ?? null;
    if (!botId) return { missionId, senderBotId: null, senderBotName: null };
    const directory = await listBotDirectory(opts.userId);
    const bot = directory.find((entry) => entry.id === botId) ?? null;
    return { missionId, senderBotId: botId, senderBotName: bot?.name ?? null };
  } catch {
    return { missionId: null, senderBotId: null, senderBotName: null };
  }
}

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
  const targetBotId = typeof parsed.botId === "string" && parsed.botId ? parsed.botId : sender.senderBotId;
  if (!targetBotId) {
    return ok("bots.status", input, "Informe botId para consultar um bot; sem botId, esta missão não pertence a um bot.");
  }
  const status = await getBotOperationalStatus(targetBotId, opts.userId);
  return ok(
    "bots.status",
    input,
    [
      `Bot ${targetBotId}: ${status.availability === "busy" ? "OCUPADO" : "DISPONÍVEL"}.`,
      `Missões: ${status.totalMissions} total | ${status.runningMissions} em execução | ${status.completedMissions} concluídas | ${status.failedMissions} falhadas.`,
      status.lastReport
        ? `Último relatório: ${status.lastReport.body.slice(0, 600)}`
        : "Sem relatórios registrados ainda.",
    ].join("\n")
  );
}

export async function runBotsMessage(input: string, opts: RunOpts) {
  const parsed = parseJson(input);
  const sender = await resolveSender(opts);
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
  return ok("bots.message", input, `Mensagem entregue a ${recipient.label ?? recipient.kind} (${result.message.id}).`);
}

export async function runBotsDelegate(input: string, opts: RunOpts) {
  const parsed = parseJson(input);
  const sender = await resolveSender(opts);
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
    idempotencyKey,
  });
  if (!result.ok) {
    const messages: Record<string, string> = {
      BOT_NOT_FOUND: "Bot não encontrado ou arquivado.",
      BOT_NOT_ACTIVE: "O bot existe mas não está ativo; ative-o antes de delegar.",
      INVALID_OBJECTIVE: "O objetivo deve ter de 3 a 500 caracteres.",
      DEPTH_LIMIT_REACHED: `Profundidade máxima de ${NETWORK_LIMITS.maxDelegationDepth} delegações em cadeia atingida — trate o trabalho nesta missão.`,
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
