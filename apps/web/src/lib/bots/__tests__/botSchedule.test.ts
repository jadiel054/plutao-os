import { describe, expect, it, vi } from "vitest";
import {
  defaultBotSchedule,
  dueBotScheduleSlots,
  nextBotScheduleSlot,
  sanitizeBotSchedule,
  sanitizeBotSchedulesMap,
  type BotScheduleConfig,
} from "../botSchedule";
import {
  materializeDueBotSchedules,
  type BotScheduleMaterializerDeps,
} from "../botScheduleMaterializer";
import { MissionIdempotencyConflictError } from "@/lib/missions/createMissionRecord";
import type { BotRecord } from "../context";

const BOT_ID = "11111111-1111-4111-8111-111111111111";
const BOT2_ID = "22222222-2222-4222-8222-222222222222";

function enabled(over: Partial<BotScheduleConfig> = {}): BotScheduleConfig {
  return {
    enabled: true,
    times: ["07:00", "13:00", "19:00"],
    timeZone: "America/Sao_Paulo",
    objective: "Rodada do bot: revisar fila e registrar evidências.",
    ...over,
  };
}

describe("agenda por bot — sanitização (cadência reduzida, fail-closed)", () => {
  it("nasce desligada no padrão 07/13/19 America/Sao_Paulo", () => {
    expect(defaultBotSchedule()).toEqual({
      enabled: false,
      times: ["07:00", "13:00", "19:00"],
      timeZone: "America/Sao_Paulo",
      objective: "",
    });
  });

  it("aceita horários configuráveis dentro do teto e ordena", () => {
    const out = sanitizeBotSchedule({
      enabled: true,
      times: ["19:30", "07:15"],
      objective: "  Coletar e ranquear  ",
    });
    expect(out).toEqual({
      ok: true,
      value: {
        enabled: true,
        times: ["07:15", "19:30"],
        timeZone: "America/Sao_Paulo",
        objective: "Coletar e ranquear",
      },
    });
  });

  it("recusa mais de 3 horários/dia (cota grátis) em vez de truncar", () => {
    const out = sanitizeBotSchedule({
      enabled: true,
      times: ["07:00", "10:00", "13:00", "19:00"],
      objective: "Rodada",
    });
    expect(out.ok).toBe(false);
  });

  it("recusa horário inválido, duplicado, fuso fora da fatia e ligar sem objetivo", () => {
    expect(sanitizeBotSchedule({ times: ["25:00"] }).ok).toBe(false);
    expect(sanitizeBotSchedule({ times: ["07:00", "07:00"] }).ok).toBe(false);
    expect(sanitizeBotSchedule({ times: [] }).ok).toBe(false);
    expect(sanitizeBotSchedule({ timeZone: "UTC" }).ok).toBe(false);
    expect(sanitizeBotSchedule({ enabled: true, objective: "  " }).ok).toBe(false);
    expect(sanitizeBotSchedule(null).ok).toBe(false);
  });

  it("mapa gravado: entrada corrompida some, válida normaliza, id não-uuid some", () => {
    const map = sanitizeBotSchedulesMap({
      [BOT_ID]: enabled(),
      [BOT2_ID]: { enabled: true, times: ["99:99"], objective: "x" },
      "nao-uuid": enabled(),
    });
    expect(Object.keys(map)).toEqual([BOT_ID]);
    expect(sanitizeBotSchedulesMap("lixo")).toEqual({});
  });
});

describe("agenda por bot — slots devidos (America/Sao_Paulo, sem backlog)", () => {
  it("07:05 local (10:05 UTC) deve o slot das 07:00 com chave do dia", () => {
    const due = dueBotScheduleSlots(BOT_ID, enabled(), new Date("2026-12-27T10:05:00Z"));
    expect(due).toEqual([
      {
        time: "07:00",
        date: "2026-12-27",
        idempotencyKey: `schedule:${BOT_ID}:2026-12-27:07:00`,
      },
    ]);
  });

  it("antes do horário nada deve; desligada nada deve (cenários que já passavam)", () => {
    expect(dueBotScheduleSlots(BOT_ID, enabled(), new Date("2026-12-27T09:59:00Z"))).toEqual([]);
    expect(
      dueBotScheduleSlots(BOT_ID, enabled({ enabled: false }), new Date("2026-12-27T10:05:00Z"))
    ).toEqual([]);
  });

  it("atraso dentro da tolerância ainda roda; depois dela pula sem backlog", () => {
    // 08:59 local = 11:59 UTC: dentro de 07:00+2h.
    expect(
      dueBotScheduleSlots(BOT_ID, enabled(), new Date("2026-12-27T11:59:00Z")).map((s) => s.time)
    ).toEqual(["07:00"]);
    // 09:01 local: slot das 07:00 expirado, 13:00 ainda não chegou.
    expect(dueBotScheduleSlots(BOT_ID, enabled(), new Date("2026-12-27T12:01:00Z"))).toEqual([]);
  });

  it("próximo slot: hoje ainda por vir, depois o primeiro de amanhã", () => {
    expect(nextBotScheduleSlot(enabled(), new Date("2026-12-27T11:00:00Z"))).toEqual({
      time: "13:00",
      date: "2026-12-27",
      dayOffset: 0,
    });
    expect(nextBotScheduleSlot(enabled(), new Date("2026-12-27T23:30:00Z"))).toEqual({
      time: "07:00",
      date: "2026-12-28",
      dayOffset: 1,
    });
    expect(nextBotScheduleSlot(enabled({ enabled: false }), new Date())).toBeNull();
  });
});

