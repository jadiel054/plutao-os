/**
 * Identidade do agente — fonte única para TODAS as superfícies (chat, missão, MCP).
 *
 * Antes: o `apps/web/src/app/api/chat/route.ts` carregava `name`/`identity`/`personality`
 * da tabela `agents` e **descartava** os valores (só `name` aparecia numa mensagem de
 * fallback sem chave de API), então o perfil configurado em Configurações > Agente não
 * tinha efeito nenhum no comportamento. Já o caminho MCP usava uma identidade
 * hardcoded diferente ("Você é o Plutão, agente de execução").
 *
 * Agora as duas superfícies resolvem a identidade pelo mesmo helper.
 */

import { agents, users } from "@plutao/db";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { NIX_IDENTITY, AUTONOMY_PRINCIPLES } from "./operating-principles";
import { PRIMARY_AGENT_KIND } from "@/lib/bots/constants";
import {
  readPersonaSelection,
  resolveEffectiveAgentIdentity,
  resolvePersonaAvatarId,
  type PersonaAvatarId,
} from "@/lib/preferences/personalization";

export const DEFAULT_AGENT_NAME = "Nix";
export const DEFAULT_AGENT_IDENTITY =
  "o operador do Plutão OS, assistente pessoal do usuário";

export type AgentProfile = {
  name: string;
  identity: string;
  personality: string | null;
  /** true quando o usuário ainda não personalizou o perfil. */
  isDefault: boolean;
};

export const DEFAULT_AGENT_PROFILE: AgentProfile = {
  name: DEFAULT_AGENT_NAME,
  identity: DEFAULT_AGENT_IDENTITY,
  personality: null,
  isDefault: true,
};

/**
 * Carrega o perfil do agente PRINCIPAL do usuário (kind="primary").
 * Bots personalizados (kind="bot") nunca são confundidos com o Nix.
 * Nunca lança: falha de banco cai no default.
 */
export async function loadAgentIdentity(userId: string): Promise<AgentProfile> {
  try {
    const rows = await getDb()
      .select({
        name: agents.name,
        identity: agents.identity,
        personality: agents.personality,
      })
      .from(agents)
      .where(and(eq(agents.userId, userId), eq(agents.kind, PRIMARY_AGENT_KIND)))
      .limit(1);

    const row = rows[0];
    if (!row) return DEFAULT_AGENT_PROFILE;

    const name = row.name?.trim() || DEFAULT_AGENT_NAME;
    const identity = row.identity?.trim() || DEFAULT_AGENT_IDENTITY;
    const personality = row.personality?.trim() || null;

    return {
      name,
      identity,
      personality,
      isDefault:
        name === DEFAULT_AGENT_NAME &&
        identity === DEFAULT_AGENT_IDENTITY &&
        personality === null,
    };
  } catch {
    return DEFAULT_AGENT_PROFILE;
  }
}

/**
 * Identidade EFETIVA do agente = perfil base (`agents`) + persona ativa
 * (`users.preferences.personas` / `activePersonaId`).
 *
 * A persona ativa sobrepõe apenas os campos que ela define; sem persona
 * válida o resultado é idêntico a `loadAgentIdentity` (zero regressão).
 * Nunca lança: qualquer falha de leitura cai no perfil base.
 */
export type EffectiveAgentProfile = AgentProfile & {
  personaId: string | null;
  avatar: PersonaAvatarId | null;
};

export async function loadEffectiveAgentIdentity(
  userId: string
): Promise<EffectiveAgentProfile> {
  const base = await loadAgentIdentity(userId);
  let stored: unknown = null;
  try {
    const rows = await getDb()
      .select({ preferences: users.preferences })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    stored = rows[0]?.preferences ?? null;
  } catch {
    stored = null;
  }
  const { personas, activePersonaId } = readPersonaSelection(stored);
  const agentAvatar =
    stored && typeof stored === "object" && !Array.isArray(stored)
      ? resolvePersonaAvatarId((stored as Record<string, unknown>).agentAvatar)
      : null;
  const effective = resolveEffectiveAgentIdentity(base, personas, activePersonaId, agentAvatar);
  return {
    name: effective.name,
    identity: effective.identity,
    personality: effective.personality,
    isDefault:
      effective.name === DEFAULT_AGENT_NAME &&
      effective.identity === DEFAULT_AGENT_IDENTITY &&
      effective.personality === null,
    personaId: effective.personaId,
    avatar: effective.avatar,
  };
}

/**
 * Linha de identidade para o system prompt.
 * Com o perfil default o texto é exatamente `NIX_IDENTITY` (sem regressão de prompt).
 */
export function buildIdentityLine(profile: AgentProfile): string {
  if (profile.isDefault) return NIX_IDENTITY;
  return `Você é ${profile.name}, ${profile.identity}.`;
}

/** Bloco completo de identidade (+ personalidade + princípios de autonomia). */
export function buildIdentityBlock(profile: AgentProfile): string {
  const line = buildIdentityLine(profile);
  const parts = [line];
  if (profile.personality) {
    parts.push(`\nPERSONALIDADE (definida pelo usuário):\n${profile.personality}`);
  }
  // Mission-first / less confirmation — applies to chat and MCP alike.
  parts.push(`\n${AUTONOMY_PRINCIPLES}`);
  return parts.join("\n");
}
