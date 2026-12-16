import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { users } from "@plutao/db";
import { getDb } from "@/lib/db";
import { requireUser, AuthError } from "@/lib/auth/session";
import { PRESET_MODELS } from "@plutao/domain";
import { isEffortLevel } from "@/lib/chat/effort";
import { isChatCloudModelId } from "@/lib/chat/modelOptions";
import {
  mergePreferencePatch,
  normalizeStoredPreferences,
  sanitizeActivePersonaId,
  sanitizeAgentAvatar,
  sanitizeAppearance,
  sanitizeChat,
  sanitizePersonas,
  type AgentPersona,
  type AppearancePreferences,
  type PersonaAvatarId,
  type ChatPreferences,
  type PreferencePatch,
} from "@/lib/preferences/personalization";
import { sanitizePrivacy, type PrivacyPreferences } from "@/lib/preferences/privacy";

export const runtime = "nodejs";

type VoicePrefs = {
  enabled?: boolean;
  packId?: string;
  voiceId?: string;
  speed?: number;
  volume?: number;
};

type NotificationPrefs = {
  notifyMissions?: boolean;
  notifyTasks?: boolean;
  notifyAlerts?: boolean;
  notifySounds?: boolean;
  soundGlobal?: string;
  soundMissions?: string;
  soundTasks?: string;
  soundAlerts?: string;
};

type ModelPrefs = {
  autoFallback?: boolean;
};

/**
 * Shape das preferências por usuário. Campos novos (personas/chat/aparência)
 * são OPCIONAIS: registros antigos continuam válidos e um PATCH parcial
 * nunca apaga seções que não vieram no payload.
 */
type PreferencesShape = {
  privacy?: Partial<PrivacyPreferences>;
  voice?: VoicePrefs;
  model?: ModelPrefs;
  notifications?: NotificationPrefs;
  appearance?: AppearancePreferences;
  onboarding_seen?: boolean;
  /** standard | elevated | full — write-gate auto-approval level */
  autonomyMode?: "standard" | "elevated" | "full";
  /** Personas do agente (lista limitada e sanitizada no servidor). */
  personas?: AgentPersona[];
  /** Persona ativa — sempre um id existente em `personas` (ou null). */
  activePersonaId?: string | null;
  /** Avatar do agente base (preset allowlist). */
  agentAvatar?: PersonaAvatarId | null;
  /** Chat: saudação, sugestões iniciais e exibição. */
  chat?: ChatPreferences;
  /** Esforço de raciocínio do agente. */
  effort?: string;
};

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n));
}

function sanitizeVoice(input: unknown): VoicePrefs | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const v = input as Record<string, unknown>;
  const out: VoicePrefs = {};
  if (typeof v.enabled === "boolean") out.enabled = v.enabled;
  if (typeof v.packId === "string" && v.packId.length <= 64) out.packId = v.packId;
  if (typeof v.voiceId === "string" && v.voiceId.length <= 64) out.voiceId = v.voiceId;
  if (typeof v.speed === "number" && Number.isFinite(v.speed)) {
    out.speed = clamp(v.speed, 0.5, 2);
  }
  if (typeof v.volume === "number" && Number.isFinite(v.volume)) {
    out.volume = clamp(v.volume, 0, 1);
  }
  return out;
}

function sanitizeNotifications(input: unknown): NotificationPrefs | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const n = input as Record<string, unknown>;
  const out: NotificationPrefs = {};

  if (typeof n.notifyMissions === "boolean") out.notifyMissions = n.notifyMissions;
  if (typeof n.notifyTasks === "boolean") out.notifyTasks = n.notifyTasks;
  if (typeof n.notifyAlerts === "boolean") out.notifyAlerts = n.notifyAlerts;
  if (typeof n.notifySounds === "boolean") out.notifySounds = n.notifySounds;

  if (typeof n.soundGlobal === "string" && n.soundGlobal.length <= 64) out.soundGlobal = n.soundGlobal;
  if (typeof n.soundMissions === "string" && n.soundMissions.length <= 64) out.soundMissions = n.soundMissions;
  if (typeof n.soundTasks === "string" && n.soundTasks.length <= 64) out.soundTasks = n.soundTasks;
  if (typeof n.soundAlerts === "string" && n.soundAlerts.length <= 64) out.soundAlerts = n.soundAlerts;

  return out;
}

function sanitizeModel(input: unknown): ModelPrefs | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const m = input as Record<string, unknown>;
  if (m.autoFallback === undefined) return {};
  if (typeof m.autoFallback !== "boolean") return undefined;
  return { autoFallback: m.autoFallback };
}

