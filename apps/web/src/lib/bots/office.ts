/**
 * Escritório Digital (frente 0040) — visão consolidada da equipe.
 *
 * Tudo derivado EXCLUSIVAMENTE de dados persistidos: `agents` (bots do
 * usuário), `missions` (estados reais, delegação com `parent_mission_id`),
 * `bot_messages` (delegações e relatórios) e gates pendentes. Nenhum estado
 * simulado. Reutiliza `getBotStatuses` (0037) — não duplica agregação.
 */

import { and, desc, eq } from "drizzle-orm";
import { agents, botMessages, missions } from "@plutao/db";
import { getDb } from "@/lib/db";
import { presenceObjectiveLabel } from "@/lib/computer/sessionPhase";
import { getBotStatuses } from "./status";

export type OfficeBotStatus =
  | "disponivel"
  | "trabalhando"
  | "colaborando"
  | "aguardando_aprovacao"
  | "aguardando_login"
  | "problema"
  | "concluiu"
  | "arquivado";

export type OfficeBot = {
  id: string;
  name: string;
  description: string | null;
  avatar: string | null;
  avatarUrl: string | null;
  handle: string | null;
  autonomyLevel: string;
  memoryEnabled: boolean;
  isArchived: boolean;
  /** Estado operacional derivado dos dados reais (nunca aleatório). */
  officeStatus: OfficeBotStatus;
  /** Rótulo único de presença (run/gate) — mesma projeção da sala. */
  presenceLabel: string;
  presenceTone: string;
  /**
   * Objetivo da tarefa do run (quando não há missão corrente), com
   * origem nomeada quando cruza superfície ("tarefa do chat
   * principal: …").
   */
  presenceObjective: string | null;
  /** Execução efetiva da presença (fantasma pós-cancelamento fora). */
  presenceExecuting: boolean;
  waitingLogin: boolean;
  cancelledWait: boolean;
  availability: "busy" | "available";
  runningMissions: number;
  /** Missões + tarefa do run — o contador que o card mostra. */
  activeExecutions: number;
  pendingApprovalMissions: number;
  failedMissions: number;
  completedMissions: number;
  totalMissions: number;
  /** Missão em execução agora (a mais recente RUNNING), se houver. */
  currentMission: {
    id: string;
    objective: string;
    currentState: string;
    delegationRole: string | null;
    parentMissionId: string | null;
    updatedAt: Date | null;
  } | null;
  /** Submissões recebidas por delegação (parentMissionId ≠ null). */
  delegatedMissions: number;
  /** Delegações FEITAS por este bot a outros (bot_messages kind=delegation). */
  delegationsMade: number;
  lastReport: {
    id: string;
    body: string;
    missionId: string | null;
    createdAt: Date | null;
  } | null;
};

export type OfficeOverview = {
  generatedAt: string;
  bots: OfficeBot[];
  nix: {
    runningMissions: number;
    pendingApprovalMissions: number;
    failedMissions: number;
  };
  team: {
    total: number;
    active: number;
    archived: number;
    busy: number;
    withProblems: number;
    activeDelegations: number;
  };
  /** Bots que o Nix deve olhar primeiro (falha recente ou aprovação pendente). */
  needsAttention: Array<{ botId: string; name: string; reason: string }>;
};

const RUNNING_STATES = new Set(["RUNNING", "EXECUTING", "IN_PROGRESS"]);

function officeStatusOf(input: {
  isArchived: boolean;
  waitingLogin?: boolean;
  runActive?: boolean;
  running: number;
  pendingApproval: number;
  failed: number;
  delegated: number;
  completedRecent: boolean;
}): OfficeBotStatus {
  if (input.isArchived) return "arquivado";
  if (input.waitingLogin) return "aguardando_login";
  if (input.pendingApproval > 0) return "aguardando_aprovacao";
  if (input.runActive) return "trabalhando";
  if (input.failed > 0 && input.running === 0) return "problema";
  if (input.running > 0 && input.delegated > 0) return "colaborando";
  if (input.running > 0) return "trabalhando";
  if (input.completedRecent) return "concluiu";
  return "disponivel";
}

