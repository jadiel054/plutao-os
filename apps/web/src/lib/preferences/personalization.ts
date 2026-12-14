/**
 * Personalização — modelo ÚNICO de preferências (aparência, personas, chat).
 *
 * Tudo aqui é PURO (sem banco, sem React) para poder ser usado:
 *  - na rota `/api/user/preferences` (validação/sanitização no servidor);
 *  - nos componentes de `/personalizacao` (mesmas regras no cliente);
 *  - na resolução da identidade EFETIVA do agente (persona ativa → chat/UI).
 *
 * Regras de integridade aplicadas em TODOS os campos livres:
 *  - nada de controle de terminal (C0/C1), zero-width ou BOM;
 *  - texto trim + espaços colapsados; limites de tamanho por campo;
 *  - avatares e cores de destaque são ALLOWLIST (nunca URL/hex arbitrário,
 *    que abriria porta para injeção de CSS/rastreamento);
 *  - lista de personas limitada e sem ids duplicados;
 *  - `activePersonaId` só vale se apontar para uma persona existente.
 */

import { isPaletteId } from "./palettes";

export type ThemePreference = "dark" | "light" | "system";
export type FontScalePreference = "small" | "default" | "large" | "xlarge";
export type AccentPreference = "turquesa" | "azul" | "violeta" | "ambar" | "rosa" | "verde";

/** Presets de cor de destaque (allowlist). O hex é usado só como `--selo`. */
export const ACCENT_PRESETS: Record<AccentPreference, { label: string; hex: string }> = {
  turquesa: { label: "Turquesa", hex: "#4ff0d4" },
  azul: { label: "Azul", hex: "#6aa9ff" },
  violeta: { label: "Violeta", hex: "#b39cff" },
  ambar: { label: "Âmbar", hex: "#f2b857" },
  rosa: { label: "Rosa", hex: "#ff8fc0" },
  verde: { label: "Verde", hex: "#7ee08a" },
};

export const THEMES: ThemePreference[] = ["dark", "light", "system"];
export const FONT_SCALES: FontScalePreference[] = ["small", "default", "large", "xlarge"];
export const ACCENTS: AccentPreference[] = Object.keys(ACCENT_PRESETS) as AccentPreference[];

/** Avatares do agente/persona: ids de presets, nunca URLs externas. */
export type PersonaAvatarId = "nix" | "orbita" | "chama" | "lumen" | "floresta" | "mono";

export const PERSONA_AVATARS: Record<PersonaAvatarId, { label: string; hex: string; glyph: string }> = {
  nix: { label: "Núcleo", hex: "#4ff0d4", glyph: "◈" },
  orbita: { label: "Órbita", hex: "#6aa9ff", glyph: "◎" },
  chama: { label: "Chama", hex: "#f2b857", glyph: "▲" },
  lumen: { label: "Lumen", hex: "#b39cff", glyph: "✦" },
  floresta: { label: "Floresta", hex: "#7ee08a", glyph: "❖" },
  mono: { label: "Mono", hex: "#9aa4b2", glyph: "■" },
};

export const PERSONA_AVATAR_IDS = Object.keys(PERSONA_AVATARS) as PersonaAvatarId[];

export const PERSONALIZATION_LIMITS = {
  maxPersonas: 12,
  personaId: 64,
  personaName: 60,
  personaIdentity: 240,
  personaPersonality: 800,
  chatGreeting: 280,
  chatSuggestion: 80,
  maxChatSuggestions: 4,
  agentName: 60,
  agentIdentity: 240,
  agentPersonality: 800,
} as const;

export type AgentPersona = {
  id: string;
  name: string;
  identity: string;
  personality: string | null;
  avatar: PersonaAvatarId;
  /** epoch ms — só informativo na UI. */
  createdAt: number | null;
};

export type ChatDisplayPreferences = {
  showTimestamps: boolean;
  showSuggestions: boolean;
  compactMessages: boolean;
};

