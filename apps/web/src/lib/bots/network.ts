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

import { and, desc, eq, or, count, isNull } from "drizzle-orm";
import { agents, botMessages, conversations, missions, runtimeJobs } from "@plutao/db";
import { getDb } from "@/lib/db";
import { sanitizeText } from "@/lib/security/sanitize";
import { BOT_KIND, PRIMARY_AGENT_KIND } from "./constants";
import { loadOwnedBot } from "./context";
import { serializeBotMissionContext, type SerializedBotMemory } from "./runtime";
import { recallBotMemories } from "./memories";
import { loadBotPromptExtras } from "./botExtrasStore";
import { createMissionRecord } from "@/lib/missions/createMissionRecord";
import { enqueueMissionExecutionJob } from "@/lib/runtime/durableJobs";
import { resolveUserBotCloudModelConfig } from "@/lib/runtime/model/resolveUserConfig";
import { isMissionStatus, TERMINAL_STATUSES } from "@/lib/missions/lifecycle";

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
  /**
   * Isenta a mensagem do limite de mensagens por missão. Uso restrito ao
   * relatório final garantido do worker — a política do relatório é
   * independente do limite de comunicação da conversa.
   */
  skipMissionLimit?: boolean;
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

  if (input.missionId && !input.skipMissionLimit) {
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

export type ListNetworkMessagesResult =
  | { ok: true; messages: BotMessageRecord[] }
  | { ok: false; code: "QUERY_FAILED" };

/**
 * Histórico de comunicação do bot (mensagens enviadas e recebidas).
 * O filtro do bot vai no SQL (sender OU recipient) com ordenação por
 * `createdAt`; falha de consulta é SINALIZADA (ok:false) em vez de virar uma
 * lista vazia que a UI confundiria com "histórico vazio".
 */
export async function listBotNetworkMessages(
  botId: string,
  userId: string,
  limit: number = 50
): Promise<ListNetworkMessagesResult> {
  try {
    const rows = await getDb()
      .select()
      .from(botMessages)
      .where(
        and(
          eq(botMessages.userId, userId),
          or(eq(botMessages.senderId, botId), eq(botMessages.recipientId, botId))
        )
      )
      .orderBy(desc(botMessages.createdAt))
      .limit(Math.min(Math.max(1, limit), NETWORK_LIMITS.maxList));
    return { ok: true, messages: rows as BotMessageRecord[] };
  } catch (err) {
    console.error("[bots/network] list falhou", err);
    return { ok: false, code: "QUERY_FAILED" };
  }
}

/** Rede completa do usuário (visão de coordenação do Nix e da UI). */
export async function listUserNetworkMessages(
  userId: string,
  limit: number = 50
): Promise<ListNetworkMessagesResult> {
  try {
    const rows = await getDb()
      .select()
      .from(botMessages)
      .where(eq(botMessages.userId, userId))
      .orderBy(desc(botMessages.createdAt))
      .limit(Math.min(Math.max(1, limit), NETWORK_LIMITS.maxList));
    return { ok: true, messages: rows as BotMessageRecord[] };
  } catch (err) {
    console.error("[bots/network] listUser falhou", err);
    return { ok: false, code: "QUERY_FAILED" };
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
  /**
   * Conversa de onde a delegação partiu (chat principal): a missão
   * delegada nasce ligada a ela para o subagente aparecer ajudando
   * na própria conversa. Só liga se a conversa for do usuário;
   * sem isto, herda a conversa da missão-pai, quando houver.
   */
  conversationId?: string | null;
  /** Responsabilidade definida pelo coordenador (0040, <= 120 chars). */
  delegationRole?: unknown;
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
      /** Quem delega de fato (autoria registrada na rede). */
      sender: { kind: "nix" | "bot"; botId: string | null };
    }
  | {
      ok: false;
      code:
        | "BOT_NOT_FOUND"
        | "BOT_NOT_ACTIVE"
        | "INVALID_OBJECTIVE"
        | "PARENT_MISSION_NOT_FOUND"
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

  // Autoria: a missão de origem define quem delega. Missão do Nix (sem botId)
  // → Nix; missão de um bot → o bot executor da missão. A missão de origem
  // precisa pertencer ao usuário (ownership validado na própria consulta).
  const parent =
    input.parentMissionId != null
      ? await loadOwnedParentMission(input.userId, input.parentMissionId)
      : null;
  if (input.parentMissionId != null && !parent) {
    return { ok: false, code: "PARENT_MISSION_NOT_FOUND" };
  }
  // Vínculo com a conversa de origem (subagente visível no chat):
  // conversa explícita só liga com ownership confirmado; senão a
  // filha herda a conversa da missão-pai. Nunca liga conversa alheia.
  let linkedConversationId: string | null = parent?.conversationId ?? null;
  if (input.conversationId) {
    try {
      const rows = await getDb()
        .select({ id: conversations.id })
        .from(conversations)
        .where(
          and(eq(conversations.id, input.conversationId), eq(conversations.userId, input.userId))
        )
        .limit(1);
      linkedConversationId = rows[0]?.id ?? linkedConversationId;
    } catch (err) {
      console.error("[bots/network] vínculo com a conversa falhou (segue sem vínculo)", err);
    }
  }
  const parentDepth = parent ? parseDelegationDepth(parent.context) : 0;
  if (parentDepth >= NETWORK_LIMITS.maxDelegationDepth) {
    return { ok: false, code: "DEPTH_LIMIT_REACHED" };
  }
  const senderBotId = parent?.botId ?? null;
  const senderParty: { kind: "nix" | "bot"; botId: string | null } = senderBotId
    ? { kind: "bot", botId: senderBotId }
    : { kind: "nix", botId: null };

  // Memória durável ativa entra no contexto da missão (respeita memoryEnabled
  // e o orçamento do recall; nunca grava nada aqui). Falha transitória de
  // consulta degrada com log (memória é enriquecimento, não autorização).
  let memories: SerializedBotMemory[] = [];
  if (bot.memoryEnabled) {
    try {
      memories = (await recallBotMemories(bot.id, input.userId, undefined, objective)).map((memory) => ({
        content: memory.content,
        kind: memory.kind,
      }));
    } catch (err) {
      console.error("[bots/network] recall de memória para delegação falhou (segue sem memória)", err);
    }
  }

  const userContext = typeof input.context === "string" ? input.context.trim().slice(0, 6000) : "";
  const extras = await loadBotPromptExtras(bot.id, input.userId);
  const context = serializeBotMissionContext(userContext || null, bot, { memories, ...extras });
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
      conversationId: linkedConversationId,
      idempotencyKey: `bot:${bot.id}:${input.idempotencyKey}`,
      botId: bot.id,
      parentMissionId: parent?.id ?? null,
      delegationRole:
        typeof input.delegationRole === "string" && input.delegationRole.trim()
          ? input.delegationRole.trim().slice(0, 120)
          : null,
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
      // O wake mission_enqueued é publicado dentro de
      // enqueueMissionExecutionJob (wakePendingJob).
    } else {
      // Informação de apoio (id/do job existente); falha de consulta não
      // invalida a missão já deduplicada.
      try {
        const existing = await loadMissionJob(input.userId, created.mission.id);
        executionId = existing?.executionId ?? "";
        jobId = existing?.jobId ?? "";
      } catch (err) {
        console.error("[bots/network] consulta do job existente falhou", err);
      }
    }

    if (!created.deduplicated) {
      await sendNetworkMessage({
        userId: input.userId,
        sender: senderParty.botId
          ? { kind: "bot", id: senderParty.botId, label: parent?.botName ?? null }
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
      sender: senderParty,
    };
  } catch (err) {
    console.error("[bots/network] delegate falhou", err);
    return { ok: false, code: "ENQUEUE_FAILED" };
  }
}

type OwnedParentMission = {
  id: string;
  botId: string | null;
  botName: string | null;
  context: string | null;
  conversationId: string | null;
};

/**
 * Missão de origem da delegação — ownership obrigatório: missão inexistente ou
 * de outro usuário retorna null e a delegação é recusada (nunca delega com
 * autoridade emprestada de missão alheia).
 */
async function loadOwnedParentMission(userId: string, missionId: string): Promise<OwnedParentMission | null> {
  try {
    const rows = await getDb()
      .select({
        id: missions.id,
        botId: missions.botId,
        context: missions.context,
        conversationId: missions.conversationId,
      })
      .from(missions)
      .where(and(eq(missions.id, missionId), eq(missions.userId, userId)))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    let botName: string | null = null;
    if (row.botId) {
      const bot = await loadOwnedBot(row.botId, userId, { includeArchived: true });
      botName = bot?.name ?? null;
    }
    return {
      id: row.id,
      botId: row.botId ?? null,
      botName,
      context: row.context ?? null,
      conversationId: row.conversationId ?? null,
    };
  } catch {
    return null;
  }
}

export type BotInboxDeliveryResult =
  | {
      ok: true;
      missionId: string;
      status: string;
      deduplicated: boolean;
      queued: boolean;
      /** true quando um job ausente foi re-enfileirado (recuperação de falha). */
      repaired?: boolean;
      /** Estado real do job durável consultado durante a reconciliação. */
      jobStatus?: string;
    }
  | {
      ok: false;
      code:
        | "MESSAGE_NOT_FOUND"
        | "NOT_FOR_BOT"
        | "ALREADY_PROCESSED"
        | "DEPTH_LIMIT_REACHED"
        | "ENQUEUE_FAILED";
    };

/**
 * Estados de job tratados como VIVOS (nenhuma reconciliação além de sincronizar
 * o ciclo da mensagem): PENDING, RUNNING (lease do worker, inclusive recuperação
 * de lease expirado) e WAITING_APPROVAL (gate do usuário).
 */
const ALIVE_JOB_STATUSES = new Set(["PENDING", "RUNNING", "WAITING_APPROVAL"]);

/**
 * Garante que a missão reivindicada tenha um job durável — reconciliando o
 * estado REAL (mensagem × missão × execution × runtime job). Uma mensagem
 * reivindicada NUNCA fica presa:
 *  - falha de CONSULTA ≠ ausência de job: não repara nem marca failed
 *    (falha transitória é recuperável na próxima chamada);
 *  - job vivo (PENDING/RUNNING/WAITING_APPROVAL) → reuso; mensagem "failed"
 *    defasada é restaurada para "queued";
 *  - job SUCCEEDED → ciclo da mensagem é fechado a partir do estado terminal
 *    real da missão (processed em COMPLETED; failed em CANCELLED/FAILED/
 *    INCONCLUSIVE);
 *  - job FAILED/CANCELLED ou sem job → re-enfileiramento idempotente (o
 *    runtime reenfileira jobs não vivos com tentativas frescas); em duas
 *    chamadas simultâneas o perdedor da corrida re-verifica e reusa o job do
 *    vencedor (`runtime_jobs.execution_id` UNIQUE);
 *  - falha definitiva no enqueue → mensagem marcada "failed" e erro retornado.
 * Nenhum caminho devolve "queued" sem job durável ou mecanismo de recuperação.
 */
async function ensureInboxJob(
  userId: string,
  messageId: string,
  missionId: string,
  currentStatus?: string | null
): Promise<
  | { ok: true; queued: boolean; status: string; repaired: boolean; jobStatus?: string }
  | { ok: false; code: "ENQUEUE_FAILED" }
> {
  // Consulta fail-closed: falha de banco NUNCA é tratada como "não existe job".
  let existingJob: { status: string } | null = null;
  try {
    existingJob = await loadMissionJob(userId, missionId);
  } catch (err) {
    console.error("[bots/network] verificação de job do inbox falhou (transitório; nada é alterado)", err);
    return { ok: false, code: "ENQUEUE_FAILED" };
  }

  if (existingJob) {
    const jobStatus = String(existingJob.status ?? "PENDING").toUpperCase();
    if (jobStatus === "SUCCEEDED") {
      // O job concluiu: fechar o ciclo da mensagem pelo estado REAL da missão.
      try {
        const missionStatus = await loadMissionStatus(userId, missionId);
        if (missionStatus && isMissionStatus(missionStatus)) {
          const missionOk = missionStatus === "COMPLETED";
          if (TERMINAL_STATUSES.has(missionStatus)) {
            await settleInboxForMission(userId, missionId, missionOk);
            return { ok: true, queued: false, status: missionOk ? "PROCESSED" : "FAILED", repaired: false, jobStatus };
          }
        }
        // Missão ainda não terminal (reconciliação do runtime pendente): a
        // mensagem permanece "queued" — marcar processed seria mentir.
        return { ok: true, queued: false, status: "QUEUED", repaired: false, jobStatus };
      } catch (err) {
        console.error("[bots/network] settle pós-job SUCCEEDED falhou", err);
        return { ok: true, queued: false, status: "QUEUED", repaired: false, jobStatus };
      }
    }
    if (ALIVE_JOB_STATUSES.has(jobStatus)) {
      // Job durável vivo: reuso. Se o status da mensagem ficou "failed" por
      // falha transitória anterior, o ciclo real é restaurado.
      if (currentStatus === "failed") {
        try {
          await getDb()
            .update(botMessages)
            .set({ status: "queued" })
            .where(and(eq(botMessages.id, messageId), eq(botMessages.userId, userId)))
            .returning({ id: botMessages.id });
        } catch (err) {
          console.error("[bots/network] restauração de status do inbox falhou", err);
        }
      }
      return { ok: true, queued: false, status: "QUEUED", repaired: false, jobStatus };
    }
    // Job FAILED/CANCELLED: o runtime reenfileira com tentativas frescas —
    // recuperação real, sem segunda fila.
    console.warn("[bots/network] job do inbox em estado terminal-falha; re-enfileirando", { missionId, jobStatus });
  }

  try {
    const queuedJob = await enqueueMissionExecutionJob({
      missionId,
      userId,
      requestId: `inbox-${messageId.slice(0, 40)}`,
      maxAttempts: 20,
    });
    const jobStatus = String(queuedJob.job.status ?? "PENDING");
    // O wake mission_enqueued é publicado dentro de
    // enqueueMissionExecutionJob (wakePendingJob).
    // Reparo: restaura o ciclo "queued" (a mensagem podia estar "failed").
    try {
      await getDb()
        .update(botMessages)
        .set({ status: "queued" })
        .where(and(eq(botMessages.id, messageId), eq(botMessages.userId, userId)))
        .returning({ id: botMessages.id });
    } catch (err) {
      console.error("[bots/network] reparo de status do inbox falhou", err);
    }
    return { ok: true, queued: true, status: jobStatus, repaired: true, jobStatus };
  } catch (err) {
    // Corrida de reparo: duas chamadas simultâneas podem competir pelo insert
    // (`runtime_jobs.execution_id` UNIQUE). Re-verificar: se o vencedor criou
    // o job, é um reuso legítimo — NÃO marcar a mensagem como failed.
    try {
      const winner = await loadMissionJob(userId, missionId);
      if (winner) {
        console.warn("[bots/network] reparo concorrente: job criado por outra chamada; reuso", { missionId });
        return { ok: true, queued: false, status: "QUEUED", repaired: false };
      }
    } catch (recheckErr) {
      console.error("[bots/network] re-checagem pós-conflito falhou", recheckErr);
    }
    console.error("[bots/network] re-enfileiramento do inbox falhou", err);
    // Falha definitiva: a mensagem não fica "queued" sem job durável.
    await markBotMessageStatus(userId, messageId, "failed");
    return { ok: false, code: "ENQUEUE_FAILED" };
  }
}

/**
 * Entrega REAL de mensagem da rede interna ao bot destinatário.
 *
 * Persistir a mensagem NÃO é entregar: aqui a mensagem vira um item de inbox
 * idempotente (`processing_mission_id`) processado por uma missão durável do
 * próprio runtime (mesma fila, mesmos gates, allowlist e limites anti-loop).
 * A chave de idempotência é `inbox:<message_id>` — reprocessar a mesma
 * mensagem reusa a missão existente em vez de duplicar trabalho.
 */
export async function enqueueBotInboxProcessing(input: {
  messageId: string;
  userId: string;
}): Promise<BotInboxDeliveryResult> {
  try {
    const rows = await getDb()
      .select()
      .from(botMessages)
      .where(and(eq(botMessages.id, input.messageId), eq(botMessages.userId, input.userId)))
      .limit(1);
    const message = rows[0] as (BotMessageRecord & { status?: string; processingMissionId?: string | null }) | undefined;
    if (!message || message.userId !== input.userId) {
      return { ok: false, code: "MESSAGE_NOT_FOUND" };
    }
    if (message.recipientKind !== "bot" || !message.recipientId) {
      return { ok: false, code: "NOT_FOR_BOT" };
    }
    // Mensagem já encerrada: nunca relatar "queued" para algo processado.
    if (message.status && ["processed", "dropped"].includes(message.status)) {
      return { ok: false, code: "ALREADY_PROCESSED" };
    }
    if (message.processingMissionId) {
      // Re-tentativa: a mensagem já tem missão reivindicada. Garantir que ela
      // tenha job durável — se o enqueue original falhou após o claim, a
      // entrega é reparada aqui em vez de devolver "deduplicada" mentirosa.
      const ensured = await ensureInboxJob(
        input.userId,
        input.messageId,
        message.processingMissionId,
        message.status
      );
      if (!ensured.ok) return ensured;
      return {
        ok: true,
        missionId: message.processingMissionId,
        status: ensured.status,
        deduplicated: !ensured.queued,
        queued: ensured.queued,
        repaired: ensured.repaired,
      };
    }

    const bot = await loadOwnedBot(message.recipientId, input.userId);
    if (!bot) return { ok: false, code: "NOT_FOR_BOT" };

    // Anti-loop: profundidade herdada da missão de origem (bot→bot). Mensagem
    // sem missão de origem (usuário/Nix direto) tem profundidade 0. Falha de
    // consulta NÃO é tratada como profundidade 0 (fail-closed).
    let parentDepth = 0;
    if (message.missionId) {
      let parentContext: string | null;
      try {
        parentContext = await loadMissionContextById(input.userId, message.missionId);
      } catch (err) {
        console.error("[bots/network] consulta de profundidade da missão de origem falhou", err);
        return { ok: false, code: "ENQUEUE_FAILED" };
      }
      parentDepth = parseDelegationDepth(parentContext);
    }
    if (parentDepth >= NETWORK_LIMITS.maxDelegationDepth) {
      await markBotMessageStatus(input.userId, input.messageId, "dropped");
      return { ok: false, code: "DEPTH_LIMIT_REACHED" };
    }

    const objective =
      (typeof message.subject === "string" && message.subject.trim()
        ? message.subject.trim()
        : message.body.trim().split("\n")[0].slice(0, 160)) || "Processar mensagem interna";
    const memories: SerializedBotMemory[] = bot.memoryEnabled
      ? (await recallBotMemories(bot.id, input.userId, undefined, `${message.subject ?? ""} ${message.body}`)).map((memory) => ({
          content: memory.content,
          kind: memory.kind,
        }))
      : [];
    const inboxContext = [
      "[MENSAGEM INTERNA RECEBIDA — PROCESSAR COMO TAREFA DO BOT]",
      `De: ${partyLabel(message.senderKind, message.senderLabel)}`,
      message.subject ? `Assunto: ${message.subject}` : "",
      `Mensagem: ${message.body}`,
    ]
      .filter(Boolean)
      .join("\n");
    const contextWithDepth = withDelegationDepth(
      serializeBotMissionContext(inboxContext.slice(0, 6000), bot, {
        memories,
        ...(await loadBotPromptExtras(bot.id, input.userId)),
      }),
      parentDepth + 1
    );

    const created = await createMissionRecord(input.userId, {
      objective: objective.slice(0, 500),
      context: contextWithDepth,
      constraints:
        "Processar a mensagem recebida como tarefa do bot; responder via bots.message (kind message/status) e concluir com resultado verificável.",
      definitionOfDone:
        "Responder à mensagem na rede interna com o resultado do processamento (ou o bloqueio explícito) e concluir a missão com estado real.",
      creationSource: "cockpit",
      conversationId: null,
      idempotencyKey: `inbox:${input.messageId}`,
      botId: bot.id,
    });

    // Idempotência do item de inbox: o claim é compare-and-swap (só quem
    // encontra a linha sem missão de processamento ganha). O perdedor da
    // corrida AINDA garante que exista job — nunca devolve "queued" sem job
    // durável só porque outra execução reivindicou primeiro.
    const claimed = await claimInboxMission(input.userId, input.messageId, created.mission.id);
    if (!claimed) {
      // Perdeu a corrida (ou falha transitória): reler o estado REAL do item.
      const reread = await getDb()
        .select({ status: botMessages.status, processingMissionId: botMessages.processingMissionId })
        .from(botMessages)
        .where(and(eq(botMessages.id, input.messageId), eq(botMessages.userId, input.userId)))
        .limit(1);
      const current = reread[0];
      if (!current?.processingMissionId) {
        // Claim falhou sem vencedor: falha definitiva desta tentativa.
        await markBotMessageStatus(input.userId, input.messageId, "failed");
        return { ok: false, code: "ENQUEUE_FAILED" };
      }
      const ensuredLost = await ensureInboxJob(
        input.userId,
        input.messageId,
        current.processingMissionId,
        current.status
      );
      if (!ensuredLost.ok) return ensuredLost;
      return {
        ok: true,
        missionId: current.processingMissionId,
        status: ensuredLost.status,
        deduplicated: true,
        queued: ensuredLost.queued,
        repaired: ensuredLost.repaired,
      };
    }

    const ensured = await ensureInboxJob(input.userId, input.messageId, created.mission.id, "queued");
    if (!ensured.ok) return ensured;

    return {
      ok: true,
      missionId: created.mission.id,
      status: ensured.status,
      deduplicated: !ensured.queued,
      queued: ensured.queued,
      repaired: ensured.repaired,
    };
  } catch (err) {
    console.error("[bots/network] inbox falhou", err);
    return { ok: false, code: "ENQUEUE_FAILED" };
  }
}

/**
 * Contexto da missão de origem (ownership obrigatório). FAIL-CLOSED: falha de
 * consulta PROPAGA — a profundidade anti-loop NUNCA é inferida como 0 por uma
 * falha de banco (isso deixaria uma cadeia no limite passar como nova).
 */
async function loadMissionContextById(userId: string, missionId: string): Promise<string | null> {
  const rows = await getDb()
    .select({ context: missions.context })
    .from(missions)
    .where(and(eq(missions.id, missionId), eq(missions.userId, userId)))
    .limit(1);
  return rows[0]?.context ?? null;
}

/** Marca o ciclo do item de inbox (status + processed_at) de forma idempotente. */
export async function markBotMessageStatus(
  userId: string,
  messageId: string,
  status: "pending" | "queued" | "processed" | "failed" | "dropped"
): Promise<boolean> {
  try {
    const updated = await getDb()
      .update(botMessages)
      .set({ status, processedAt: ["processed", "failed", "dropped"].includes(status) ? new Date() : null })
      .where(and(eq(botMessages.id, messageId), eq(botMessages.userId, userId)))
      .returning({ id: botMessages.id });
    return updated.length > 0;
  } catch (err) {
    console.error("[bots/network] status falhou", err);
    return false;
  }
}

/**
 * Fecha o ciclo do inbox no fim da missão de processamento: marca a mensagem
 * como processed/failed conforme o estado real da missão.
 */
export async function settleInboxForMission(
  userId: string,
  missionId: string,
  missionOk: boolean
): Promise<number> {
  try {
    const rows = await getDb()
      .select({ id: botMessages.id })
      .from(botMessages)
      .where(and(eq(botMessages.userId, userId), eq(botMessages.processingMissionId, missionId)));
    let settled = 0;
    for (const row of rows) {
      const done = await markBotMessageStatus(userId, row.id as string, missionOk ? "processed" : "failed");
      if (done) settled += 1;
    }
    return settled;
  } catch (err) {
    console.error("[bots/network] settle inbox falhou", err);
    return 0;
  }
}

/** Reivindica o item de inbox para uma missão (uma missão por mensagem). */
async function claimInboxMission(userId: string, messageId: string, missionId: string): Promise<boolean> {
  try {
    const updated = await getDb()
      .update(botMessages)
      .set({ status: "queued", processingMissionId: missionId })
      .where(
        and(
          eq(botMessages.id, messageId),
          eq(botMessages.userId, userId),
          isNull(botMessages.processingMissionId)
        )
      )
      .returning({ id: botMessages.id });
    return updated.length > 0;
  } catch (err) {
    console.error("[bots/network] claim inbox falhou", err);
    return false;
  }
}

/**
 * Job durável da missão — FAIL-CLOSED: falha de consulta PROPAGA (nunca é
 * confundida com "não existe job", o que dispararia reparo indevido).
 */
async function loadMissionJob(
  userId: string,
  missionId: string
): Promise<{ executionId: string; jobId: string; status: string } | null> {
  const rows = await getDb()
    .select({ id: runtimeJobs.id, executionId: runtimeJobs.executionId, status: runtimeJobs.status })
    .from(runtimeJobs)
    .where(and(eq(runtimeJobs.userId, userId), eq(runtimeJobs.missionId, missionId)))
    .limit(1);
  const row = rows[0];
  return row
    ? { executionId: row.executionId ?? "", jobId: row.id, status: String(row.status ?? "PENDING") }
    : null;
}

/** Estado atual da missão (ownership obrigatório); PROPAGA falha de consulta. */
async function loadMissionStatus(userId: string, missionId: string): Promise<string | null> {
  const rows = await getDb()
    .select({ status: missions.status })
    .from(missions)
    .where(and(eq(missions.id, missionId), eq(missions.userId, userId)))
    .limit(1);
  return rows[0]?.status ?? null;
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
