/**
 * Deep link /chat?bot=<id> (PR1 Sala do Bot).
 *
 * Abrir o chat de um bot tem que cair na conversa de TRABALHO dele — a
 * conversa vinculada à sessão viva do computador do bot, ou a conversa
 * mais recente do bot — e não numa conversa nova/genérica com o seletor
 * trocado. Era o desencontro da prova: o computador do bot vivia numa
 * conversa, o chat abria em outra, e painel/card (por conversationId)
 * não mostravam a sessão que estava rodando.
 *
 * Prioridade: sessão viva do bot > conversa de trabalho resolvida pela
 * API do computador do bot > conversa mais recente do bot na lista.
 * Nenhuma conversa do bot → null (conversa nova com o bot selecionado;
 * a primeira mensagem cria a conversa já vinculada ao bot).
 */
export type BotDeepLinkConversation = {
  id: string;
  botId?: string | null;
};

export function resolveBotDeepLinkConversation(opts: {
  botId: string;
  /** Lista de conversas do usuário, mais recente primeiro. */
  conversations: readonly BotDeepLinkConversation[];
  /** conversationId da sessão viva do bot (GET /api/bots/[id]/computer). */
  liveSessionConversationId?: string | null;
  /** Conversa de trabalho do bot resolvida pela mesma API. */
  workConversationId?: string | null;
}): string | null {
  const { botId, conversations } = opts;
  const owned = (id: string | null | undefined): string | null => {
    if (!id) return null;
    const found = conversations.find((c) => c.id === id);
    // Só aceita conversa que é DESTE bot: id vindo da API nunca pode
    // abrir conversa genérica ou de outro bot no chat deste bot.
    return found && found.botId === botId ? found.id : null;
  };
  return (
    owned(opts.liveSessionConversationId) ??
    owned(opts.workConversationId) ??
    conversations.find((c) => c.botId === botId)?.id ??
    null
  );
}