export async function GET() {
  try {
    const user = await requireUser();
    const db = getDb();
    const rows = await db
      .select({ preferences: users.preferences, preferredModel: users.preferredModel })
      .from(users)
      .where(eq(users.id, user.id))
      .limit(1);
    // Normalização na LEITURA: dados antigos/corrompidos não quebram a UI e
    // chaves de outras frentes (voz, notificações…) são preservadas.
    const preferences = normalizeStoredPreferences(rows[0]?.preferences);
    const preferredModel = rows[0]?.preferredModel ?? null;
    return NextResponse.json({ preferences, preferredModel });
  } catch (e) {
    if (e instanceof AuthError) {
      return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
    }
    console.error("[GET /api/user/preferences]", e);
    return NextResponse.json({ error: "Falha ao ler preferências" }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const user = await requireUser();
    const body = await req.json().catch(() => ({}));
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Payload inválido" }, { status: 400 });
    }

    const patch: PreferencePatch = {};
    if ("privacy" in body) {
      const privacy = sanitizePrivacy(body.privacy);
      if (privacy === undefined && body.privacy != null) {
        return NextResponse.json({ error: "privacy inválido" }, { status: 400 });
      }
      if (privacy && Object.keys(privacy).length > 0) patch.privacy = privacy;
    }
    if ("voice" in body) {
      const voice = sanitizeVoice(body.voice);
      if (voice === undefined && body.voice != null) {
        return NextResponse.json({ error: "voice inválido" }, { status: 400 });
      }
      if (voice) patch.voice = voice;
    }
    if ("notifications" in body) {
      const notifications = sanitizeNotifications(body.notifications);
      if (notifications === undefined && body.notifications != null) {
        return NextResponse.json({ error: "notifications inválido" }, { status: 400 });
      }
      if (notifications) patch.notifications = notifications;
    }
    if ("model" in body) {
      const model = sanitizeModel(body.model);
      if (model === undefined && body.model != null) {
        return NextResponse.json({ error: "model inválido" }, { status: 400 });
      }
      if (model) patch.model = model;
    }
    if ("appearance" in body) {
      if (body.appearance != null) {
        const appearance = sanitizeAppearance(body.appearance);
        if (!appearance.ok) {
          return NextResponse.json({ error: appearance.error }, { status: 400 });
        }
        patch.appearance = appearance.value;
      }
    }
    if ("personas" in body) {
      if (body.personas != null) {
        const personas = sanitizePersonas(body.personas);
        if (!personas.ok) {
          return NextResponse.json({ error: personas.error }, { status: 400 });
        }
        patch.personas = personas.value;
      }
    }
    if ("activePersonaId" in body) {
      const active = sanitizeActivePersonaId(body.activePersonaId);
      if (!active.ok) {
        return NextResponse.json({ error: active.error }, { status: 400 });
      }
      if (active.value !== undefined) patch.activePersonaId = active.value;
    }
    if ("agentAvatar" in body) {
      const avatar = sanitizeAgentAvatar(body.agentAvatar);
      if (!avatar.ok) {
        return NextResponse.json({ error: avatar.error }, { status: 400 });
      }
      if (avatar.value !== undefined) patch.agentAvatar = avatar.value;
    }
    if ("chat" in body) {
      if (body.chat != null) {
        const chat = sanitizeChat(body.chat);
        if (!chat.ok) {
          return NextResponse.json({ error: chat.error }, { status: 400 });
        }
        patch.chat = chat.value;
      }
    }
    if ("effort" in body) {
      if (!isEffortLevel(body.effort)) {
        return NextResponse.json(
          { error: "effort deve ser 'baixo', 'medio', 'alto' ou 'max'" },
          { status: 400 }
        );
      }
      patch.effort = body.effort;
    }
    if ("onboarding_seen" in body) {
      if (typeof body.onboarding_seen === "boolean") {
        patch.onboarding_seen = body.onboarding_seen;
      }
    }
    if ("autonomyMode" in body) {
      if (body.autonomyMode === "standard" || body.autonomyMode === "elevated" || body.autonomyMode === "full") {
        patch.autonomyMode = body.autonomyMode;
      } else {
        return NextResponse.json(
          { error: "autonomyMode deve ser 'standard', 'elevated' ou 'full'" },
          { status: 400 }
        );
      }
    }

    let preferredModelToUpdate: string | null | undefined = undefined;
    if ("preferredModel" in body) {
      // null = Automático (padrão do servidor). String precisa ser um
      // modelo real do catálogo do chat (inclui Grok) ou preset válido.
      if (body.preferredModel === null) {
        preferredModelToUpdate = null;
      } else {
        const targetModel = PRESET_MODELS.find((m) => m.id === body.preferredModel);
        const valid =
          isChatCloudModelId(body.preferredModel) ||
          (typeof body.preferredModel === "string" && targetModel && !targetModel.comingSoon);
        if (!valid) {
          return NextResponse.json({ error: "Modelo preferido inválido" }, { status: 400 });
        }
        preferredModelToUpdate = body.preferredModel as string;
      }
    }

    if (Object.keys(patch).length === 0 && preferredModelToUpdate === undefined) {
      return NextResponse.json({ error: "Nada para atualizar" }, { status: 400 });
    }

    const db = getDb();
    const existing = await db
      .select({ preferences: users.preferences, preferredModel: users.preferredModel })
      .from(users)
      .where(eq(users.id, user.id))
      .limit(1);
    const current = normalizeStoredPreferences(existing[0]?.preferences);

    // INVARIANTE: persona ativa só pode apontar para uma persona existente.
    if (patch.activePersonaId) {
      const finalPersonas = patch.personas ?? (current.personas as AgentPersona[] | undefined) ?? [];
      if (!finalPersonas.some((p) => p.id === patch.activePersonaId)) {
        return NextResponse.json(
          { error: "activePersonaId não corresponde a nenhuma persona" },
          { status: 400 }
        );
      }
    }

    const merged = mergePreferencePatch(current, patch) as PreferencesShape;

    const updateFields: Record<string, unknown> = {
      preferences: merged,
      updatedAt: new Date(),
    };

    if (preferredModelToUpdate !== undefined) {
      updateFields.preferredModel = preferredModelToUpdate;
    }

    const updated = await db
      .update(users)
      .set(updateFields)
      .where(eq(users.id, user.id))
      .returning({ preferences: users.preferences, preferredModel: users.preferredModel });

    return NextResponse.json({
      preferences: normalizeStoredPreferences(updated[0]?.preferences),
      preferredModel: updated[0]?.preferredModel ?? null,
    });
  } catch (e) {
    if (e instanceof AuthError) {
      return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
    }
    console.error("[PATCH /api/user/preferences]", e);
    return NextResponse.json({ error: "Falha ao salvar preferências" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  return PATCH(req);
}