/**
 * Visão geral do escritório do usuário. Falha de banco PROPAGA (o chamador
 * decide como sinalizar — a API devolve 503, nunca uma equipe "vazia" falsa).
 */
export async function getOfficeOverview(userId: string): Promise<OfficeOverview> {
  const botRows = await getDb()
    .select({
      id: agents.id,
      name: agents.name,
      description: agents.description,
      avatar: agents.avatar,
      avatarUrl: agents.avatarUrl,
      handle: agents.handle,
      autonomyLevel: agents.autonomyLevel,
      memoryEnabled: agents.memoryEnabled,
      isArchived: agents.isArchived,
      status: agents.status,
    })
    .from(agents)
    .where(and(eq(agents.userId, userId), eq(agents.kind, "bot")))
    .orderBy(desc(agents.updatedAt))
    .limit(100);

  const statuses = await getBotStatuses(
    botRows.map((row) => row.id),
    userId
  );

  // Missões delegadas recebidas por bot (parentMissionId ≠ null) e a missão
  // corrente de cada bot — uma consulta limitada por usuário (ownership).
  const missionRows = await getDb()
    .select({
      id: missions.id,
      botId: missions.botId,
      objective: missions.objective,
      currentState: missions.currentState,
      status: missions.status,
      delegationRole: missions.delegationRole,
      parentMissionId: missions.parentMissionId,
      updatedAt: missions.updatedAt,
    })
    .from(missions)
    .where(eq(missions.userId, userId))
    .orderBy(desc(missions.updatedAt))
    .limit(500);

  // Delegações FEITAS por bots (rastreabilidade da rede interna, 0037).
  const delegationRows = await getDb()
    .select({ senderId: botMessages.senderId })
    .from(botMessages)
    .where(and(eq(botMessages.userId, userId), eq(botMessages.kind, "delegation")))
    .orderBy(desc(botMessages.createdAt))
    .limit(200);

  const delegationsMadeBy = new Map<string, number>();
  for (const row of delegationRows) {
    if (typeof row.senderId === "string" && row.senderId) {
      delegationsMadeBy.set(row.senderId, (delegationsMadeBy.get(row.senderId) ?? 0) + 1);
    }
  }

  const now = Date.now();
  const RECENT_MS = 24 * 60 * 60 * 1000;
  const bots: OfficeBot[] = botRows.map((row) => {
    const status = statuses.get(row.id);
    const own = missionRows.filter((mission) => mission.botId === row.id);
    const current =
      own.find((mission) => RUNNING_STATES.has(String(mission.currentState ?? mission.status).toUpperCase())) ?? null;
    const delegated = own.filter((mission) => mission.parentMissionId != null).length;
    const completedRecent = own.some((mission) => {
      const state = String(mission.currentState ?? mission.status).toUpperCase();
      const at = mission.updatedAt ? new Date(mission.updatedAt).getTime() : 0;
      return state === "COMPLETED" && now - at < RECENT_MS;
    });
    const running = status?.runningMissions ?? 0;
    const presence = status?.presence;
    const runCounts = Boolean(
      presence && (presence.executing || presence.waitingLogin)
    );
    const activeExecutions =
      status?.activeExecutions ?? running + (runCounts && running === 0 ? 1 : 0);
    const failed = status?.failedMissions ?? 0;
    const pendingApproval = status?.pendingApprovalMissions ?? 0;
    const isArchived = Boolean(row.isArchived) || row.status === "archived";
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      avatar: row.avatar,
      avatarUrl: row.avatarUrl,
      handle: row.handle,
      autonomyLevel: row.autonomyLevel,
      memoryEnabled: row.memoryEnabled,
      isArchived,
      officeStatus: officeStatusOf({
        isArchived,
        waitingLogin: presence?.waitingLogin,
        // Run fantasma pós-cancelamento não é "trabalhando".
        runActive: runCounts,
        running,
        pendingApproval,
        failed,
        delegated,
        completedRecent,
      }),
      presenceLabel: presence?.label ?? "pronto para trabalhar",
      presenceTone: presence?.tone ?? "idle",
      presenceObjective: presenceObjectiveLabel(
        presence?.objective,
        presence?.objectiveOrigin
      ),
      presenceExecuting: presence?.executing ?? false,
      waitingLogin: presence?.waitingLogin ?? false,
      cancelledWait: presence?.cancelledWait ?? false,
      availability: activeExecutions > 0 ? "busy" : (status?.availability ?? "available"),
      runningMissions: running,
      activeExecutions,
      pendingApprovalMissions: pendingApproval,
      failedMissions: failed,
      completedMissions: status?.completedMissions ?? 0,
      totalMissions: status?.totalMissions ?? 0,
      currentMission: current
        ? {
            id: current.id,
            objective: current.objective,
            currentState: String(current.currentState ?? current.status ?? ""),
            delegationRole: current.delegationRole,
            parentMissionId: current.parentMissionId,
            updatedAt: current.updatedAt,
          }
        : null,
      delegatedMissions: delegated,
      delegationsMade: delegationsMadeBy.get(row.id) ?? 0,
      lastReport: status?.lastReport ?? null,
    };
  });

  // Supervisão do Nix: missões próprias (sem bot) + pendências globais.
  const nixMissions = missionRows.filter((mission) => mission.botId == null);
  const needsAttention: OfficeOverview["needsAttention"] = [];
  for (const bot of bots) {
    if (bot.isArchived) continue;
    if (bot.waitingLogin) {
      needsAttention.push({ botId: bot.id, name: bot.name, reason: "aguardando_login" });
    } else if (bot.pendingApprovalMissions > 0) {
      needsAttention.push({ botId: bot.id, name: bot.name, reason: "aguardando_aprovacao" });
    } else if (bot.failedMissions > 0 && bot.activeExecutions === 0) {
      needsAttention.push({ botId: bot.id, name: bot.name, reason: "falha_recente" });
    }
  }

  const activeBots = bots.filter((bot) => !bot.isArchived);
  const activeDelegations = missionRows.filter(
    (mission) =>
      mission.botId != null &&
      mission.parentMissionId != null &&
      RUNNING_STATES.has(String(mission.currentState ?? mission.status).toUpperCase())
  ).length;

  return {
    generatedAt: new Date().toISOString(),
    bots,
    nix: {
      runningMissions: nixMissions.filter((mission) =>
        RUNNING_STATES.has(String(mission.currentState ?? mission.status).toUpperCase())
      ).length,
      pendingApprovalMissions: 0,
      failedMissions: nixMissions.filter((mission) =>
        String(mission.currentState ?? mission.status).toUpperCase().startsWith("FAIL")
      ).length,
    },
    team: {
      total: bots.length,
      active: activeBots.length,
      archived: bots.length - activeBots.length,
      // Trabalhando agora = execução ativa de verdade (missão OU run
      // no navegador/esperando login), mesma projeção do card.
      busy: activeBots.filter((bot) => bot.activeExecutions > 0).length,
      withProblems: activeBots.filter((bot) => bot.failedMissions > 0 && bot.activeExecutions === 0).length,
      activeDelegations,
    },
    needsAttention,
  };
}

