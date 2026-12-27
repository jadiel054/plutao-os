/**
 * Sanitizador central de histórico (Fatia C / R9; Fatia D unificou no
 * humanizador de atividade): mensagem antiga do assistente gravada
 * antes dos scrubs (JSON cru da tool computer, URL longa, termo
 * interno) nunca renderiza crua de novo — em nenhuma tela. Aplicado
 * na ESCRITA (persistChatMessages) e na LEITURA (rotas de mensagens),
 * sem tocar mensagem do usuário. Um lugar só, todas as superfícies.
 *
 * Restos pós-Fatia E: a evidência da Wikipedia chegava como JSON cru
 * no histórico da sala por dois caminhos que o humanizador não cobre:
 * (1) conteúdo em formato de evidência sem chave interna conhecida
 * ({title,url,extract}, [{...}], ```json {...}```, {evidence:{...}});
 * (2) metadata.steps[].toolCall.fullOutput/summaryOutput, que a rota
 * de mensagens devolvia crua e a sala renderizava na timeline.
 * Aqui os dois viram prosa; JSON legítimo de conteúdo (exemplo de
 * código pedido pelo usuário, sem cara de evidência) é preservado.
 */
import { humanizeActivityText } from "./humanizeActivity";
import { shortUrlForDisplay } from "./shortUrl";

