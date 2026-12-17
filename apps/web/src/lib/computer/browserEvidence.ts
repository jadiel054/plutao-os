/**
 * Evidência útil do navegador do bot — lógica PURA (client-safe).
 *
 * Causa diagnosticada (2026-12-16): a evidência guardava só imagem + hora
 * em memória da tela — sem URL, sem o que foi feito, sem resultado, e
 * sumia ao sair da página. Aqui a evidência é um registro estruturado:
 * página (URL sem query/hash — token não vaza), título, quem controlava,
 * ações executadas com resultado e um resumo legível. Texto digitado
 * NUNCA entra (só a contagem de caracteres): senha digitada no navegador
 * isolado não pode parar em evidência.
 */
import type { ComputerInputPayload } from "./client";
import { NAMED_KEYS } from "./browserInput";

export type BrowserActionLogEntry = {
  at: number;
  kind: string;
  detail: string;
  ok: boolean;
};

export type BrowserEvidence = {
  at: number;
  url: string | null;
  title: string | null;
  controller: "agent" | "human";
  summary: string;
  result: string | null;
  actions: BrowserActionLogEntry[];
  /** Miniatura JPEG (data URL) do quadro real, quando coube no limite. */
  thumbnail: string | null;
};

export const MAX_EVIDENCE_ACTIONS = 20;
export const MAX_THUMBNAIL_CHARS = 70_000;

/** URL para evidência/diretiva: origem + caminho, sem query nem hash. */
export function sanitizeUrlForEvidence(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return `${url.origin}${url.pathname}`;
  } catch {
    return null;
  }
}

/** Descreve uma ação executada sem registrar conteúdo digitado. */
export function describeBrowserAction(
  payload: ComputerInputPayload,
  ok: boolean,
  at: number = Date.now(),
  label?: string
): BrowserActionLogEntry {
  if (label) return { at, kind: payload.kind, detail: label, ok };
  switch (payload.kind) {
    case "navigate":
      return {
        at,
        kind: "navigate",
        detail: `abriu ${sanitizeUrlForEvidence(payload.url) ?? "URL"}`,
        ok,
      };
    case "mouse":
      return {
        at,
        kind: "mouse",
        detail:
          payload.type === "click" || payload.type === "down"
            ? `clicou em (${payload.x}, ${payload.y})`
            : `mouse ${payload.type} em (${payload.x}, ${payload.y})`,
        ok,
      };
    case "scroll":
      return {
        at,
        kind: "scroll",
        detail: `rolou a página (${Math.round(payload.deltaY)}px vertical)`,
        ok,
      };
    case "key": {
      const named = NAMED_KEYS.has(payload.text);
      return {
        at,
        kind: "key",
        detail: named
          ? `tecla ${payload.text}`
          : `digitou texto (${[...payload.text].length} caractere(s), conteúdo não registrado)`,
        ok,
      };
    }
  }
}

export function buildEvidenceSummary(input: {
  url: string | null;
  title: string | null;
  controller: "agent" | "human";
  actions: BrowserActionLogEntry[];
  result: string | null;
}): string {
  const where = input.url
    ? `Página ${input.url}${input.title ? ` (“${input.title}”)` : ""}`
    : "Página não identificada";
  const who = input.controller === "human" ? "controle com você" : "controle com o agente";
  const done = input.actions.filter((a) => a.ok);
  const failed = input.actions.filter((a) => !a.ok);
  const actionsText = done.length
    ? `Feito: ${done.map((a) => a.detail).join("; ")}.`
    : failed.length
      ? `Tentativa(s) sem concluir: ${failed.map((a) => a.detail).join("; ")}.`
      : "Nenhuma ação registrada nesta captura.";
  const failedText =
    done.length && failed.length
      ? ` Não concluiu: ${failed.map((a) => a.detail).join("; ")}.`
      : "";
  const resultText = input.result ? ` Resultado: ${input.result}` : "";
  return `${where}, ${who}. ${actionsText}${failedText}${resultText}`;
}

