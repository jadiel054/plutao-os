/**
 * Preferências de privacidade (fatia 7) — modelo puro, sem banco/React.
 *
 * Antes os 3 toggles gravavam só `localStorage plutao_pref_privacy`, que
 * nenhum código lia (auditoria 2026-12-13). Agora:
 * - `memories`: respeitado na injeção de memória durável dos bots
 *   (`POST /api/bots/[id]/run` não recorda memórias com o toggle desligado);
 * - `shareLinks`: respeitado ao gerar link de conversa/missão (403 com o
 *   toggle desligado; desligar não revoga links já gerados — isso é
 *   explícito na UI);
 * - "melhorar o modelo" foi REMOVIDO: não existe pipeline de treinamento
 *   com interações do usuário, então o toggle não tinha o que controlar.
 *
 * Padrão quando nunca foi salvo = comportamento atual do sistema (ligado),
 * para o toggle refletir a realidade em vez de fingir um padrão novo.
 */

export type PrivacyPreferences = {
  memories: boolean;
  shareLinks: boolean;
};

export const DEFAULT_PRIVACY: PrivacyPreferences = {
  memories: true,
  shareLinks: true,
};

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Sanitiza o patch vindo do cliente: só booleanos conhecidos passam. */
export function sanitizePrivacy(input: unknown): Partial<PrivacyPreferences> | undefined {
  const obj = asObject(input);
  if (!obj) return undefined;
  const out: Partial<PrivacyPreferences> = {};
  if (typeof obj.memories === "boolean") out.memories = obj.memories;
  if (typeof obj.shareLinks === "boolean") out.shareLinks = obj.shareLinks;
  return out;
}

/** Resolve o valor efetivo a partir das preferências gravadas do usuário. */
export function resolvePrivacy(preferences: unknown): PrivacyPreferences {
  const prefs = asObject(preferences);
  const privacy = asObject(prefs?.privacy);
  return {
    memories: typeof privacy?.memories === "boolean" ? privacy.memories : DEFAULT_PRIVACY.memories,
    shareLinks:
      typeof privacy?.shareLinks === "boolean" ? privacy.shareLinks : DEFAULT_PRIVACY.shareLinks,
  };
}