function fakeBot(over: Partial<BotRecord> = {}): BotRecord {
  return {
    id: BOT_ID,
    status: "active",
    isArchived: false,
    model: null,
    memoryEnabled: true,
    ...over,
  } as BotRecord;
}

function fakeDeps(over: Partial<BotScheduleMaterializerDeps> = {}) {
  const created: Array<{ idempotencyKey: string }> = [];
  const enqueued: string[] = [];
  const deps: BotScheduleMaterializerDeps = {
    listUsersWithSchedules: async () => [
      { userId: "user-1", preferences: { botSchedules: { [BOT_ID]: enabled() } } },
    ],
    loadBot: async () => fakeBot(),
    checkModel: async () => ({ ok: true }),
    buildContext: async () => "contexto",
    createMission: async (input) => {
      created.push(input);
      return { missionId: "mission-1", deduplicated: false };
    },
    enqueue: async (input) => {
      enqueued.push(input.missionId);
    },
    ...over,
  };
  return { deps, created, enqueued };
}

const DUE_NOW = new Date("2026-12-27T10:05:00Z"); // 07:05 America/Sao_Paulo

describe("materializador da agenda — sem duplicar, cota e skips honestos", () => {
  it("slot devido cria 1 missão com a chave do slot e enfileira", async () => {
    const { deps, created, enqueued } = fakeDeps();
    const out = await materializeDueBotSchedules(DUE_NOW, deps);
    expect(out.checked).toBe(1);
    expect(out.created).toEqual([
      { botId: BOT_ID, slot: "2026-12-27 07:00", missionId: "mission-1" },
    ]);
    expect(created[0].idempotencyKey).toBe(`schedule:${BOT_ID}:2026-12-27:07:00`);
    expect(enqueued).toEqual(["mission-1"]);
  });

  it("disparo duplicado deduplica (missão já existe) e não enfileira de novo", async () => {
    const { deps, enqueued } = fakeDeps({
      createMission: async () => ({ missionId: "mission-1", deduplicated: true }),
    });
    const out = await materializeDueBotSchedules(DUE_NOW, deps);
    expect(out.created).toEqual([]);
    expect(out.deduplicated).toEqual([{ botId: BOT_ID, slot: "2026-12-27 07:00" }]);
    expect(enqueued).toEqual([]);
  });

  it("conflito de idempotência (config mudou no mesmo slot) = deduplicado, não erro", async () => {
    const { deps } = fakeDeps({
      createMission: async () => {
        throw new MissionIdempotencyConflictError();
      },
    });
    const out = await materializeDueBotSchedules(DUE_NOW, deps);
    expect(out.deduplicated).toHaveLength(1);
    expect(out.skipped).toEqual([]);
  });

  it("bot arquivado/inativo e modelo não configurado pulam com motivo, sem criar", async () => {
    const archived = fakeDeps({ loadBot: async () => null });
    expect((await materializeDueBotSchedules(DUE_NOW, archived.deps)).skipped[0].reason).toBe(
      "BOT_NOT_FOUND_OR_ARCHIVED"
    );
    const inactive = fakeDeps({ loadBot: async () => fakeBot({ status: "draft" }) });
    expect((await materializeDueBotSchedules(DUE_NOW, inactive.deps)).skipped[0].reason).toBe(
      "BOT_NOT_ACTIVE"
    );
    const noModel = fakeDeps({
      checkModel: async () => ({ ok: false, reason: "MODEL_NOT_CONFIGURED" }),
    });
    const out = await materializeDueBotSchedules(DUE_NOW, noModel.deps);
    expect(out.created).toEqual([]);
    expect(out.skipped[0].reason).toBe("MODEL_NOT_CONFIGURED");
  });

  it("teto de criações por invocação protege a cota grátis", async () => {
    const bots = [BOT_ID, BOT2_ID, "33333333-3333-4333-8333-333333333333", "44444444-4444-4444-8444-444444444444"];
    const { deps } = fakeDeps({
      listUsersWithSchedules: async () => [
        {
          userId: "user-1",
          preferences: {
            botSchedules: Object.fromEntries(bots.map((id) => [id, enabled()])),
          },
        },
      ],
      loadBot: async (botId) => fakeBot({ id: botId }),
      createMission: vi.fn(async () => ({
        missionId: `m-${Math.random()}`,
        deduplicated: false,
      })),
    });
    const out = await materializeDueBotSchedules(DUE_NOW, deps, 3);
    expect(out.created).toHaveLength(3);
    expect(out.skipped).toEqual([
      { botId: bots[3], slot: "2026-12-27 07:00", reason: "FREE_QUOTA_CAP_PER_INVOCATION" },
    ]);
  });

  it("fora da janela nada é criado nem examinado como devido", async () => {
    const { deps, created } = fakeDeps();
    const out = await materializeDueBotSchedules(new Date("2026-12-27T12:01:00Z"), deps);
    expect(out.created).toEqual([]);
    expect(created).toEqual([]);
  });
});