/**
 * Missões filhas de uma missão (árvore de delegação, 0040) — ownership por
 * userId. Usado pela sala do bot e pelo Nix para acompanhar dependências.
 */
export async function listChildMissions(userId: string, parentMissionId: string) {
  return getDb()
    .select({
      id: missions.id,
      botId: missions.botId,
      objective: missions.objective,
      status: missions.status,
      currentState: missions.currentState,
      delegationRole: missions.delegationRole,
      updatedAt: missions.updatedAt,
    })
    .from(missions)
    .where(and(eq(missions.userId, userId), eq(missions.parentMissionId, parentMissionId)))
    .orderBy(desc(missions.updatedAt))
    .limit(50);
}

/** Contador de submissões ATIVAS de uma missão-pai (supervisão de dependências). */
export async function countActiveChildMissions(userId: string, parentMissionId: string): Promise<number> {
  const rows = await getDb()
    .select({ id: missions.id, currentState: missions.currentState, status: missions.status })
    .from(missions)
    .where(and(eq(missions.userId, userId), eq(missions.parentMissionId, parentMissionId)))
    .limit(100);
  return rows.filter((row) =>
    RUNNING_STATES.has(String(row.currentState ?? row.status).toUpperCase())
  ).length;
}

export type ChildMissionSummaryState =
  | "RUNNING"
  | "COMPLETED"
  | "FAILED"
  | "CANCELLED"
  | "PENDING"
  | "OTHER";

