/**
 * Rede interna de comunicação do Plutão (0037).
 *
 * Mensagens REAIS e persistidas em `bot_messages` — nunca texto inventado em
 * prompt. Todo envio valida ownership server-side (remetente e destinatário
 * pertencem ao mesmo usuário), respeita allowlist/função e grava trilha com
 * vínculo opcional de missão/tarefa.
 *
 * Guardas anti-loop:
 *  - profundidade máxima de delegação em cadeia (delegação de delegação);
 *  - teto de mensagens/delegações por missão;
 *  - delegações são idempotentes (chave determinística por missão do Nix).
 */

import { and, desc, eq, count } from "drizzle-orm";
import { agents, botMessages, missions, runtimeJobs } from "@plutao/db";
import { getDb } from "@/lib/db";
import { sanitizeText } from "@/lib/security/sanitize";
import { BOT_KIND, PRIMARY_AGENT_KIND } from "./constants";
import { loadOwnedBot } from "./context";
import { serializeBotMissionContext } from "./runtime";
import { createMissionRecord } from "@/lib/missions/createMissionRecord";
import { enqueueMissionExecutionJob } from "@/lib/runtime/durableJobs";
import { publishRuntimeWorkerWake } from "@/lib/runtime/workerQueue";
import { resolveUserBotCloudModelConfig } from "@/lib/runtime/model/resolveUserConfig";

export const NETWORK_LIMITS = {
  maxBody: 4000,
  maxSubject: 160,
  /** Teto de mensagens trocadas dentro de uma mesma missão (anti-tempestade). */
  maxMessagesPerMission: 30,
  /** Profundidade máxima de delegação em cadeia (Nix→bot→bot; termina aqui). */
  maxDelegationDepth: 2,
  maxList: 100,
} as const;

export const DELEGATION_DEPTH_MARKER = "\n<plutao-delegation:v1>";
export const DELEGATION_DEPTH_CLOSE = "</plutao-delegation>";

export type NetworkPartyKind = "nix" | "bot" | "user";

export type BotMessageRecord = {
  id: string;
  userId: string;
  senderKind: string;
  senderId: string | null;
  senderLabel: string | null;
  recipientKind: string;
  recipientId: string | null;
  recipientLabel: string | null;
  kind: string;
  subject: string | null;
  body: string;
  missionId: string | null;
  taskId: string | null;
  readAt: Date | null;
  createdAt: Date | null;
};

export type BotDirectoryEntry = {
  id: string;
  name: string;
  handle: string | null;
  description: string | null;
  avatar: string | null;
  avatarUrl: string | null;
  tools: string[];
  status: string;
  isArchived: boolean;
};

export const MESSAGE_KINDS = [
  "message",
  "delegation",
  "status",
  "report",
  "approval_request",
  "handoff",
] as const;
export type BotMessageKind = (typeof MESSAGE_KINDS)[number];

export function isBotMessageKind(value: unknown): value is BotMessageKind {
  return typeof value === "string" && (MESSAGE_KINDS as readonly string[]).includes(value);
}

/** Profundidade de delegação carregada no contexto de uma missão. */
export function parseDelegationDepth(context: unknown): number {
  if (typeof context !== "string") return 0;
  const open = context.lastIndexOf(DELEGATION_DEPTH_MARKER);
  if (open < 0) return 0;
  const end = context.indexOf(DELEGATION_DEPTH_CLOSE, open + DELEGATION_DEPTH_MARKER.length);
  if (end < 0) return 0;
  const raw = context.slice(open + DELEGATION_DEPTH_MARKER.length, end).trim();
  const depth = Number(JSON.parse(raw || "0").depth);
  return Number.isFinite(depth) && depth > 0 ? Math.floor(depth) : 0;
}

export function withDelegationDepth(context: string | null, depth: number): string {
  const base = context ?? "";
  const withoutMarker = base
    .split(DELEGATION_DEPTH_MARKER)[0]
    ?.replace(/\s*$/, "") ?? "";
  const marker = `${DELEGATION_DEPTH_MARKER}${JSON.stringify({ depth })}${DELEGATION_DEPTH_CLOSE}`;
  return `${withoutMarker}${withoutMarker ? "\n" : ""}${marker}`;
}

