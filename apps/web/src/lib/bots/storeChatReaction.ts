/**
 * Bot Loja — reação automática do bot à mensagem do Jadiel no chat (F2).
 *
 * Puro e determinístico: regra por palavra-chave em pt-BR, com
 * normalização sem acento/caixa. Sem match → `null` (o bot não reage a
 * tudo; reação em toda mensagem vira ruído). A ordem das regras é a
 * prioridade quando a mensagem casa com mais de uma: conquista primeiro,
 * problema antes de produto ("erro no link" é 😬, não 🛒), saudação por
 * último ("oi, como faço?" é dúvida, não só 👋).
 */

function normalize(message: string): string {
  return message
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

const RULES: Array<{ emoji: string; pattern: RegExp }> = [
  // Conquista / dinheiro entrando.
  {
    emoji: "🎉",
    pattern:
      /\b(venda|vendas|vendi|vendeu|ganhei|ganhou|lucro|lucrou|consegui|comissao|comissoes)\b/,
  },
  // Problema / frustração (antes de produto: "erro no link" é problema).
  {
    emoji: "😬",
    pattern: /\b(erro|erros|problema|problemas|quebrou|frustr\w*|travou|falhou)\b/,
  },
  // Agradecimento.
  { emoji: "🙏", pattern: /\b(obrigado|obrigada|valeu|agradeco)\b/ },
  // Produto / link de afiliado.
  {
    emoji: "🛒",
    pattern: /\b(produto|produtos|link|links|afiliado|afiliada|afiliados)\b/,
  },
  // Vídeo / roteiro.
  { emoji: "🎬", pattern: /\b(video|videos|roteiro|roteiros|reels|shorts)\b/ },
  // Dúvida.
  { emoji: "🤔", pattern: /\b(duvida|duvidas|como|porque|por que)\b/ },
  // Saudação.
  {
    emoji: "👋",
    pattern: /\b(bom dia|boa tarde|boa noite|oi|ola|eai|e ai|fala)\b/,
  },
];

/**
 * Emoji de reação do Bot Loja para a mensagem, ou `null` quando nenhuma
 * regra casa. Determinístico: mesma mensagem → mesma reação.
 */
export function pickStoreChatReaction(message: string): string | null {
  if (typeof message !== "string" || !message.trim()) return null;
  const text = normalize(message);
  for (const rule of RULES) {
    if (rule.pattern.test(text)) return rule.emoji;
  }
  return null;
}