export type ChatPreferences = {
  /** Saudação substituindo a padrão ("Olá. Eu sou …"). */
  greeting: string | null;
  /** Sugestões iniciais na tela vazia do Chat. */
  suggestions: string[];
  display: ChatDisplayPreferences;
};

export type AppearancePreferences = {
  fontScale?: FontScalePreference;
  theme?: ThemePreference;
  accent?: AccentPreference;
  /** Paleta pré-instalada (allowlist em palettes.ts). */
  palette?: import("./palettes").PaletteId;
};

export const DEFAULT_CHAT_DISPLAY: ChatDisplayPreferences = {
  showTimestamps: true,
  showSuggestions: true,
  compactMessages: false,
};

export type SanitizeResult<T> = { ok: true; value: T } | { ok: false; error: string };

/* ------------------------------------------------------------------ */
/* Texto                                                               */
/* ------------------------------------------------------------------ */

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/g;

/**
 * Limpa um campo de texto livre. `multiline` preserva quebras de linha
 * (no máximo `maxLines`), mas nunca CRLF cru nem controles.
 */
export function cleanText(
  value: unknown,
  max: number,
  options: { multiline?: boolean; maxLines?: number } = {}
): string | null {
  if (typeof value !== "string") return null;
  let text = value.replace(/\r\n?/g, "\n").replace(ZERO_WIDTH, "").replace(CONTROL_CHARS, "");
  if (options.multiline) {
    text = text
      .split("\n")
      .map((line) => line.replace(/[ \t]+/g, " ").trim())
      .filter((line, index, lines) => line.length > 0 || (index > 0 && index < lines.length - 1))
      .slice(0, options.maxLines ?? 20)
      .join("\n")
      .replace(/\n{3,}/g, "\n\n");
  } else {
    text = text.replace(/\s+/g, " ");
  }
  text = text.trim();
  if (!text) return null;
  return text.length > max ? text.slice(0, max).trimEnd() : text;
}

const PERSONA_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function isPersonaId(value: unknown): value is string {
  return typeof value === "string" && PERSONA_ID_RE.test(value);
}

export function isPersonaAvatar(value: unknown): value is PersonaAvatarId {
  return typeof value === "string" && (PERSONA_AVATAR_IDS as string[]).includes(value);
}

export function isAccent(value: unknown): value is AccentPreference {
  return typeof value === "string" && (ACCENTS as string[]).includes(value);
}

export function isTheme(value: unknown): value is ThemePreference {
  return typeof value === "string" && (THEMES as string[]).includes(value);
}

export function isFontScale(value: unknown): value is FontScalePreference {
  return typeof value === "string" && (FONT_SCALES as string[]).includes(value);
}

/* ------------------------------------------------------------------ */
/* Personas                                                            */
/* ------------------------------------------------------------------ */

/** Sanitiza UMA persona; `null` quando não há id/nome utilizáveis. */
export function sanitizePersona(input: unknown): AgentPersona | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const p = input as Record<string, unknown>;
  const id = typeof p.id === "string" ? p.id.trim().toLowerCase() : "";
  if (!isPersonaId(id)) return null;
  const name = cleanText(p.name, PERSONALIZATION_LIMITS.personaName);
  if (!name) return null;
  const identity = cleanText(p.identity, PERSONALIZATION_LIMITS.personaIdentity) ?? "";
  const personality = cleanText(p.personality, PERSONALIZATION_LIMITS.personaPersonality, {
    multiline: true,
    maxLines: 12,
  });
  const avatar = isPersonaAvatar(p.avatar) ? p.avatar : "nix";
  const createdAt =
    typeof p.createdAt === "number" && Number.isFinite(p.createdAt) && p.createdAt > 0
      ? Math.trunc(p.createdAt)
      : null;
  return { id, name, identity, personality, avatar, createdAt };
}

/**
 * Sanitiza a LISTA de personas (substituição atômica no PATCH):
 * entradas inválidas são descartadas, ids duplicados mantêm a primeira e o
 * total é limitado a `maxPersonas`.
 */
