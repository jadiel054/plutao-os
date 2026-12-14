/**
 * Disponibilidade do Live para a UI decidir o estado do botão ANTES do
 * clique. Nunca expõe chave, prefixo ou nome de variável — só o modo
 * que dá para tentar e, se nenhum, o motivo em linguagem de usuário.
 *
 * Modos, nesta ordem:
 * - "realtime": sessão de voz em tempo real (provedor pago configurado).
 * - "free": conversa por turnos a custo zero (ouvido/voz do aparelho +
 *   modelo gratuito no servidor). Nunca é apresentado como tempo real.
 */
export type LiveMode = "realtime" | "free";

export type LiveAvailability =
  | { available: true; mode: LiveMode; reason: null; message: string }
  | { available: false; mode: null; reason: "not_configured"; message: string };

export function liveAvailability(env: {
  NIX_REALTIME_API_KEY?: string;
  OPENAI_API_KEY?: string;
  GROQ_API_KEY?: string;
  MODEL_API_KEY?: string;
}): LiveAvailability {
  const realtime = Boolean(env.NIX_REALTIME_API_KEY?.trim() || env.OPENAI_API_KEY?.trim());
  if (realtime) {
    return {
      available: true,
      mode: "realtime",
      reason: null,
      message: "Voz em tempo real disponível.",
    };
  }
  const free = Boolean(env.GROQ_API_KEY?.trim() || env.MODEL_API_KEY?.trim());
  if (free) {
    return {
      available: true,
      mode: "free",
      reason: null,
      message: "Conversa por voz grátis, por turnos: ela ouve, pensa e responde falando.",
    };
  }
  return {
    available: false,
    mode: null,
    reason: "not_configured",
    message: "A conversa por voz ainda não está configurada no servidor.",
  };
}
