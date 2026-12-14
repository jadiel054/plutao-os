/**
 * Disponibilidade do Live para a UI decidir o estado do botão ANTES do
 * clique. Nunca expõe chave, prefixo ou nome de variável — só se dá
 * para tentar e, se não, o motivo em linguagem de usuário.
 */
export type LiveAvailability =
  | { available: true; reason: null }
  | { available: false; reason: "not_configured"; message: string };

export function liveAvailability(env: {
  NIX_REALTIME_API_KEY?: string;
  OPENAI_API_KEY?: string;
}): LiveAvailability {
  const configured = Boolean(env.NIX_REALTIME_API_KEY?.trim() || env.OPENAI_API_KEY?.trim());
  if (configured) return { available: true, reason: null };
  return {
    available: false,
    reason: "not_configured",
    message: "A voz em tempo real ainda não está configurada no servidor.",
  };
}
