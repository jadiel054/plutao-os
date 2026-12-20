/**
 * Sanitizador central de histórico (Fatia C / R9; Fatia D unificou no
 * humanizador de atividade): mensagem antiga do assistente gravada
 * antes dos scrubs (JSON cru da tool computer, URL longa, termo
 * interno) nunca renderiza crua de novo — em nenhuma tela. Aplicado
 * na LEITURA (rotas de mensagens), sem reescrever o banco e sem
 * tocar mensagem do usuário. Um lugar só, todas as superfícies.
 */
import { humanizeActivityText } from "./humanizeActivity";

export function sanitizeAssistantHistoryContent(content: string): string {
  if (!content) return content;
  const out = humanizeActivityText(content);
  return out || "Registrei o resultado da ação. Veja os detalhes na aba Execução.";
}

export function sanitizeHistoryMessages<T extends { role: string; content: string }>(
  messages: T[]
): T[] {
  return messages.map((message) =>
    message.role === "assistant"
      ? { ...message, content: sanitizeAssistantHistoryContent(message.content) }
      : message
  );
}
