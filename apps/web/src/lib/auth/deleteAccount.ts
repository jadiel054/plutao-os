/**
 * Exclusão de conta (fatia 7) — regras puras.
 *
 * Antes "Excluir conta" só limpava o dispositivo e fazia logout; o modal
 * admitia que a exclusão no servidor "viria em versão futura". Agora a rota
 * `DELETE /api/auth/account` apaga a linha do usuário e o banco cascateia
 * (conversas, missões, bots, conectores, cofre, sessões… têm
 * `ON DELETE CASCADE` para users.id no schema).
 *
 * O que NÃO é apagado, nomeado honestamente na confirmação:
 * - registros de auditoria/faturamento que o schema mantém anonimizados
 *   (`ON DELETE SET NULL`): ficam sem vínculo com a conta;
 * - dados fora do Plutão: assinatura no Stripe (cancelar lá é passo
 *   separado), contas conectadas (GitHub, Meta…) e publicações já feitas;
 * - backups do banco, que expiram no ciclo normal do provedor.
 *
 * Isolamento: a exclusão é sempre `WHERE users.id = <id da sessão>` — o id
 * nunca vem do corpo da requisição.
 */

export const DELETE_ACCOUNT_CONFIRMATION = "EXCLUIR";

export function isDeleteAccountConfirmed(body: unknown): boolean {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  return (body as Record<string, unknown>).confirm === DELETE_ACCOUNT_CONFIRMATION;
}

export type DeleteAccountPlan = {
  userId: string;
  email: string;
  /** Tabelas apagadas em cascata a partir de users.id (resumo p/ UI/log). */
  cascades: string[];
  /** O que permanece, sem vínculo ou fora do Plutão. */
  retained: string[];
};

export function buildDeleteAccountPlan(user: { id: string; email: string }): DeleteAccountPlan {
  return {
    userId: user.id,
    email: user.email,
    cascades: [
      "conversas e mensagens",
      "missões, tarefas e execuções",
      "bots, memórias, arquivos e mensagens de bot",
      "conectores e credenciais cifradas",
      "servidores MCP personalizados e tokens OAuth",
      "cofre, mandatos e publicações registradas do Bot Loja",
      "sessões, consentimentos e preferências",
    ],
    retained: [
      "registros de auditoria e faturamento anonimizados (sem vínculo com a conta)",
      "assinatura e cobranças no Stripe — cancelar lá é um passo separado",
      "contas externas conectadas e publicações já feitas nelas",
      "backups do banco até expirarem no ciclo do provedor",
    ],
  };
}
