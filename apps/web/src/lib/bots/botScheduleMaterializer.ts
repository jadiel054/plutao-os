/**
 * Materializador da agenda por bot (Frente B).
 *
 * Chamado no início de cada invocação do runtime-worker (cron gratuito
 * já existente — nenhum serviço novo, nenhuma cobrança). Para cada
 * agenda ligada com slot devido, cria a missão do bot pelo MESMO caminho
 * do disparo manual (`POST /api/bots/[id]/run`): mesmo contexto do bot,
 * mesma fila durável, mesmos gates. A única diferença é a origem
 * (`creationSource: "schedule"`) e a chave de idempotência do slot —
 * disparo duplicado/atrasado/concorrente deduplica no unique do banco,
 * nunca cria duas missões para o mesmo horário.
 *
 * Honestidade / fail-closed:
 * - bot arquivado/inativo/apagado no horário → pula com motivo nomeado;
 * - modelo não configurado/fora do plano → pula com motivo nomeado
 *   (não cria missão condenada a falhar; tenta de novo na próxima
 *   invocação dentro da tolerância);
 * - teto de criações por invocação protege a cota gratuita — o resto
 *   fica para a próxima invocação (ainda dentro da tolerância) ou é
 *   pulado sem backlog;
 * - conflito de idempotência (config mudou entre tentativas do mesmo
 *   slot) = slot já materializado: deduplicado, não erro.
 */
import { sql } from "drizzle-orm";
import { users } from "@plutao/db";
import { getDb } from "@/lib/db";
import { loadOwnedBot, type BotRecord } from "@/lib/bots/context";
import { serializeBotMissionContext, type SerializedBotMemory } from "@/lib/bots/runtime";
import { recallBotMemories } from "@/lib/bots/memories";
import { loadBotPromptExtras } from "@/lib/bots/botExtrasStore";
import {
  createMissionRecord,
  MissionIdempotencyConflictError,
} from "@/lib/missions/createMissionRecord";
import { enqueueMissionExecutionJob } from "@/lib/runtime/durableJobs";
import { resolveUserBotCloudModelConfig } from "@/lib/runtime/model/resolveUserConfig";
import { getPrivacyPreferences } from "@/lib/preferences/privacyServer";
import {
  dueBotScheduleSlots,
  sanitizeBotSchedulesMap,
  MAX_SCHEDULED_CREATIONS_PER_INVOCATION,
  type BotScheduleConfig,
  type DueBotSlot,
} from "./botSchedule";

export type ScheduledSkip = { botId: string; slot: string; reason: string };

export type BotScheduleMaterialization = {
  /** Agendas ligadas examinadas. */
  checked: number;
  /** Missões novas criadas e enfileiradas nesta invocação. */
  created: Array<{ botId: string; slot: string; missionId: string }>;
  /** Slots que já tinham missão (dedupe) — nenhuma duplicada. */
  deduplicated: Array<{ botId: string; slot: string }>;
  skipped: ScheduledSkip[];
};

export type BotScheduleMaterializerDeps = {
  listUsersWithSchedules: () => Promise<Array<{ userId: string; preferences: unknown }>>;
  loadBot: (botId: string, userId: string) => Promise<BotRecord | null>;
  checkModel: (
    userId: string,
    bot: BotRecord
  ) => Promise<{ ok: true } | { ok: false; reason: string }>;
  buildContext: (
    userId: string,
    bot: BotRecord,
    slot: DueBotSlot
  ) => Promise<string>;
  createMission: (input: {
    userId: string;
    botId: string;
    objective: string;
    context: string;
    idempotencyKey: string;
  }) => Promise<{ missionId: string; deduplicated: boolean }>;
  enqueue: (input: { userId: string; missionId: string; requestId: string }) => Promise<void>;
};

const SCHEDULED_CONSTRAINTS =
  "Rodada agendada do bot. O bot só pode usar as ferramentas habilitadas em seu perfil. Escritas externas continuam sujeitas às permissões do usuário e ao Write Gate.";
const SCHEDULED_DOD =
  "Concluir o objetivo com resultados e evidências verificáveis; se bloqueado, registrar exatamente o impedimento e o próximo passo seguro.";

