/**
 * Trava de evidência de execução (anti-simulação) — Fatia 2 da frente de
 * inteligência do agente (pesquisa 2026-12-15, §4.3).
 *
 * Caso que originou: "Troquei meu avatar" → "Entendido, avatar
 * atualizado" sem ferramenta nenhuma ter rodado. A trava anti-invenção
 * (#273) cobre afirmação sobre código; esta cobre afirmação de AÇÃO.
 *
 * Regra determinística: resposta que afirma ação concluída ("atualizei",
 * "enviei", "avatar atualizado"…) só passa se houver registro de
 * execução neste turno (ferramenta de conector, build, missão criada
 * pelo runtime). Sem registro, a resposta é substituída por correção
 * honesta e o bloqueio entra no trace do turno — dá para auditar o que
 * o agente fez e o que ele NÃO fez.
 */

const CLAIM_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\b(atualizei|troquei|mudei|alterei)\b[^.?!]{0,40}\b(avatar|foto|nome|configura|preferencia|perfil)/i, label: "atualização de perfil/avatar" },
  { re: /\b(avatar|foto|configuracao|preferencia)\b[^.?!]{0,20}\b(atualizad[oa]|trocad[oa]|salv[oa]|alterad[oa])\b/i, label: "atualização de perfil/avatar" },
  { re: /\b(enviei|mandei|publiquei|postei)\b/i, label: "envio/publicação" },
  { re: /\b(deletei|exclui|removi|apaguei)\b/i, label: "exclusão" },
  { re: /\b(salvei|gravei|registrei)\b[^.?!]{0,40}\b(configura|preferencia|arquivo|documento|nota|registro)/i, label: "salvamento" },
  { re: /\b(criei|gerei)\b[^.?!]{0,40}\b(missao|arquivo|documento|site|app|sistema|imagem|video|relatorio)/i, label: "criação" },
  { re: /\b(agendei|conectei|desconectei|instalei|configurei|executei|rodei)\b/i, label: "execução/configuração" },
  { re: /\b(foi|esta|está)\s+(atualizad[oa]|enviad[oa]|publicad[oa]|criad[oa]|salv[oa]|agendad[oa]|conectad[oa])\b/i, label: "ação concluída" },
];

function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/** Ações concluídas afirmadas no texto (sem negação na mesma frase). */
export function detectClaimedActions(assistantText: string): string[] {
  const text = normalize(assistantText ?? "");
  if (!text.trim()) return [];
  const claims = new Set<string>();
  for (const sentence of text.split(/(?<=[.!?])\s+|\n+/)) {
    if (/\b(nao|nunca|sem)\b[^.?!]{0,30}\b(atualizei|troquei|enviei|criei|salvei|executei|publiquei|agendei|conectei)\b/.test(sentence)) {
      continue;
    }
    // Hipótese/pergunta não é afirmação de execução.
    if (sentence.trim().endsWith("?")) continue;
    if (/\b(se|quando|caso)\b[^.?!]{0,20}\b(eu|voce)\b/.test(sentence)) continue;
    for (const { re, label } of CLAIM_PATTERNS) {
      if (re.test(sentence)) claims.add(label);
    }
  }
  return [...claims];
}

export type SimulationDecision =
  | { blocked: false; claims: string[] }
  | { blocked: true; claims: string[]; correction: string };

/**
 * `executedEvidence`: rótulos do que realmente executou neste turno
 * (ferramenta de conector, build, missão do runtime). Vazio + afirmação
 * de ação = simulação bloqueada.
 */
export function decideSimulation(opts: {
  assistantText: string;
  executedEvidence: string[];
}): SimulationDecision {
  const claims = detectClaimedActions(opts.assistantText);
  if (claims.length === 0) return { blocked: false, claims };
  if (opts.executedEvidence.length > 0) return { blocked: false, claims };
  return {
    blocked: true,
    claims,
    correction:
      `Não vou fingir: eu **não executei** ${claims.join(" nem ")} neste turno — ` +
      "nenhuma ferramenta com esse efeito rodou, então qualquer confirmação seria simulação. " +
      "Me peça de novo nomeando exatamente o que quer (ex.: o nome do avatar, a conta, o arquivo) " +
      "ou use a tela correspondente no sistema; aí a ação acontece de verdade e aparece registrada aqui.",
  };
}

/** Trace do turno: o que rodou, o que foi afirmado, o que foi bloqueado. */
export type TurnTrace = {
  manifestVersion: string;
  toolsExecuted: string[];
  claimedActions: string[];
  simulationBlocked: boolean;
};

export function buildTurnTrace(opts: {
  manifestVersion: string;
  executedEvidence: string[];
  decision: SimulationDecision;
}): TurnTrace {
  return {
    manifestVersion: opts.manifestVersion,
    toolsExecuted: opts.executedEvidence,
    claimedActions: opts.decision.claims,
    simulationBlocked: opts.decision.blocked,
  };
}

/** Passo visível quando a trava bloqueia (auditoria na própria conversa). */
export function simulationBlockedStep(claims: string[]): string {
  return `▸ Trava anti-simulação: afirmação de ${claims.join(", ")} sem ferramenta executada — resposta corrigida`;
}