export function buildBrowserEvidence(input: {
  at?: number;
  url: string | null;
  title: string | null;
  controller: "agent" | "human";
  actions: BrowserActionLogEntry[];
  result?: string | null;
  thumbnail?: string | null;
}): BrowserEvidence {
  const url = sanitizeUrlForEvidence(input.url);
  const rawTitle = input.title?.trim().slice(0, 200) || null;
  // "Loading <url>" é placeholder do Chromium durante a navegação, não
  // título da página — nunca entra na evidência como se fosse.
  const title = rawTitle && /^loading\s/i.test(rawTitle) ? null : rawTitle;
  // Ações idênticas consecutivas (mesmo detalhe/resultado) viram uma só:
  // a rolagem falha aparecia duplicada na mesma captura.
  const deduped = input.actions.filter(
    (a, i) =>
      i === 0 ||
      a.detail !== input.actions[i - 1]!.detail ||
      a.ok !== input.actions[i - 1]!.ok ||
      a.kind !== input.actions[i - 1]!.kind
  );
  const actions = deduped.slice(-MAX_EVIDENCE_ACTIONS);
  const result = input.result?.trim().slice(0, 500) || null;
  // Miniatura só com base64 íntegro — truncada virava imagem quebrada.
  const thumbnail =
    input.thumbnail &&
    input.thumbnail.length <= MAX_THUMBNAIL_CHARS &&
    /^data:image\/jpeg;base64,([A-Za-z0-9+/]{4})*([A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      input.thumbnail
    ) &&
    // JPEG completo termina no marcador EOI (FF D9), mas o sufixo
    // base64 depende do alinhamento do tamanho: "/9k=" (len%3=2),
    // "/2Q==" (len%3=1) ou "/Z" (len%3=0). Exigir só "/9k=" descartava
    // 2 de cada 3 miniaturas ÍNTEGRAS — era o "sem captura" com a
    // página viva no reteste #306. Truncado no meio não termina em
    // nenhum dos três e continua recusado.
    /(?:\/9k=|\/2Q==|\/Z)$/.test(input.thumbnail)
      ? input.thumbnail
      : null;
  return {
    at: input.at ?? Date.now(),
    url,
    title,
    controller: input.controller,
    summary: buildEvidenceSummary({ url, title, controller: input.controller, actions, result }),
    result,
    actions,
    thumbnail,
  };
}

/** Validação/normalização no servidor — payload do cliente nunca é confiado. */
export function normalizeBrowserEvidence(raw: unknown): BrowserEvidence | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const actionsRaw = Array.isArray(r.actions) ? r.actions : [];
  const actions: BrowserActionLogEntry[] = [];
  for (const item of actionsRaw.slice(-MAX_EVIDENCE_ACTIONS)) {
    if (typeof item !== "object" || item === null) continue;
    const a = item as Record<string, unknown>;
    if (typeof a.detail !== "string" || !a.detail.trim()) continue;
    actions.push({
      at: typeof a.at === "number" && Number.isFinite(a.at) ? a.at : Date.now(),
      kind: typeof a.kind === "string" ? a.kind.slice(0, 32) : "action",
      detail: a.detail.trim().slice(0, 300),
      ok: a.ok === true,
    });
  }
  const evidence = buildBrowserEvidence({
    at: typeof r.at === "number" && Number.isFinite(r.at) ? r.at : Date.now(),
    url: typeof r.url === "string" ? r.url : null,
    title: typeof r.title === "string" ? r.title : null,
    controller: r.controller === "agent" ? "agent" : "human",
    actions,
    result: typeof r.result === "string" ? r.result : null,
    thumbnail: typeof r.thumbnail === "string" ? r.thumbnail : null,
  });
  // Evidência vazia (sem página, sem ação, sem resultado, sem captura)
  // é recusada — era exatamente o bug relatado.
  if (!evidence.url && evidence.actions.length === 0 && !evidence.result && !evidence.thumbnail) {
    return null;
  }
  return evidence;
}
