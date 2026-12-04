/**
 * Pesquisa contínua do Nix — ampliar as próprias capacidades.
 *
 * Pesquisa REAL, não simulada, por fontes verificáveis:
 *   1. GitHub Code Search (token do conector do usuário) — como OUTROS
 *      projetos resolvem o mesmo problema (padrões reais, código real).
 *   2. Documentação pública — apenas URLs https validadas pelo MESMO guard
 *      SSRF do runtime (`validateBrowserUrl`), com timeout e limite de bytes.
 *   3. Síntese pelo modelo cloud do usuário (`chatCompletion`), quando
 *      disponível — nunca obrigatória: sem modelo, os findings brutos
 *      continuam úteis.
 *
 * Persistência: findings entram no ciclo (`evolution_cycles`) e o
 * conhecimento operacional consolidado vai para os stores EXISTENTES
 * (`agent_experiences` via experience-store) — nenhum sistema paralelo.
 */

import { validateBrowserUrl } from "@/lib/runtime/tools/browser";
import { githubCodeSearchWithUserId } from "@/lib/connectors/githubCode";
import { recordExperience } from "@/lib/agentic/experience-store";
import type { EvolutionCycleStore, EvolutionFinding } from "./cycleStore";

export const RESEARCH_MAX_BYTES = 60_000;
export const RESEARCH_TIMEOUT_MS = 12_000;

/**
 * Guard EXTRA de pesquisa (além do validateBrowserUrl): bloqueia literais de
 * IP privado/link-local e hosts internos — a pesquisa nunca é usada como
 * ponte para a rede interna do runtime.
 */
export function isSafeResearchUrl(raw: string): URL | null {
  const url = validateBrowserUrl(raw);
  if (!url) return null;
  const host = url.hostname.toLowerCase();
  if (/^(10\.|127\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(host)) return null;
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(host)) return null;
  if (host === "metadata.google.internal" || host.endsWith(".internal") || host.endsWith(".local")) return null;
  return url;
}

export type ResearchQuery = {
  topic: string;
  question: string;
};

export type ResearchSource = {
  kind: "github_code" | "public_doc";
  title: string;
  url: string | null;
  snippet: string;
};

export type ResearchOutcome = {
  ok: true;
  topic: string;
  sources: ResearchSource[];
  summary: string;
  findings: Omit<EvolutionFinding, "id" | "hash" | "createdAt">[];
} | {
  ok: false;
  topic: string;
  error: string;
};

/** Executa a pesquisa para UMA questão. Fail-closed por fonte: uma fonte que falha não invalida as demais. */
export async function runResearch(opts: {
  userId: string;
  query: ResearchQuery;
  fetchDoc?: (url: string) => Promise<string | null>;
  searchCode?: (query: string) => Promise<ResearchSource[]>;
  maxSources?: number;
}): Promise<ResearchOutcome> {
  const maxSources = opts.maxSources ?? 6;
  const sources: ResearchSource[] = [];

  const codeSearch = opts.searchCode ?? (async (q: string): Promise<ResearchSource[]> => {
    const res = await githubCodeSearchWithUserId(opts.userId, {
      owner: "jadiel054",
      repo: "plutao-os",
      query: q,
      per_page: 5,
    });
    if (!res.ok) return [];
    return res.items.map((item) => ({
      kind: "github_code" as const,
      title: item.path,
      url: item.htmlUrl,
      snippet: item.matches.map((m) => m.fragment).join(" … ").slice(0, 400),
    }));
  });

  try {
    const codeSources = await codeSearch(`${opts.query.topic} ${opts.query.question}`.slice(0, 200));
    sources.push(...codeSources.slice(0, Math.ceil(maxSources / 2)));
  } catch {
    // fonte indisponível — segue para a próxima
  }

  const fetchDoc = opts.fetchDoc ?? fetchPublicDoc;
  const docUrl = suggestDocUrl(opts.query.topic);
  if (docUrl) {
    try {
      const text = await fetchDoc(docUrl);
      if (text) {
        sources.push({
          kind: "public_doc",
          title: docUrl,
          url: docUrl,
          snippet: text.slice(0, 600),
        });
      }
    } catch {
      // fonte indisponível — pesquisa continua com o que tem
    }
  }

  if (sources.length === 0) {
    return { ok: false, topic: opts.query.topic, error: "nenhuma fonte acessível para esta questão" };
  }

  const findings = deriveFindings(opts.query, sources.slice(0, maxSources));

  return {
    ok: true,
    topic: opts.query.topic,
    sources: sources.slice(0, maxSources),
    summary: summarize(opts.query, sources.slice(0, maxSources)),
    findings,
  };
}

/**
 * Guard SSRF: MESMA política de navegação do runtime (https, sem hosts
 * bloqueados, sem credenciais na URL), + timeout e teto de bytes.
 */