function defaultDeps(): BotScheduleMaterializerDeps {
  return {
    listUsersWithSchedules: async () => {
      // Só quem tem agenda gravada (filtro no banco): o worker roda a
      // cada ~2 min e não pode varrer preferences de todo mundo
      // (transferência Neon do free é o gargalo).
      const rows = await getDb()
        .select({ userId: users.id, preferences: users.preferences })
        .from(users)
        .where(sql`${users.preferences} ? 'botSchedules'`);
      return rows.filter(
        (row) =>
          Object.keys(
            sanitizeBotSchedulesMap(
              (row.preferences as Record<string, unknown> | null)?.botSchedules
            )
          ).length > 0
      );
    },
    loadBot: (botId, userId) => loadOwnedBot(botId, userId),
    checkModel: async (userId, bot) => {
      const model = await resolveUserBotCloudModelConfig(userId, bot.model);
      return model.ok
        ? { ok: true }
        : { ok: false, reason: model.code ?? "MODEL_NOT_CONFIGURED" };
    },
    buildContext: async (userId, bot, slot) => {
      const privacy = await getPrivacyPreferences(userId);
      const memories: SerializedBotMemory[] =
        bot.memoryEnabled && privacy.memories
          ? (await recallBotMemories(bot.id, userId)).map((memory) => ({
              content: memory.content,
              kind: memory.kind,
            }))
          : [];
      return serializeBotMissionContext(
        `Rodada agendada de ${slot.date} às ${slot.time} (America/Sao_Paulo).`,
        bot,
        { memories, ...(await loadBotPromptExtras(bot.id, userId)) }
      );
    },
    createMission: async (input) => {
      const created = await createMissionRecord(input.userId, {
        objective: input.objective,
        context: input.context,
        constraints: SCHEDULED_CONSTRAINTS,
        definitionOfDone: SCHEDULED_DOD,
        creationSource: "schedule",
        conversationId: null,
        idempotencyKey: input.idempotencyKey,
        botId: input.botId,
      });
      return { missionId: created.mission.id, deduplicated: created.deduplicated };
    },
    enqueue: async (input) => {
      await enqueueMissionExecutionJob({
        missionId: input.missionId,
        userId: input.userId,
        requestId: input.requestId,
        maxAttempts: 20,
      });
    },
  };
}

export async function materializeDueBotSchedules(
  now: Date = new Date(),
  deps: BotScheduleMaterializerDeps = defaultDeps(),
  maxCreations: number = MAX_SCHEDULED_CREATIONS_PER_INVOCATION
): Promise<BotScheduleMaterialization> {
  const result: BotScheduleMaterialization = {
    checked: 0,
    created: [],
    deduplicated: [],
    skipped: [],
  };

  const owners = await deps.listUsersWithSchedules();
  for (const owner of owners) {
    const schedules = sanitizeBotSchedulesMap(
      (owner.preferences as Record<string, unknown> | null)?.botSchedules
    );
    for (const [botId, config] of Object.entries(schedules) as Array<
      [string, BotScheduleConfig]
    >) {
      if (!config.enabled) continue;
      result.checked += 1;
      const due = dueBotScheduleSlots(botId, config, now);
      if (due.length === 0) continue;

      const bot = await deps.loadBot(botId, owner.userId);
      for (const slot of due) {
        const slotLabel = `${slot.date} ${slot.time}`;
        if (!bot) {
          result.skipped.push({ botId, slot: slotLabel, reason: "BOT_NOT_FOUND_OR_ARCHIVED" });
          continue;
        }
        if (bot.status !== "active") {
          result.skipped.push({ botId, slot: slotLabel, reason: "BOT_NOT_ACTIVE" });
          continue;
        }
        if (result.created.length >= maxCreations) {
          result.skipped.push({ botId, slot: slotLabel, reason: "FREE_QUOTA_CAP_PER_INVOCATION" });
          continue;
        }
        const model = await deps.checkModel(owner.userId, bot);
        if (!model.ok) {
          result.skipped.push({ botId, slot: slotLabel, reason: model.reason });
          continue;
        }
        try {
          const context = await deps.buildContext(owner.userId, bot, slot);
          const created = await deps.createMission({
            userId: owner.userId,
            botId,
            objective: config.objective,
            context,
            idempotencyKey: slot.idempotencyKey,
          });
          if (created.deduplicated) {
            result.deduplicated.push({ botId, slot: slotLabel });
            continue;
          }
          await deps.enqueue({
            userId: owner.userId,
            missionId: created.missionId,
            requestId: `schedule-${botId.slice(0, 8)}-${slot.date}-${slot.time.replace(":", "")}`,
          });
          result.created.push({ botId, slot: slotLabel, missionId: created.missionId });
        } catch (error) {
          if (error instanceof MissionIdempotencyConflictError) {
            // Mesmo slot, config/contexto mudou entre tentativas: a
            // missão do slot já existe — deduplicado, nunca duplicado.
            result.deduplicated.push({ botId, slot: slotLabel });
            continue;
          }
          result.skipped.push({
            botId,
            slot: slotLabel,
            reason: "MATERIALIZE_FAILED",
          });
          console.error(
            "[bot-schedule] materialização falhou",
            botId,
            slotLabel,
            error instanceof Error ? error.message : "unknown"
          );
        }
      }
    }
  }
  return result;
}