export type SendNetworkMessageInput = {
  userId: string;
  sender: { kind: NetworkPartyKind; id?: string | null; label?: string | null };
  recipient: { kind: NetworkPartyKind; id?: string | null; label?: string | null };
  kind?: BotMessageKind;
  subject?: unknown;
  body: unknown;
  missionId?: string | null;
  taskId?: string | null;
};

export type SendNetworkMessageResult =
  | { ok: true; message: BotMessageRecord }
  | { ok: false; code: "INVALID_BODY" | "INVALID_RECIPIENT" | "INVALID_SENDER" | "RECIPIENT_ARCHIVED" | "MISSION_LIMIT_REACHED" | "PERSIST_FAILED" };

/**
 * Valida e envia uma mensagem interna. Toda validação é server-side: os ids
 * de remetente/destinatário são resolvidos no banco do próprio usuário.
 */
export async function sendNetworkMessage(
  input: SendNetworkMessageInput
): Promise<SendNetworkMessageResult> {
  const body = typeof input.body === "string" ? sanitizeText(input.body.trim()) : "";
  if (!body) return { ok: false, code: "INVALID_BODY" };
  if (body.length > NETWORK_LIMITS.maxBody) {
    return { ok: false, code: "INVALID_BODY" };
  }
  const subject =
    typeof input.subject === "string" && input.subject.trim()
      ? sanitizeText(input.subject.trim().slice(0, NETWORK_LIMITS.maxSubject))
      : null;
  const kind = input.kind ?? "message";

  if (input.missionId) {
    const limit = await assertMissionMessageBudget(input.userId, input.missionId);
    if (!limit) return { ok: false, code: "MISSION_LIMIT_REACHED" };
  }

  const sender = await resolveParty(input.userId, input.sender);
  if (!sender) return { ok: false, code: "INVALID_SENDER" };
  const recipient = await resolveParty(input.userId, input.recipient);
  if (!recipient) return { ok: false, code: "INVALID_RECIPIENT" };
  if (recipient.kind === "bot") {
    const recipientBot = await loadOwnedBot(recipient.id!, input.userId, { includeArchived: true });
    if (!recipientBot) return { ok: false, code: "INVALID_RECIPIENT" };
    if (recipientBot.isArchived || recipientBot.status === "archived") {
      return { ok: false, code: "RECIPIENT_ARCHIVED" };
    }
  }

  try {
    const inserted = await getDb()
      .insert(botMessages)
      .values({
        userId: input.userId,
        senderKind: sender.kind,
        senderId: sender.kind === "nix" || sender.kind === "user" ? null : sender.id,
        senderLabel: sender.label,
        recipientKind: recipient.kind,
        recipientId: recipient.kind === "nix" || recipient.kind === "user" ? null : recipient.id,
        recipientLabel: recipient.label,
        kind,
        subject,
        body,
        missionId: input.missionId ?? null,
        taskId: input.taskId ?? null,
      })
      .returning();
    return { ok: true, message: inserted[0] as BotMessageRecord };
  } catch (err) {
    console.error("[bots/network] send falhou", err);
    return { ok: false, code: "PERSIST_FAILED" };
  }
}

async function assertMissionMessageBudget(userId: string, missionId: string): Promise<boolean> {
  try {
    const rows = await getDb()
      .select({ total: count() })
      .from(botMessages)
      .where(and(eq(botMessages.userId, userId), eq(botMessages.missionId, missionId)));
    return Number(rows[0]?.total ?? 0) < NETWORK_LIMITS.maxMessagesPerMission;
  } catch (err) {
    console.error("[bots/network] budget falhou", err);
    return false;
  }
}

type PartySpec = { kind: NetworkPartyKind; id?: string | null; label?: string | null };

/**
 * Resolve e valida uma ponta da conversa contra o banco do usuário.
 * Bots precisam existir na conta; "nix" e "user" não carregam id.
 */
async function resolveParty(
  userId: string,
  party: PartySpec
): Promise<{ kind: NetworkPartyKind; id: string | null; label: string | null } | null> {
  if (party.kind === "nix" || party.kind === "user") {
    return { kind: party.kind, id: null, label: party.label ?? (party.kind === "nix" ? "Nix" : "Você") };
  }
  if (party.kind !== "bot" || !party.id) return null;
  const bot = await loadOwnedBot(party.id, userId, { includeArchived: true });
  if (!bot) return null;
  return { kind: "bot", id: bot.id, label: bot.name };
}

