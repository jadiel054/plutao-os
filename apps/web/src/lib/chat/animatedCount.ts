/**
 * Números rolando (UX fatia 2, princípio @jorgedaweb): interpolação
 * pura da contagem exibida no chat (mensagens, novas abaixo, fila).
 * Movimento interrompível: uma nova contagem parte do valor exibido.
 */
export function animatedCountValue(from: number, to: number, progress: number): number {
  const p = Math.min(1, Math.max(0, progress));
  // easeOutCubic: rápido no começo, pousa suave no número final.
  const eased = 1 - Math.pow(1 - p, 3);
  return Math.round(from + (to - from) * eased);
}

/** Atraso de entrada em sequência das mensagens, limitado para não
 *  atrasar conversa longa: só as primeiras animam em cascata. */
export function messageEntranceDelayMs(index: number): number {
  if (index <= 0) return 0;
  return Math.min(index, 8) * 45;
}
