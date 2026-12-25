/**
 * Leitura dos subagentes de uma conversa (chat principal).
 *
 * Uma delegação é real quando a missão tem bot executor E (missão-pai
 * OU mensagem `delegation` na rede interna). A ligação com a conversa
 * vem de `missions.conversation_id` (delegação do chat grava; filha de
 * missão da conversa herda) e, para delegações legadas sem esse
 * vínculo, da árvore: filhas (e netas) de missões desta conversa.
 *
 * O bot que conduz a conversa nunca aparece como subagente dela —
 * ele já é a presença do cabeçalho. Sem delegação real, lista vazia:
 * a UI não mostra cartão nenhum (honestidade #360).
 */
import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { agents, botMessages, conversations, missions } from "@plutao/db";
import { getDb } from "@/lib/db";
import {
  projectSubagentActivity,
  sortSubagentActivity,
  type SubagentActivityView,
  type SubagentMissionRow,
} from "./subagentActivity";

const MISSION_FIELDS = {
  id: missions.id,
  botId: missions.botId,
  objective: missions.objective,
  status: missions.status,
  currentState: missions.currentState,
  delegationRole: missions.delegationRole,
  parentMissionId: missions.parentMissionId,
  evidence: missions.evidence,
  errors: missions.errors,
  updatedAt: missions.updatedAt,
} as const;

type MissionRow = SubagentMissionRow;

/**
 * @returns null quando a conversa não existe ou é de outro usuário;
 * lista (possivelmente vazia) de subagentes reais da conversa.
 */
export async function listConversationSubagents(
  userId: string,
  conversationId: string,
  limit = 6
): Promise<SubagentActivityView[] | null> {
  const db = getDb();
  const conversationRows = await db
    .select({ id: conversations.id, botId: conversations.botId })
    .from(conversations)
    .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)))
    .limit(1);
  const conversation = conversationRows[0];
  if (!conversation) return null;

  // Missões ligadas diretamente à conversa (delegação do chat) e
  // missões-pai da conversa (para achar filhas legadas sem vínculo).
  const directRows = (await db
    .select(MISSION_FIELDS)
    .from(missions)
    .where(and(eq(missions.userId, userId), eq(missions.conversationId, conversationId)))
    .orderBy(desc(missions.updatedAt))
    .limit(100)) as MissionRow[];

  const byId = new Map<string, MissionRow>();
  for (const row of directRows) byId.set(row.id, row);

  // Filhas e netas: delegação dentro de missão (bots.delegate) pode
  // não ter conversation_id gravado em linhas legadas.
  let parentIds = directRows.map((row) => row.id);
  for (let depth = 0; depth < 2 && parentIds.length > 0; depth += 1) {
    const childRows = (await db
      .select(MISSION_FIELDS)
      .from(missions)
      .where(
        and(
          eq(missions.userId, userId),
          isNotNull(missions.botId),
          inArray(missions.parentMissionId, parentIds)
        )
      )
      .orderBy(desc(missions.updatedAt))
      .limit(100)) as MissionRow[];
    const fresh = childRows.filter((row) => !byId.has(row.id));
    for (const row of fresh) byId.set(row.id, row);
    parentIds = fresh.map((row) => row.id);
  }

  const candidates = [...byId.values()].filter(
    (row) => row.botId && row.botId !== conversation.botId
  );
  if (candidates.length === 0) return [];

  // Prova de delegação + relatório final, da rede interna real.
  const networkRows = await db
    .select({
      missionId: botMessages.missionId,
      kind: botMessages.kind,
      body: botMessages.body,
      createdAt: botMessages.createdAt,
    })
    .from(botMessages)
    .where(
      and(
        eq(botMessages.userId, userId),
        inArray(botMessages.missionId, candidates.map((row) => row.id)),
        inArray(botMessages.kind, ["delegation", "report"])
      )
    )
    .orderBy(desc(botMessages.createdAt))
    .limit(200);
  const delegatedMissionIds = new Set<string>();
  const reportByMissionId = new Map<string, string>();
  for (const row of networkRows) {
    if (!row.missionId) continue;
    if (row.kind === "delegation") delegatedMissionIds.add(row.missionId);
    if (row.kind === "report" && !reportByMissionId.has(row.missionId)) {
      reportByMissionId.set(row.missionId, row.body);
    }
  }

  const delegated = candidates.filter(
    (row) => row.parentMissionId !== null || delegatedMissionIds.has(row.id)
  );
  if (delegated.length === 0) return [];

  const botIds = [...new Set(delegated.map((row) => row.botId as string))];
  const botRows = await db
    .select({
      id: agents.id,
      name: agents.name,
      avatar: agents.avatar,
      avatarUrl: agents.avatarUrl,
    })
    .from(agents)
    .where(and(eq(agents.userId, userId), inArray(agents.id, botIds)));
  const botById = new Map(botRows.map((bot) => [bot.id, bot]));

  const views = delegated
    .map((mission) =>
      projectSubagentActivity({
        mission,
        bot: mission.botId ? (botById.get(mission.botId) ?? null) : null,
        reportBody: reportByMissionId.get(mission.id) ?? null,
      })
    )
    .filter((view): view is SubagentActivityView => view !== null);

  return sortSubagentActivity(views).slice(0, Math.max(1, limit));
}
