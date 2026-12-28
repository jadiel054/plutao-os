/**
 * Bot leve serverless (Telegram Dictator — fatia bot leve).
 *
 * Referência estudada: bots serverless em isolate JS (V8) com SQLite,
 * cron/tasks e KV, sem npm/fs/timers e com quotas não publicadas.
 * Adaptação ao que o Plutão já tem de graça — nenhum serviço novo,
 * nenhuma cobrança: a execução continua na fila durável existente
 * (runtime-worker no Vercel Hobby/GitHub Actions + Neon), com
 * lease/gates/retomada atuais. O que muda é o PERFIL do bot:
 *
 * - sem computador (navegador), sem processo/terminal, sem arquivos
 *   do workspace, sem exportações e sem conectores — mesmo que o
 *   perfil do bot tenha essas ferramentas ligadas;
 * - no runtime de missão, só a ferramenta interna leve (`note`)
 *   pode ser despachada, e só se já estiver habilitada no bot;
 * - no catálogo de 320 ferramentas, um bot leve só pode prometer o
 *   que já executa de verdade no chat (`executor-chat`, 11 hoje) —
 *   nada de outra superfície/registro-sem-executor/indisponível;
 * - teto próprio de passos de modelo por execução (a quota do
 *   provedor não é publicada/garantida, então o teto é nosso e
 *   fail-closed: estourou, para antes de chamar o modelo de novo).
 *
 * Sem migration: a configuração vive em
 * `users.preferences.botLightProfiles[botId]` (jsonb existente),
 * igual à agenda por bot (#367). Nasce DESLIGADO; ligar é decisão
 * explícita do dono via `PUT /api/bots/[id]/light`.
 *
 * Enforcement em tempo de execução (`lib/runtime/model/step.ts`):
 * vale para disparo manual, rodada agendada 07/13/19, delegação e
 * inbox — e desligar/ligar vale já no próximo passo, sem esperar
 * missão nova.
 */
import {
  LIGHT_BOT_DEFAULT_MAX_STEPS,
  LIGHT_BOT_MAX_STEPS,
  normalizeBotToolIds,
} from "./constants";

export type LightBotProfile = {
  enabled: boolean;
  /** Teto de passos de modelo por execução (1..LIGHT_BOT_MAX_STEPS). */
  maxSteps: number;
};

export type LightBotProfilesMap = Record<string, LightBotProfile>;

export type SanitizeLightBotProfileResult =
  | { ok: true; value: LightBotProfile }
  | { ok: false; error: string };

/** Ferramentas de bot (ids do catálogo) permitidas no perfil leve. */
export const LIGHT_BOT_TOOL_IDS: readonly string[] = ["note"];

/** Ferramentas do runtime de missão despacháveis no perfil leve. */
export const LIGHT_BOT_RUNTIME_TOOLS: readonly string[] = ["note"];

/** O que o perfil leve explicitamente NÃO tem (texto honesto p/ UI/API). */
export const LIGHT_BOT_EXCLUDED: readonly string[] = [
  "computador/navegador do bot",
  "processo/terminal",
  "arquivos do workspace",
  "exportações",
  "conectores externos",
];

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function defaultLightBotProfile(): LightBotProfile {
  return { enabled: false, maxSteps: LIGHT_BOT_DEFAULT_MAX_STEPS };
}

/**
 * Sanitização estrita (fail-closed): tipo errado ou teto fora de
 * 1..LIGHT_BOT_MAX_STEPS recusa a configuração inteira — nunca
 * trunca/clampa em silêncio o que o dono pediu.
 */
