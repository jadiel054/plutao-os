/**
 * Agenda individual por bot (Frente B — autonomia gratuita, cadência reduzida).
 *
 * Sem migration: a configuração vive em `users.preferences.botSchedules[botId]`
 * (jsonb existente). Nasce DESLIGADA; ligar é decisão explícita do dono via
 * `PUT /api/bots/[id]/schedule`.
 *
 * Cadência reduzida / cota grátis (decisão 2026-12-24): no máximo
 * `MAX_BOT_SCHEDULE_RUNS_PER_DAY` (3) horários por bot/dia — padrão
 * 07:00/13:00/19:00 America/Sao_Paulo, configurável dentro do teto.
 * O gargalo do free é a cota do provedor de modelo (ex.: Groq Free
 * ~100 pedidos/dia/modelo), então agenda mais frequente não é oferecida:
 * pedir mais de 3 horários é recusado na sanitização, nunca truncado
 * em silêncio.
 *
 * Sem duplicar: cada slot materializa uma missão com
 * `idempotencyKey = schedule:<botId>:<data-local>:<HH:MM>` — o unique
 * `(user_id, idempotency_key)` de `missions` torna a deduplicação
 * atômica mesmo com cron duplicado/atrasado/concorrente.
 */

export const BOT_SCHEDULE_TIMEZONE = "America/Sao_Paulo";
export const DEFAULT_BOT_SCHEDULE_TIMES = ["07:00", "13:00", "19:00"] as const;
export const MAX_BOT_SCHEDULE_RUNS_PER_DAY = 3;
/** Teto de missões agendadas criadas por invocação do worker (cota grátis). */
export const MAX_SCHEDULED_CREATIONS_PER_INVOCATION = 3;
/**
 * Tolerância para disparo atrasado do agendador (GitHub Actions atrasa/
 * descarta; Vercel Cron tem precisão de hora): um slot ainda materializa
 * até 2h depois do horário. Depois disso é pulado — nunca roda "ontem"
 * nem acumula backlog para o dia seguinte.
 */
export const BOT_SCHEDULE_TOLERANCE_MINUTES = 120;

export type BotScheduleConfig = {
  enabled: boolean;
  /** Horários locais "HH:MM", ordenados, únicos, no máximo 3. */
  times: string[];
  timeZone: typeof BOT_SCHEDULE_TIMEZONE;
  /** Objetivo da missão criada em cada slot (obrigatório quando ligado). */
  objective: string;
};

export type BotSchedulesMap = Record<string, BotScheduleConfig>;

export type SanitizeBotScheduleResult =
  | { ok: true; value: BotScheduleConfig }
  | { ok: false; error: string };

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function defaultBotSchedule(): BotScheduleConfig {
  return {
    enabled: false,
    times: [...DEFAULT_BOT_SCHEDULE_TIMES],
    timeZone: BOT_SCHEDULE_TIMEZONE,
    objective: "",
  };
}

/**
 * Sanitização estrita (fail-closed): horário inválido, duplicado ou
 * acima do teto de cadência recusa a configuração inteira — nunca
 * "corrige" em silêncio o que o dono pediu. Ligar sem objetivo também
 * recusa (missão agendada sem objetivo seria trabalho inventado).
 */
export function sanitizeBotSchedule(input: unknown): SanitizeBotScheduleResult {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "Agenda inválida." };
  }
  const raw = input as Record<string, unknown>;

  if (raw.enabled !== undefined && typeof raw.enabled !== "boolean") {
    return { ok: false, error: "enabled deve ser booleano." };
  }
  const enabled = raw.enabled === true;

  if (raw.timeZone !== undefined && raw.timeZone !== BOT_SCHEDULE_TIMEZONE) {
    return {
      ok: false,
      error: `Fuso suportado nesta fatia: ${BOT_SCHEDULE_TIMEZONE}.`,
    };
  }

  let times: string[] = [...DEFAULT_BOT_SCHEDULE_TIMES];
  if (raw.times !== undefined) {
    if (!Array.isArray(raw.times) || raw.times.length === 0) {
      return { ok: false, error: "Informe de 1 a 3 horários (HH:MM)." };
    }
    if (raw.times.length > MAX_BOT_SCHEDULE_RUNS_PER_DAY) {
      return {
        ok: false,
        error: `Cadência reduzida: no máximo ${MAX_BOT_SCHEDULE_RUNS_PER_DAY} horários por dia (cota gratuita).`,
      };
    }
    const parsed: string[] = [];
    for (const item of raw.times) {
      if (typeof item !== "string" || !TIME_PATTERN.test(item.trim())) {
        return { ok: false, error: `Horário inválido: ${String(item)} (use HH:MM).` };
      }
      parsed.push(item.trim());
    }
    if (new Set(parsed).size !== parsed.length) {
      return { ok: false, error: "Horários duplicados não são aceitos." };
    }
    times = [...parsed].sort();
  }

  let objective = "";
  if (raw.objective !== undefined) {
    if (typeof raw.objective !== "string") {
      return { ok: false, error: "objective deve ser texto." };
    }
    objective = raw.objective.trim();
    if (objective.length > 500) {
      return { ok: false, error: "Objetivo deve ter no máximo 500 caracteres." };
    }
  }
  if (enabled && objective.length < 3) {
    return {
      ok: false,
      error: "Para ligar a agenda, defina o objetivo da rodada (3 a 500 caracteres).",
    };
  }

  return {
    ok: true,
    value: { enabled, times, timeZone: BOT_SCHEDULE_TIMEZONE, objective },
  };
}