/** Histórico de comunicação do bot (mensagens enviadas e recebidas). */
export async function listBotNetworkMessages(
  botId: string,
  userId: string,
  limit: number = 50
): Promise<BotMessageRecord[]> {
  try {
    const rows = await getDb()
      .select()
      .from(botMessages)
      .where(
        and(
          eq(botMessages.userId, userId),
          desc(botMessages.createdAt),
        )
      )
      .limit(Math.min(Math.max(1, limit), NETWORK_LIMITS.maxList));
    return (rows as BotMessageRecord[]).filter(
      (row) => row.senderId === botId || row.recipientId === botId
    );
  } catch (err) {
    console.error("[bots/network] list falhou", err);
    return [];
  }
}

/** Rede completa do usuário (visão de coordenação do Nix e da UI). */
export async function listUserNetworkMessages(
  userId: string,
  limit: number = 50
): Promise<BotMessageRecord[]> {
  try {
    const rows = await getDb()
      .select()
      .from(botMessages)
      .where(eq(botMessages.userId, userId))
      .orderBy(desc(botMessages.createdAt))
      .limit(Math.min(Math.max(1, limit), NETWORK_LIMITS.maxList));
    return rows as BotMessageRecord[];
  } catch (err) {
    console.error("[bots/network] listUser falhou", err);
    return [];
  }
}

/** Diretório de bots do usuário (para localizar por nome/especialização). */
export async function listBotDirectory(userId: string): Promise<BotDirectoryEntry[]> {
  try {
    const rows = await getDb()
      .select({
        id: agents.id,
        name: agents.name,
        handle: agents.handle,
        description: agents.description,
        avatar: agents.avatar,
        avatarUrl: agents.avatarUrl,
        tools: agents.tools,
        status: agents.status,
        isArchived: agents.isArchived,
      })
      .from(agents)
      .where(and(eq(agents.userId, userId), eq(agents.kind, BOT_KIND)))
      .orderBy(desc(agents.updatedAt));
    return rows as BotDirectoryEntry[];
  } catch (err) {
    console.error("[bots/network] directory falhou", err);
    return [];
  }
}

export type DelegateToBotInput = {
  userId: string;
  botId: string;
  objective: unknown;
  context?: unknown;
  /** Missão de origem (quando a delegação vem de dentro de outra missão). */
  parentMissionId?: string | null;
  idempotencyKey: string;
};

export type DelegateToBotResult =
  | {
      ok: true;
      missionId: string;
      executionId: string;
      jobId: string;
      status: string;
      deduplicated: boolean;
    }
  | {
      ok: false;
      code:
        | "BOT_NOT_FOUND"
        | "BOT_NOT_ACTIVE"
        | "INVALID_OBJECTIVE"
        | "DEPTH_LIMIT_REACHED"
        | "ENQUEUE_FAILED";
    };

/**
 * Delegação real: cria missão vinculada ao bot (missions.bot_id), preserva o
 * perfil do bot no contexto durável, enfileira no runtime existente e registra
 * a mensagem de delegação na rede interna. Idempotente pela chave recebida.
 */