const EVIDENCE_TEXT_KEYS = ["extract", "snippet", "summary", "text", "content", "description"];
const EVIDENCE_TITLE_KEYS = ["pageTitle", "title", "name"];
const EVIDENCE_URL_KEYS = ["pageUrl", "url", "sourceUrl", "link"];

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function firstString(rec: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const v = rec[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

/**
 * Objeto com cara de evidência/resultado de ferramenta (página lida,
 * busca, snapshot) — não um exemplo de JSON do conteúdo. Exige
 * combinação: título+url, url+texto, chave evidence/observation/
 * snapshot, ou status de ação do computador.
 */
function isEvidenceRecord(rec: Record<string, unknown>): boolean {
  const keys = Object.keys(rec);
  if (keys.some((k) => ["evidence", "observation", "snapshot", "snapshotText"].includes(k))) {
    return true;
  }
  const title = firstString(rec, EVIDENCE_TITLE_KEYS);
  const url = firstString(rec, EVIDENCE_URL_KEYS);
  const text = firstString(rec, EVIDENCE_TEXT_KEYS);
  if (title && url) return true;
  if (url && text) return true;
  if (typeof rec.status === "string" && (url || title)) return true;
  return false;
}

/** Evidência estruturada -> prosa com o dado real (título/texto/host). */
function evidenceToProse(value: unknown): string | null {
  if (Array.isArray(value)) {
    const parts = value
      .map((item) => evidenceToProse(item))
      .filter((part): part is string => Boolean(part));
    const allEvidence =
      value.length > 0 &&
      value.every((item) => {
        const rec = asRecord(item);
        return rec !== null && isEvidenceRecord(rec);
      });
    return allEvidence && parts.length > 0 ? parts.join("\n") : null;
  }
  const rec = asRecord(value);
  if (!rec) return null;
  // {evidence: {...}|[...]} / {observation: ...}: desembrulha.
  for (const wrapperKey of ["evidence", "observation", "result", "data"]) {
    const inner = rec[wrapperKey];
    if (inner && typeof inner === "object") {
      const prose = evidenceToProse(inner);
      if (prose) return prose;
      if (wrapperKey === "evidence" || wrapperKey === "observation") {
        return "Registrei o resultado da ação. Veja os detalhes na aba Execução.";
      }
    }
  }
  if (!isEvidenceRecord(rec)) return null;
  const title = firstString(rec, EVIDENCE_TITLE_KEYS);
  const url = firstString(rec, EVIDENCE_URL_KEYS);
  const text = firstString(rec, EVIDENCE_TEXT_KEYS);
  const where = title
    ? url
      ? `${title} (${shortUrlForDisplay(url)})`
      : title
    : url
      ? shortUrlForDisplay(url)
      : null;
  if (text) {
    const cleanText = humanizeActivityText(text.slice(0, 1200));
    return where ? `${where}: ${cleanText}` : cleanText;
  }
  if (where) return `Abri ${where}. Veja na aba Computador.`;
  return "Registrei o resultado da ação. Veja os detalhes na aba Execução.";
}

/** Fim (exclusivo) do JSON que começa em `start`, respeitando strings. */
function jsonChunkEnd(text: string, start: number): number {
  const open = text[start];
  const close = open === "{" ? "}" : "]";
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") escaped = true;
    else if (ch === '"') inString = !inString;
    else if (!inString && ch === open) depth++;
    else if (!inString && ch === close) {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/**
 * Remove JSON de evidência embutido (objeto, array ou bloco cercado),
 * preservando o resto da prosa e JSON legítimo sem cara de evidência.
 */
export function scrubEvidenceJson(text: string): string {
  if (!text) return text;
  // Bloco cercado ```json ... ``` de evidência vira prosa; código
  // legítimo cercado fica como está.
  let out = text.replace(/```(?:json)?\s*([\s\S]*?)```/gi, (whole, inner: string) => {
    try {
      const prose = evidenceToProse(JSON.parse(inner.trim()) as unknown);
      return prose ?? whole;
    } catch {
      return whole;
    }
  });
  for (let guard = 0; guard < 8; guard++) {
    const startObj = out.indexOf("{");
    const startArr = out.indexOf("[");
    const start =
      startObj < 0 ? startArr : startArr < 0 ? startObj : Math.min(startObj, startArr);
    if (start < 0) break;
    const end = jsonChunkEnd(out, start);
    if (end < 0) break;
    let prose: string | null = null;
    try {
      prose = evidenceToProse(JSON.parse(out.slice(start, end)) as unknown);
    } catch {
      prose = null;
    }
    if (prose === null) {
      // Não é evidência: preserva este trecho e segue depois dele.
      const rest = scrubEvidenceJson(out.slice(end));
      return out.slice(0, end) + rest;
    }
    out = `${out.slice(0, start)}${prose}${out.slice(end)}`;
  }
  return out;
}

export function sanitizeAssistantHistoryContent(content: string): string {
  if (!content.trim()) return content;
  const out = humanizeActivityText(scrubEvidenceJson(content));
  return out || "Registrei o resultado da ação. Veja os detalhes na aba Execução.";
}

/** Chaves de exibição cujo texto vai para a tela (timeline/steps/trace). */
const DISPLAY_STRING_KEYS = new Set([
  "fullOutput",
  "summaryOutput",
  "fullInput",
  "summaryInput",
  "output",
  "detail",
  "preview",
  "evidence",
  "observation",
  "text",
  "summary",
  "objective",
  "reason",
  "error",
]);

/** Identidade/estado que o cliente usa para reconstruir cards: intacto. */
const PRESERVE_KEYS = new Set([
  "id",
  "gateId",
  "runId",
  "conversationId",
  "botId",
  "clientMessageId",
  "status",
  "provider",
  // Identidade honesta do turno (trace.modelIdentity, Frente B):
  // quem respondeu + primária tentada sobrevivem ao reload.
  "answeredModel",
  "primaryProvider",
  "primaryModel",
  "usedFallback",
  "capability",
  "kind",
  "type",
  "role",
  "origin",
  "platform",
  "createdAt",
  "expiresAt",
  "durationMs",
  "index",
]);

/**
 * Dump de provedor/modelo: chave interna em qualquer profundidade da
 * metadata — sai do que vai para o cliente, nunca vira texto na tela.
 */
const INTERNAL_DUMP_KEYS = new Set([
  "model",
  "org",
  "organization",
  "modelId",
  "orgId",
  "providerId",
]);

function sanitizeMetadataValue(value: unknown, key: string | null, depth: number): unknown {
  if (depth > 8) return value;
  if (typeof value === "string") {
    if (key && PRESERVE_KEYS.has(key)) return value;
    const trimmed = value.trim();
    // String que É JSON (evidência/tool) nunca sai crua, em qualquer chave.
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      return sanitizeAssistantHistoryContent(value);
    }
    if (key && DISPLAY_STRING_KEYS.has(key)) {
      return sanitizeAssistantHistoryContent(value);
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeMetadataValue(item, key, depth + 1));
  }
  const rec = asRecord(value);
  if (rec) {
    // Objeto de evidência inteiro dentro da metadata vira prosa.
    if (key && DISPLAY_STRING_KEYS.has(key) && isEvidenceRecord(rec)) {
      return evidenceToProse(rec) ?? value;
    }
    return Object.fromEntries(
      Object.entries(rec)
        .filter(([k]) => !INTERNAL_DUMP_KEYS.has(k))
        .map(([k, v]) => [k, sanitizeMetadataValue(v, k, depth + 1)])
    );
  }
  return value;
}

/**
 * Metadata de mensagem pronta para sair do servidor (escrita e
 * leitura): steps/trace exibíveis humanizados, identidade preservada
 * para o card de gate continuar reconstruível no reload.
 */
export function sanitizeMessageMetadata<T>(metadata: T): T {
  if (!metadata || typeof metadata !== "object") return metadata;
  return sanitizeMetadataValue(metadata, null, 0) as T;
}

export function sanitizeHistoryMessages<
  T extends { role: string; content: string; metadata?: unknown },
>(messages: T[]): T[] {
  return messages.map((message) =>
    message.role === "assistant"
      ? {
          ...message,
          content: sanitizeAssistantHistoryContent(message.content),
          ...(message.metadata !== undefined
            ? { metadata: sanitizeMessageMetadata(message.metadata) }
            : {}),
        }
      : message
  );
}