/**
 * Leitura tolerante do mapa gravado: entradas corrompidas são descartadas
 * (nunca quebram o worker nem a leitura de preferências), entradas
 * válidas são normalizadas pela mesma sanitização estrita.
 */
export function sanitizeBotSchedulesMap(input: unknown): BotSchedulesMap {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const out: BotSchedulesMap = {};
  for (const [botId, value] of Object.entries(input as Record<string, unknown>)) {
    if (!UUID_PATTERN.test(botId)) continue;
    const sanitized = sanitizeBotSchedule(value);
    if (sanitized.ok) out[botId] = sanitized.value;
  }
  return out;
}

export type LocalParts = { date: string; minutes: number; time: string };

/** Data/hora locais no fuso da agenda (sem depender do fuso do servidor). */
export function localPartsInScheduleZone(
  now: Date,
  timeZone: string = BOT_SCHEDULE_TIMEZONE
): LocalParts {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  const hour = Number(get("hour")) % 24;
  const minute = Number(get("minute"));
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: hour * 60 + minute,
    time: `${pad(hour)}:${pad(minute)}`,
  };
}

export type DueBotSlot = {
  /** "HH:MM" local do slot. */
  time: string;
  /** Data local "YYYY-MM-DD" do slot. */
  date: string;
  /** Chave de idempotência da missão deste slot (dedupe atômico). */
  idempotencyKey: string;
};

export function botScheduleSlotKey(botId: string, date: string, time: string): string {
  return `schedule:${botId}:${date}:${time}`;
}

/**
 * Slots devidos AGORA: horário já chegou e ainda está dentro da
 * tolerância de atraso. Antes do horário: nada. Depois da tolerância:
 * pulado (sem backlog). Agenda desligada: nada.
 */
export function dueBotScheduleSlots(
  botId: string,
  config: BotScheduleConfig,
  now: Date,
  toleranceMinutes: number = BOT_SCHEDULE_TOLERANCE_MINUTES
): DueBotSlot[] {
  if (!config.enabled) return [];
  const local = localPartsInScheduleZone(now, config.timeZone);
  const due: DueBotSlot[] = [];
  for (const time of config.times.slice(0, MAX_BOT_SCHEDULE_RUNS_PER_DAY)) {
    const [h, m] = time.split(":").map(Number);
    const slotMinutes = h * 60 + m;
    if (local.minutes >= slotMinutes && local.minutes <= slotMinutes + toleranceMinutes) {
      due.push({
        time,
        date: local.date,
        idempotencyKey: botScheduleSlotKey(botId, local.date, time),
      });
    }
  }
  return due;
}

/** Próximo slot (hoje ainda por vir, ou o primeiro de amanhã) — para exibição honesta. */
export function nextBotScheduleSlot(
  config: BotScheduleConfig,
  now: Date
): { time: string; date: string; dayOffset: 0 | 1 } | null {
  if (!config.enabled || config.times.length === 0) return null;
  const local = localPartsInScheduleZone(now, config.timeZone);
  for (const time of config.times) {
    const [h, m] = time.split(":").map(Number);
    if (h * 60 + m > local.minutes) return { time, date: local.date, dayOffset: 0 };
  }
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const tomorrowLocal = localPartsInScheduleZone(tomorrow, config.timeZone);
  return { time: config.times[0], date: tomorrowLocal.date, dayOffset: 1 };
}
