/**
 * Sanitizador central de histórico (Fatia C / R9): mensagem antiga do
 * assistente gravada antes dos scrubs (JSON cru da tool computer, URL
 * longa com query) nunca renderiza crua de novo — em nenhuma tela.
 * Aplicado na LEITURA (rotas de mensagens), sem reescrever o banco e
 * sem tocar mensagem do usuário. Um lugar só, todas as superfícies.
 */
import { shortenUrlsInText, shortUrlForDisplay } from "./shortUrl";

const STATUS_TOKEN =
  /ACTION_OK|WAITING_HUMAN_(LOGIN|CHALLENGE|CONFIRMATION)|SESSION_(UNAVAILABLE|NOT_FOUND)/;

function humanizeParsed(parsed: Record<string, unknown>): string | null {
  const status = typeof parsed.status === "string" ? parsed.status : "";
  const pageUrl = typeof parsed.pageUrl === "string" ? parsed.pageUrl : null;
  const pageTitle = typeof parsed.pageTitle === "string" ? parsed.pageTitle : null;
  if (status === "ACTION_OK") {
    const where =
      pageTitle && pageUrl
        ? `${pageTitle} (${shortUrlForDisplay(pageUrl)})`
        : (pageTitle ?? (pageUrl ? shortUrlForDisplay(pageUrl) : null));
    return where
      ? `Abri ${where} no meu computador. Veja na aba Computador.`
      : "Fiz a ação no meu computador. Veja na aba Computador.";
  }
  if (status === "WAITING_HUMAN_LOGIN") {
    return "Parei numa tela de login. Me diga o método pelo card seguro aqui na conversa que eu continuo.";
  }
  if (status || pageUrl) {
    return "Registrei o resultado da ação. Veja os detalhes na aba Execução.";
  }
  return null;
}

/** Remove/humaniza objetos JSON embutidos (inclusive aninhados) com cara de tool. */
function scrubEmbeddedJson(text: string): string {
  let out = text;
  // Objetos {...} balanceados de forma simples, do maior para o menor
  // via varredura: tenta parsear cada trecho que começa com {.
  for (let guard = 0; guard < 8; guard++) {
    const start = out.indexOf("{");
    if (start < 0) break;
    let depth = 0;
    let end = -1;
    let inString = false;
    let escaped = false;
    for (let i = start; i < out.length; i++) {
      const ch = out[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\") escaped = true;
      else if (ch === '"') inString = !inString;
      else if (!inString && ch === "{") depth++;
      else if (!inString && ch === "}") {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end < 0) break;
    const chunk = out.slice(start, end + 1);
    let replacement: string | null = null;
    try {
      const parsed = JSON.parse(chunk) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        replacement = humanizeParsed(parsed as Record<string, unknown>);
      }
    } catch {
      replacement = STATUS_TOKEN.test(chunk)
        ? "Registrei o resultado da ação. Veja os detalhes na aba Execução."
        : null;
    }
    if (replacement === null) {
      // JSON legítimo do conteúdo (ex.: exemplo de código): preserva e
      // segue depois dele.
      const rest = scrubEmbeddedJson(out.slice(end + 1));
      return out.slice(0, end + 1) + rest;
    }
    out = `${out.slice(0, start)}${replacement}${out.slice(end + 1)}`;
  }
  return out;
}

export function sanitizeAssistantHistoryContent(content: string): string {
  if (!content) return content;
  let out = scrubEmbeddedJson(content);
  out = out
    .replace(/\b(?:ACTION_OK|WAITING_HUMAN_(?:LOGIN|CHALLENGE|CONFIRMATION))\b/g, " ")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  if (!out) out = "Registrei o resultado da ação. Veja os detalhes na aba Execução.";
  return shortenUrlsInText(out);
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
