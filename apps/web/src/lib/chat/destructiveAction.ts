/**
 * GATE DE AÇÃO DESTRUTIVA NO NAVEGADOR (PR-6: sem regex frágil).
 *
 * Clicar em "Excluir", "Publicar", "Pagar" etc. no site de um bot não é
 * passo comum: sem autorização explícita e afirmativa no objetivo, o
 * loop para em "esperando humano" nomeando a ação; com autorização,
 * executa e a ação entra na auditoria da conversa (evento durável, sem
 * segredo).
 *
 * Correções da auditoria:
 * - Negação no objetivo ("não pague", "nunca exclua", "sem publicar")
 *   NUNCA autoriza — antes o mesmo verbo casava e liberava.
 * - Sinônimos de efeito final param também: "confirmar pedido",
 *   "assinar", "contratar", "concluir compra", "ativar plano",
 *   "apagar dados", "desativar", "revogar acesso".
 * - Autorização exige verbo afirmativo do mesmo tipo no objetivo;
 *   objetivo genérico ("faça tudo", "resolve aí") não autoriza.
 * Escopo de credencial continua no cofre: usuário + bot + origem.
 */

type DestructiveKind = {
  kind: string;
  /** Rótulos de elemento que param (efeito final/destrutivo). */
  label: RegExp;
  /** Verbos afirmativos no objetivo que autorizam este tipo. */
  authorize: RegExp;
};

const KINDS: DestructiveKind[] = [
  {
    kind: "exclusão",
    label:
      /\b(excluir|exclua|apagar|apague|deletar|delete|remover|remova|remove|trash|lixeira|apagar dados|excluir conta)\b/i,
    authorize: /\b(excluir|exclua|apagar|apague|deletar|delete|remover|remova|remove)\b/i,
  },
  {
    kind: "publicação",
    label: /\b(publicar|publique|publish|postar|poste|publicar agora|colocar no ar)\b/i,
    authorize: /\b(publicar|publique|publish|postar|poste|colocar no ar)\b/i,
  },
  {
    kind: "pagamento/compra",
    label:
      /\b(pagar|pague|pagamento|checkout|finalizar compra|comprar agora|confirmar pedido|confirmar compra|concluir compra|assinar|contratar|ativar plano|pay|purchase|subscribe)\b/i,
    authorize:
      /\b(pagar|pague|checkout|finalizar compra|comprar|confirmar pedido|confirme o pedido|confirmar compra|concluir compra|assinar|contratar|ativar plano|pay|purchase|subscribe)\b/i,
  },
  {
    kind: "movimentação financeira",
    label: /\b(transferir|sacar|withdraw|transfer|fazer pix|enviar pix)\b/i,
    authorize: /\b(transferir|sacar|withdraw|transfer|fazer pix|enviar pix)\b/i,
  },
  {
    kind: "envio",
    label: /\b(enviar|envie|send|disparar|dispare|enviar agora)\b/i,
    authorize: /\b(enviar|envie|send|disparar|dispare)\b/i,
  },
  {
    kind: "cancelamento",
    label:
      /\b(cancelar (assinatura|conta|plano)|encerrar conta|desativar conta|desativar|revogar acesso|revogar)\b/i,
    authorize:
      /\b(cancelar|encerrar conta|desativar|revogar)\b/i,
  },
];

const NEGATION_BEFORE =
  /\b(não|nao|nunca|jamais|sem|evite|evitar|proibido|não pode|nao pode)\b[^.;:!?]{0,24}$/i;

/**
 * true se o objetivo autoriza afirmativamente: existe ocorrência do
 * verbo do tipo sem negação na janela anterior da mesma cláusula.
 */
function objectiveAuthorizes(objective: string, authorize: RegExp): boolean {
  const re = new RegExp(authorize.source, "gi");
  let match: RegExpExecArray | null;
  while ((match = re.exec(objective)) !== null) {
    const before = objective.slice(Math.max(0, match.index - 40), match.index);
    // Só a cláusula atual: corta em pontuação/conjunção forte anterior.
    const clause = before.split(/[.;:!?]|\bmas\b|\bporém\b/i).pop() ?? "";
    if (!NEGATION_BEFORE.test(clause)) return true;
  }
  return false;
}

export type DestructiveCheck = {
  destructive: boolean;
  kind: string | null;
  /** Objetivo do usuário autorizou explicitamente este tipo de ação. */
  authorized: boolean;
};

export function checkDestructiveAction(input: {
  /** Rótulo do elemento alvo (botão/link/campo). */
  label?: string | null;
  /** Objetivo original do usuário nesta tarefa. */
  objective?: string | null;
}): DestructiveCheck {
  const label = input.label ?? "";
  const hit = KINDS.find((p) => p.label.test(label));
  if (!hit) return { destructive: false, kind: null, authorized: false };
  const objective = input.objective ?? "";
  return {
    destructive: true,
    kind: hit.kind,
    authorized: objectiveAuthorizes(objective, hit.authorize),
  };
}

/** Linha de auditoria legível (sem segredo) para o evento da conversa. */
export function destructiveAuditLine(input: {
  kind: string;
  label: string;
  pageUrl?: string | null;
  botId?: string | null;
}): string {
  return (
    `Auditoria: ação de ${input.kind} executada no navegador` +
    ` ("${input.label.slice(0, 80)}")` +
    `${input.pageUrl ? ` em ${input.pageUrl}` : ""}` +
    `${input.botId ? " pelo bot dono da sessão" : ""}, autorizada no objetivo.`
  );
}
