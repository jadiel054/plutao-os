/**
 * GATE DE AÇÃO DESTRUTIVA NO NAVEGADOR (reforço C, puro).
 *
 * Clicar em "Excluir", "Publicar", "Pagar" etc. no site de um bot não é
 * passo comum: sem autorização explícita no objetivo, o loop para em
 * "esperando humano" nomeando a ação; com autorização, executa e a ação
 * entra na auditoria da conversa (evento durável, sem segredo).
 * Escopo de credencial continua no cofre: usuário + bot + origem do site
 * (findBotSiteLoginForUse) — credencial de um bot nunca serve outro.
 */

const DESTRUCTIVE_PATTERNS: Array<{ re: RegExp; kind: string }> = [
  { re: /\b(excluir|exclua|apagar|apague|deletar|delete|remover|remova|remove|trash|lixeira)\b/i, kind: "exclusão" },
  { re: /\b(publicar|publique|publish|postar|poste)\b/i, kind: "publicação" },
  { re: /\b(pagar|pague|pagamento|checkout|finalizar compra|comprar agora|pay|purchase)\b/i, kind: "pagamento/compra" },
  { re: /\b(enviar|envie|send|disparar|dispare)\b/i, kind: "envio" },
  { re: /\b(cancelar (assinatura|conta|plano)|encerrar conta|desativar conta)\b/i, kind: "cancelamento" },
  { re: /\b(transferir|sacar|withdraw|transfer)\b/i, kind: "movimentação financeira" },
];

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
  const hit = DESTRUCTIVE_PATTERNS.find((p) => p.re.test(label));
  if (!hit) return { destructive: false, kind: null, authorized: false };
  const objective = input.objective ?? "";
  const authorized = hit.re.test(objective);
  return { destructive: true, kind: hit.kind, authorized };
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