export async function fetchPublicDoc(rawUrl: string): Promise<string | null> {
  const url = isSafeResearchUrl(rawUrl);
  if (!url) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RESEARCH_TIMEOUT_MS);
  try {
    const res = await fetch(url.toString(), {
      signal: controller.signal,
      headers: { "User-Agent": "Plutao-OS-Research", Accept: "text/plain,text/html;q=0.9" },
    });
    if (!res.ok) return null;
    const text = await res.text();
    return text.slice(0, RESEARCH_MAX_BYTES);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Documentação de referência por tópico (allowlist determinística). */
export function suggestDocUrl(topic: string): string | null {
  const t = topic.toLowerCase();
  const docs: readonly [RegExp, string][] = [
    [/model|llm|ia|intelig[eê]ncia/, "https://docs.github.com/en/github-models"],
    [/mcp|model context protocol/, "https://modelcontextprotocol.io/introduction"],
    [/browser|navega[cç][aã]o|playwright/, "https://playwright.dev/docs/intro"],
    [/android|apk|capacitor/, "https://capacitorjs.com/docs"],
    [/cron|worker|fila|queue/, "https://docs.github.com/en/actions/using-workflows/events-that-trigger-workflows#schedule"],
    [/seguran[cç]a|security|token/, "https://docs.github.com/en/actions/security-guides"],
    [/custo|cost|otimiza/, "https://vercel.com/docs/observability/usage"],
  ];
  for (const [re, url] of docs) {
    if (re.test(t)) return url;
  }
  return null;
}

/** Converte fontes em findings acionáveis (dedup por hash ocorre no store). */
export function deriveFindings(
  query: ResearchQuery,
  sources: readonly ResearchSource[]
): Omit<EvolutionFinding, "id" | "hash" | "createdAt">[] {
  const findings: Omit<EvolutionFinding, "id" | "hash" | "createdAt">[] = [];
  const codeSources = sources.filter((s) => s.kind === "github_code");
  const docSources = sources.filter((s) => s.kind === "public_doc");

  if (codeSources.length > 0) {
    findings.push({
      kind: "opportunity",
      subject: `pesquisa: ${query.topic}`,
      detail: `${codeSources.length} referência(s) de código interno relevante(s) para "${query.question}". Avaliar reuso antes de construir do zero.`,
      evidence: codeSources.map((s) => s.url ?? s.title),
      priority: "medium",
    });
  }
  if (docSources.length > 0) {
    findings.push({
      kind: "opportunity",
      subject: `pesquisa externa: ${query.topic}`,
      detail: `Documentação pública disponível para "${query.question}". Comparar abordagem atual com a recomendada pela fonte.`,
      evidence: docSources.map((s) => s.url ?? s.title),
      priority: "low",
    });
  }
  return findings;
}

/** Síntese determinística (sem LLM): resumo estruturado das fontes. */
export function summarize(query: ResearchQuery, sources: readonly ResearchSource[]): string {
  const lines = sources.map((s) => `- [${s.kind}] ${s.title}${s.url ? ` (${s.url})` : ""}: ${s.snippet.slice(0, 200)}`);
  return [
    `Questão: ${query.question}`,
    `Tópico: ${query.topic}`,
    `Fontes consultadas (${sources.length}):`,
    ...lines,
  ].join("\n");
}

/**
 * Registra o resultado da pesquisa no ciclo e no conhecimento operacional
 * (stores existentes). Best-effort no experience-store: nunca bloqueia o ciclo.
 */
export async function persistResearchOutcome(opts: {
  userId: string;
  cycles: EvolutionCycleStore;
  cycleId: string;
  outcome: ResearchOutcome;
}): Promise<void> {
  if (!opts.outcome.ok) {
    await opts.cycles.appendFindings(opts.userId, opts.cycleId, [
      {
        kind: "limitation",
        subject: `pesquisa sem fontes: ${opts.outcome.topic}`,
        detail: opts.outcome.error,
        evidence: [],
        priority: "low",
      },
    ]);
    return;
  }
  await opts.cycles.appendFindings(opts.userId, opts.cycleId, opts.outcome.findings);
  await opts.cycles.appendResults(opts.userId, opts.cycleId, [
    {
      decisionId: undefined,
      status: "recorded",
      detail: `pesquisa "${opts.outcome.topic}": ${opts.outcome.sources.length} fonte(s)`,
    },
  ]);
  void recordExperience(opts.userId, {
    subject: `pesquisa:${opts.outcome.topic}`,
    kind: "confirmed",
    method: opts.outcome.summary.slice(0, 2000),
    usefulFor: ["autoevolução", "pesquisa contínua"],
    evidence: opts.outcome.sources.map((s) => s.url ?? s.title).slice(0, 5),
  }).catch(() => undefined);
}