export type ChildMissionSummaryEntry = {
  id: string;
  botId: string | null;
  objective: string;
  state: ChildMissionSummaryState;
  delegationRole: string | null;
  updatedAt: Date | null;
};

export type ChildMissionSummary = {
  children: ChildMissionSummaryEntry[];
  counts: { total: number; running: number; completed: number; failed: number; cancelled: number };
  /** true quando TODAS as filhas terminaram (base para consolidar a principal). */
  allTerminal: boolean;
  /** Filhas FAILED/CANCELLED — candidatas a recuperação/redistribuição. */
  needsAttention: ChildMissionSummaryEntry[];
};

function classifyChildState(row: { currentState: unknown; status: unknown }): ChildMissionSummaryState {
  const raw = String(row.currentState ?? row.status).toUpperCase();
  if (RUNNING_STATES.has(raw)) return "RUNNING";
  if (raw.startsWith("FAIL")) return "FAILED";
  if (raw.startsWith("CANCEL")) return "CANCELLED";
  if (raw.startsWith("COMPLET") || raw === "DONE") return "COMPLETED";
  if (raw.startsWith("PENDING") || raw.startsWith("CREATED") || raw.startsWith("QUEUED")) return "PENDING";
  return "OTHER";
}

/**
 * Resumo consolidado das missões-filhas de uma missão (0040) — estado REAL
 * do runtime, para o Nix acompanhar, redistribuir falhas e saber quando a
 * missão principal pode ser consolidada. Ownership por userId (a consulta é
 * sempre filtrada pelo dono).
 */
export async function getChildMissionSummary(
  userId: string,
  parentMissionId: string
): Promise<ChildMissionSummary> {
  const rows = await listChildMissions(userId, parentMissionId);
  const children: ChildMissionSummaryEntry[] = rows.map((row) => ({
    id: row.id,
    botId: row.botId ?? null,
    objective: String(row.objective ?? ""),
    state: classifyChildState(row),
    delegationRole: row.delegationRole ?? null,
    updatedAt: row.updatedAt ?? null,
  }));
  const counts = {
    total: children.length,
    running: children.filter((c) => c.state === "RUNNING").length,
    completed: children.filter((c) => c.state === "COMPLETED").length,
    failed: children.filter((c) => c.state === "FAILED").length,
    cancelled: children.filter((c) => c.state === "CANCELLED").length,
  };
  // Terminal de verdade: COMPLETED/FAILED/CANCELLED (PENDING/OTHER não são).
  const allTerminal =
    counts.total > 0 &&
    children.every(
      (c) => c.state === "COMPLETED" || c.state === "FAILED" || c.state === "CANCELLED"
    );
  return {
    children,
    counts,
    allTerminal,
    needsAttention: children.filter((c) => c.state === "FAILED" || c.state === "CANCELLED"),
  };
}