export function sanitizeLightBotProfile(input: unknown): SanitizeLightBotProfileResult {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "Perfil leve inválido." };
  }
  const raw = input as Record<string, unknown>;

  if (raw.enabled !== undefined && typeof raw.enabled !== "boolean") {
    return { ok: false, error: "enabled deve ser booleano." };
  }
  const enabled = raw.enabled === true;

  let maxSteps = LIGHT_BOT_DEFAULT_MAX_STEPS;
  if (raw.maxSteps !== undefined) {
    if (
      typeof raw.maxSteps !== "number" ||
      !Number.isInteger(raw.maxSteps) ||
      raw.maxSteps < 1 ||
      raw.maxSteps > LIGHT_BOT_MAX_STEPS
    ) {
      return {
        ok: false,
        error: `maxSteps deve ser um inteiro de 1 a ${LIGHT_BOT_MAX_STEPS} (teto do perfil leve / cota gratuita).`,
      };
    }
    maxSteps = raw.maxSteps;
  }

  return { ok: true, value: { enabled, maxSteps } };
}

/**
 * Leitura tolerante do mapa gravado: entradas corrompidas somem
 * (nunca quebram o worker nem as preferências), válidas normalizam
 * pela mesma sanitização estrita.
 */
export function sanitizeLightBotProfilesMap(input: unknown): LightBotProfilesMap {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const out: LightBotProfilesMap = {};
  for (const [botId, value] of Object.entries(input as Record<string, unknown>)) {
    if (!UUID_PATTERN.test(botId)) continue;
    const sanitized = sanitizeLightBotProfile(value);
    if (sanitized.ok) out[botId] = sanitized.value;
  }
  return out;
}

/** Perfil leve de um bot a partir das preferências cruas do dono. */
export function lightBotProfileFromPreferences(
  preferences: unknown,
  botId: string
): LightBotProfile {
  if (!preferences || typeof preferences !== "object" || Array.isArray(preferences)) {
    return defaultLightBotProfile();
  }
  const map = sanitizeLightBotProfilesMap(
    (preferences as Record<string, unknown>).botLightProfiles
  );
  return map[botId] ?? defaultLightBotProfile();
}

/**
 * Ids de ferramenta do bot que sobrevivem ao perfil leve: interseção
 * com a allowlist leve — nunca adiciona ferramenta que o bot não
 * tinha (bot sem `note` fica sem ferramenta nenhuma, honestamente).
 */
export function lightBotToolIds(botTools: unknown): string[] {
  return normalizeBotToolIds(botTools).filter((id) => LIGHT_BOT_TOOL_IDS.includes(id));
}

/**
 * Nomes do catálogo de 320 que um bot leve pode prometer: só os que
 * já executam de verdade no chat (`executor-chat`). Outra superfície,
 * registro sem executor e indisponível ficam fora — sem inflar a
 * capacidade honesta 11/56/238/15.
 */
export function filterLightBotCatalogToolNames(
  names: readonly string[],
  chatExecutableNames: readonly string[]
): string[] {
  // A lista executável vem do domínio (CHAT_EXECUTABLE_TOOL_NAMES) por
  // parâmetro: esta lib é importada pelas preferências no cliente e
  // não pode arrastar o catálogo de 320 ferramentas para o bundle.
  return names.filter((name) => chatExecutableNames.includes(name));
}

/** Teto de passos estourou? (passos de modelo já gastos nesta execução) */
export function lightBotStepBudgetExceeded(
  profile: LightBotProfile,
  stepsUsed: unknown
): boolean {
  if (!profile.enabled) return false;
  const used =
    typeof stepsUsed === "number" && Number.isFinite(stepsUsed) && stepsUsed > 0
      ? Math.floor(stepsUsed)
      : 0;
  return used >= profile.maxSteps;
}

/** Resumo honesto do perfil para API/UI (sem prometer o que não roda). */
export function lightBotLimitsSummary(profile: LightBotProfile): {
  enabled: boolean;
  maxSteps: number;
  runtimeTools: readonly string[];
  excluded: readonly string[];
  execution: string;
} {
  return {
    enabled: profile.enabled,
    maxSteps: profile.maxSteps,
    runtimeTools: LIGHT_BOT_RUNTIME_TOOLS,
    excluded: LIGHT_BOT_EXCLUDED,
    execution:
      "Fila durável serverless existente (runtime-worker Vercel/Actions + Neon), sem serviço novo e sem cobrança. Agenda 07/13/19 continua valendo quando ligada.",
  };
}