export async function delegateTaskToBot(
  input: DelegateToBotInput
): Promise<DelegateToBotResult> {
  const objective = typeof input.objective === "string" ? input.objective.trim() : "";
  if (objective.length < 3 || objective.length > 500) {
    return { ok: false, code: "INVALID_OBJECTIVE" };
  }
  const bot = await loadOwnedBot(input.botId, input.userId);
  if (!bot || bot.isArchived || bot.status === "archived") {
    return { ok: false, code: "BOT_NOT_FOUND" };
  }
  if (bot.status !== "active") {
    return { ok: false, code: "BOT_NOT_ACTIVE" };
  }

  const parentContext =
    input.parentMissionId != null ? await loadMissionContext(input.userId, input.parentMissionId) : null;
  const parentDepth = parseDelegationDepth(parentContext);
  if (parentDepth >= NETWORK_LIMITS.maxDelegationDepth) {
    return { ok: false, code: "DEPTH_LIMIT_REACHED" };
  }

  const userContext = typeof input.context === "string" ? input.context.trim().slice(0, 6000) : "";  const context = serializeBotMissionContext(
    userContext || null,
    bot
  );
  const depth = parentDepth + 1;
  const contextWithDepth = withDelegationDepth(context, depth);

  const model = await resolveUserBotCloudModelConfig(input.userId, bot.model);
  if (!model.ok) {
    return { ok: false, code: "ENQUEUE_FAILED" };
  }

  try {
    const created = await createMissionRecord(input.userId, {
      objective,
      context: contextWithDepth,
      constraints:
        "O bot s\u00f3 pode usar as ferramentas habilitadas em seu perfil. Comunica\u00e7\u00e3o interna e escritas externas continuam sujeitas \u00e0s permiss\u00f5es do usu\u00e1rio e ao Write Gate.",
      definitionOfDone:
        "Concluir o objetivo com resultados e evid\u00eancias verific\u00e1veis; se bloqueado, registrar exatamente o impedimento e o pr\u00f3ximo passo seguro.",
      creationSource: "cockpit",
      conversationId: null,
      idempotencyKey: `bot:${bot.id}:${input.idempotencyKey}`,
      botId: bot.id,
    });

    let executionId = "";
    let jobId = "";
    let jobStatus: string = created.mission.status;
    if (!created.deduplicated) {
      const queued = await enqueueMissionExecutionJob({
        missionId: created.mission.id,
        userId: input.userId,
        requestId: `bot-${bot.id}-${input.idempotencyKey.slice(0, 40)}`,
        maxAttempts: 20,
      });
      executionId = queued.execution.id ?? "";
      jobId = queued.job.id ?? "";
      jobStatus = String(queued.job.status);
      if (jobStatus.toUpperCase() === "PENDING") {
        await publishRuntimeWorkerWake("mission_enqueued");
      }
    } else {
      const existing = await loadMissionJob(input.userId, created.mission.id);
      executionId = existing?.executionId ?? "";
      jobId = existing?.jobId ?? "";
    }

    if (!created.deduplicated) {
      await sendNetworkMessage({
        userId: input.userId,
        sender: input.parentMissionId
          ? { kind: "bot", id: bot.id, label: bot.name }
          : { kind: "nix", label: "Nix" },
        recipient: { kind: "bot", id: bot.id, label: bot.name },
        kind: "delegation",
        subject: objective.slice(0, NETWORK_LIMITS.maxSubject),
        body: objective,
        missionId: created.mission.id,
      });
    }

    return {
      ok: true,
      missionId: created.mission.id,
      executionId,
      jobId,
      status: jobStatus,
      deduplicated: created.deduplicated,
    };
  } catch (err) {
    console.error("[bots/network] delegate falhou", err);
    return { ok: false, code: "ENQUEUE_FAILED" };
  }
}

async function loadMissionContext(userId: string, missionId: string): Promise<string | null> {
  try {
    const rows = await getDb()
      .select({ context: missions.context })
      .from(missions)
      .where(and(eq(missions.id, missionId), eq(missions.userId, userId)))
      .limit(1);
    return rows[0]?.context ?? null;
  } catch {
    return null;
  }
}

async function loadMissionJob(
  userId: string,
  missionId: string
): Promise<{ executionId: string; jobId: string } | null> {
  try {
    const rows = await getDb()
      .select({ id: runtimeJobs.id, executionId: runtimeJobs.executionId })
      .from(runtimeJobs)
      .where(and(eq(runtimeJobs.userId, userId), eq(runtimeJobs.missionId, missionId)))
      .limit(1);
    return rows[0] ? { executionId: rows[0].executionId ?? "", jobId: rows[0].id } : null;
  } catch {
    return null;
  }
}

/** Marca mensagens do bot como lidas (uso pela UI e pelo runtime). */
export async function markBotMessagesRead(botId: string, userId: string): Promise<number> {
  try {
    const updated = await getDb()
      .update(botMessages)
      .set({ readAt: new Date() })
      .where(
        and(
          eq(botMessages.userId, userId),
          eq(botMessages.recipientKind, "bot"),
          eq(botMessages.recipientId, botId)
        )
      )
      .returning({ id: botMessages.id });
    return updated.length;
  } catch (err) {
    console.error("[bots/network] markRead falhou", err);
    return 0;
  }
}

/** Rótulo do remetente para exibição (nunca expõe dados de outro usuário). */
export function partyLabel(kind: string, label: string | null): string {
  if (kind === "nix") return label ?? "Nix";
  if (kind === "user") return label ?? "Você";
  return label ?? "Bot";
}

/** Garante kind coerente para agents (uso interno). */
export function isPrimaryKind(kind: string): boolean {
  return kind === PRIMARY_AGENT_KIND;
}
