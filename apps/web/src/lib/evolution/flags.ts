/**
 * Flag mestra da autoevolução da Nix (item 5): default OFF — o ciclo só roda
 * via cron quando explicitamente habilitado com NIX_SELF_EVOLUTION_ENABLED=1.
 * Ferramentas `self.*` continuam disponíveis sob demanda; o que a flag controla
 * é a EXECUÇÃO PERIÓDICA autônoma (rota /api/cron/self-evolution).
 */
export function selfEvolutionEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  return env.NIX_SELF_EVOLUTION_ENABLED === "1";
}
