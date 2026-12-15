/**
 * Reação do agente à mensagem do usuário no chat principal.
 *
 * Antes desta fatia só o Bot Loja reagia (`storeChatReaction`); o chat
 * principal não tinha reação nenhuma. Aqui a mesma lógica determinística
 * por palavra-chave em pt-BR, ampliada para conversa geral: sem match →
 * `null` (não reagir a tudo; reação em toda mensagem vira ruído).
 * Mensagem longa de tarefa não ganha reação — reação é gesto social,
 * não selo em pedido de trabalho.
 *
 * A reação é derivada do conteúdo na renderização (mesma mensagem →
 * mesma reação, inclusive ao recarregar o histórico), sem coluna nova
 * no banco.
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
      /\b(vendi|ganhei|recebi|lucrou|consegui|deu certo|funcionou|aprovado|aprovada|mergeou|no ar|primeira venda)\b/,
  },
  // Problema / frustração (antes de dúvida: "erro, como resolve?" é problema).
  {
    emoji: "😬",
    pattern:
      /\b(erro|erros|problema|problemas|quebrou|frustr\w*|travou|falhou|nao funciona|nao saiu|sumiu)\b/,
  },
  // Humor.
  { emoji: "😂", pattern: /\b(kkk+\w*|haha\w*|rsrs\w*|engracado|engracada)\b/ },
  // Carinho.
  { emoji: "❤️", pattern: /\b(amei|adoro|amo|maravilha|perfeito|perfeita|lindo|linda)\b/ },
  // Agradecimento.
  { emoji: "🙏", pattern: /\b(obrigado|obrigada|valeu|agradeco)\b/ },
  // Ideia nova.
  { emoji: "💡", pattern: /\b(ideia|ideias|pensei em|e se a gente|que tal)\b/ },
  // Dúvida.
  { emoji: "🤔", pattern: /\b(duvida|duvidas|como|porque|por que|sera que)\b/ },
  // Saudação (por último: "oi, como faço?" é dúvida, não só 👋).
  {
    emoji: "👋",
    pattern: /\b(bom dia|boa tarde|boa noite|oi|ola|eai|e ai|fala)\b/,
  },
];

/** Acima disso é pedido de trabalho, não conversa — sem reação. */
export const REACTION_MAX_LENGTH = 280;

export function pickAgentReaction(message: string): string | null {
  if (typeof message !== "string" || !message.trim()) return null;
  if (message.length > REACTION_MAX_LENGTH) return null;
  const text = normalize(message);
  for (const rule of RULES) {
    if (rule.pattern.test(text)) return rule.emoji;
  }
  return null;
}