export function sanitizePersonas(input: unknown): SanitizeResult<AgentPersona[]> {
  if (!Array.isArray(input)) return { ok: false, error: "personas deve ser uma lista" };
  if (input.length > PERSONALIZATION_LIMITS.maxPersonas) {
    return {
      ok: false,
      error: `personas: máximo de ${PERSONALIZATION_LIMITS.maxPersonas} itens`,
    };
  }
  const seen = new Set<string>();
  const out: AgentPersona[] = [];
  for (const entry of input) {
    const persona = sanitizePersona(entry);
    if (!persona || seen.has(persona.id)) continue;
    seen.add(persona.id);
    out.push(persona);
    if (out.length >= PERSONALIZATION_LIMITS.maxPersonas) break;
  }
  return { ok: true, value: out };
}

/** `undefined` = campo ausente; `null` = limpar seleção. */
export function sanitizeActivePersonaId(input: unknown): SanitizeResult<string | null | undefined> {
  if (input === undefined) return { ok: true, value: undefined };
  if (input === null) return { ok: true, value: null };
  if (!isPersonaId(input)) return { ok: false, error: "activePersonaId inválido" };
  return { ok: true, value: input };
}

/** Avatar do agente base (null = usar preset padrão). */
export function sanitizeAgentAvatar(
  input: unknown
): SanitizeResult<PersonaAvatarId | null | undefined> {
  if (input === undefined) return { ok: true, value: undefined };
  if (input === null) return { ok: true, value: null };
  if (!isPersonaAvatar(input)) return { ok: false, error: "agentAvatar inválido" };
  return { ok: true, value: input };
}

/** Só devolve o id quando ele existe na lista; caso contrário `null`. */
export function resolveActivePersonaId(
  personas: AgentPersona[] | undefined,
  requested: string | null | undefined
): string | null {
  if (!requested) return null;
  if (!Array.isArray(personas)) return null;
  return personas.some((p) => p.id === requested) ? requested : null;
}

/* ------------------------------------------------------------------ */
/* Chat                                                                */
/* ------------------------------------------------------------------ */

export function sanitizeChat(input: unknown): SanitizeResult<ChatPreferences> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "chat inválido" };
  }
  const c = input as Record<string, unknown>;
  const out: Partial<ChatPreferences> = {};

  if ("greeting" in c) {
    if (c.greeting === null) {
      out.greeting = null;
    } else {
      const greeting = cleanText(c.greeting, PERSONALIZATION_LIMITS.chatGreeting, {
        multiline: true,
        maxLines: 3,
      });
      if (!greeting && typeof c.greeting === "string" && c.greeting.trim()) {
        return { ok: false, error: "chat.greeting inválido" };
      }
      out.greeting = greeting;
    }
  }

  if ("suggestions" in c) {
    if (!Array.isArray(c.suggestions)) return { ok: false, error: "chat.suggestions deve ser uma lista" };
    if (c.suggestions.length > PERSONALIZATION_LIMITS.maxChatSuggestions) {
      return {
        ok: false,
        error: `chat.suggestions: máximo de ${PERSONALIZATION_LIMITS.maxChatSuggestions} itens`,
      };
    }
    const seen = new Set<string>();
    const suggestions: string[] = [];
    for (const item of c.suggestions) {
      const text = cleanText(item, PERSONALIZATION_LIMITS.chatSuggestion);
      if (!text || seen.has(text)) continue;
      seen.add(text);
      suggestions.push(text);
    }
    out.suggestions = suggestions;
  }

  if ("display" in c) {
    const d = c.display;
    if (!d || typeof d !== "object" || Array.isArray(d)) {
      return { ok: false, error: "chat.display inválido" };
    }
    const raw = d as Record<string, unknown>;
    const display: Partial<ChatDisplayPreferences> = {};
    for (const key of ["showTimestamps", "showSuggestions", "compactMessages"] as const) {
      if (key in raw) {
        if (typeof raw[key] !== "boolean") return { ok: false, error: `chat.display.${key} inválido` };
        display[key] = raw[key] as boolean;
      }
    }
    out.display = { ...DEFAULT_CHAT_DISPLAY, ...display };
  }

  return { ok: true, value: out as ChatPreferences };
}

/* ------------------------------------------------------------------ */
/* Aparência                                                           */
/* ------------------------------------------------------------------ */

/**
 * Aparência aceita campos INDEPENDENTES: `{ theme }` não apaga `fontScale`.
 * Qualquer campo presente com valor fora da allowlist invalida o payload.
 */
export function sanitizeAppearance(input: unknown): SanitizeResult<AppearancePreferences> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "appearance inválido" };
  }
  const a = input as Record<string, unknown>;
  const out: AppearancePreferences = {};
  if ("fontScale" in a) {
    if (!isFontScale(a.fontScale)) return { ok: false, error: "appearance.fontScale inválido" };
    out.fontScale = a.fontScale;
  }
  if ("theme" in a) {
    if (!isTheme(a.theme)) return { ok: false, error: "appearance.theme inválido" };
    out.theme = a.theme;
  }
  if ("accent" in a) {
    if (!isAccent(a.accent)) return { ok: false, error: "appearance.accent inválido" };
    out.accent = a.accent;
  }
  if ("palette" in a) {
    if (!isPaletteId(a.palette)) return { ok: false, error: "appearance.palette inválido" };
    out.palette = a.palette;
  }
  return { ok: true, value: out };
}

/* ------------------------------------------------------------------ */
/* Normalização de leitura (GET) e merge (PATCH)                       */
/* ------------------------------------------------------------------ */

type Loose = Record<string, unknown>;

function asObject(value: unknown): Loose | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Loose) : null;
}

/**
 * Normaliza o que está GRAVADO (dados antigos/corrompidos não quebram a UI).
 * Preserva chaves desconhecidas de outras frentes (voz, notificações, etc.).
 */
export function normalizeStoredPreferences(raw: unknown): Loose {
  const stored = asObject(raw) ?? {};
  const out: Loose = { ...stored };

  if ("personas" in stored) {
    const personas = sanitizePersonas(stored.personas);
    const list = personas.ok ? personas.value : [];
    out.personas = list;
    if ("activePersonaId" in stored) {
      const active = sanitizeActivePersonaId(stored.activePersonaId);
      out.activePersonaId = active.ok ? resolveActivePersonaId(list, active.value) : null;
    }
  } else if ("activePersonaId" in stored) {
    // Sem lista não há persona válida.
    out.activePersonaId = null;
  }

  if ("agentAvatar" in stored) {
    const avatar = sanitizeAgentAvatar(stored.agentAvatar);
    if (avatar.ok) {
      if (avatar.value === null) delete out.agentAvatar;
      else if (avatar.value !== undefined) out.agentAvatar = avatar.value;
    } else {
      delete out.agentAvatar;
    }
  }

  if ("chat" in stored) {
    const chat = sanitizeChat(stored.chat);
    if (chat.ok) {
      out.chat = { ...chat.value };
    } else {
      delete out.chat;
    }
  }

  if ("appearance" in stored) {
    const appearance = asObject(stored.appearance);
    if (appearance) {
      const sanitized = sanitizeAppearance(appearance);
      out.appearance = sanitized.ok ? { ...appearance, ...sanitized.value } : appearance;
    }
  }

  return out;
}

export type PreferencePatch = {
  privacy?: Loose;
  voice?: Loose;
  notifications?: Loose;
  appearance?: AppearancePreferences;
  model?: Loose;
  personas?: AgentPersona[];
  activePersonaId?: string | null;
  agentAvatar?: PersonaAvatarId | null;
  chat?: ChatPreferences;
  onboarding_seen?: boolean;
  autonomyMode?: "standard" | "elevated" | "full";
};

/**
 * Merge NÃO destrutivo: um PATCH parcial nunca apaga outras preferências.
 * - seções de objeto (voice/notifications/appearance/model/chat) mesclam;
 * - `chat.display` mescla por campo;
 * - `personas` é substituição atômica da lista (contrato explícito);
 * - `activePersonaId` é validado contra a lista FINAL (invariante).
 */
export function mergePreferencePatch(current: unknown, patch: PreferencePatch): Loose {
  const base = normalizeStoredPreferences(current);
  const next: Loose = { ...base };

  const mergeSection = (key: "privacy" | "voice" | "notifications" | "appearance" | "model") => {
    const incoming = patch[key];
    if (!incoming) return;
    const previous = asObject(base[key]) ?? {};
    next[key] = { ...previous, ...incoming };
  };
  mergeSection("privacy");
  mergeSection("voice");
  mergeSection("notifications");
  mergeSection("appearance");
  mergeSection("model");

  if (patch.personas) {
    next.personas = patch.personas;
  }

  if (patch.agentAvatar !== undefined) {
    next.agentAvatar = patch.agentAvatar;
  }

  const personas = Array.isArray(next.personas) ? (next.personas as AgentPersona[]) : undefined;
  if (patch.activePersonaId !== undefined) {
    next.activePersonaId = resolveActivePersonaId(personas, patch.activePersonaId);
  } else if ("activePersonaId" in next) {
    // Lista mudou sem informar a ativa: mantém só se ainda existir.
    next.activePersonaId = resolveActivePersonaId(personas, next.activePersonaId as string | null);
  }

  if (patch.chat) {
    const previous = asObject(base.chat) ?? {};
    const previousDisplay = asObject(previous.display) ?? {};
    next.chat = {
      ...previous,
      ...patch.chat,
      ...(patch.chat.display ? { display: { ...previousDisplay, ...patch.chat.display } } : {}),
    };
  }

  if (typeof patch.onboarding_seen === "boolean") next.onboarding_seen = patch.onboarding_seen;
  if (patch.autonomyMode) next.autonomyMode = patch.autonomyMode;

  return next;
}

/* ------------------------------------------------------------------ */
/* Identidade efetiva (persona ativa)                                  */
/* ------------------------------------------------------------------ */

export type BaseAgentIdentity = {
  name: string;
  identity: string;
  personality: string | null;
};

export type EffectiveAgentIdentity = BaseAgentIdentity & {
  /** Id da persona aplicada (null = identidade base). */
  personaId: string | null;
  avatar: PersonaAvatarId | null;
};

/**
 * Persona ativa sobrepõe apenas os campos que ela define; campos vazios
 * continuam vindo da identidade base (sem "apagar" o perfil do agente).
 */
export function resolveEffectiveAgentIdentity(
  base: BaseAgentIdentity,
  personas: AgentPersona[] | undefined,
  activePersonaId: string | null | undefined
): EffectiveAgentIdentity {
  const persona = Array.isArray(personas)
    ? personas.find((p) => p.id === activePersonaId) ?? null
    : null;
  if (!persona) {
    return { ...base, personaId: null, avatar: null };
  }
  return {
    name: persona.name || base.name,
    identity: persona.identity || base.identity,
    personality: persona.personality ?? base.personality,
    personaId: persona.id,
    avatar: persona.avatar,
  };
}

/** Extrai personas/ativa de um JSON de preferências (já normalizado ou não). */
export function readPersonaSelection(raw: unknown): {
  personas: AgentPersona[];
  activePersonaId: string | null;
} {
  const stored = asObject(raw) ?? {};
  const personas = sanitizePersonas(stored.personas);
  const list = personas.ok ? personas.value : [];
  const active = sanitizeActivePersonaId(stored.activePersonaId);
  return {
    personas: list,
    activePersonaId: active.ok ? resolveActivePersonaId(list, active.value) : null,
  };
}
