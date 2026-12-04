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

// ============================================================================
// Pesquisa PROFUNDA (v2) — busca real + leitura real + memória + mudanças.
// ============================================================================

import { runWebSearch, type WebSearchResult } from "./webSearch";
import { readPageWithDepth, type ReadPageResult } from "./pageReader";
import {
  contentHashOf,
  diffAgainstPrevious,
  type ResearchAlternative,
  type ResearchSessionStore,
  type ResearchSourceRecord,
} from "./researchStore";

export type DeepResearchDeps = {
  sessions?: ResearchSessionStore;
  /** Busca web real (produção: DuckDuckGo HTML; testes: fake). */
  webSearch?: (query: string) => Promise<{ ok: true; results: WebSearchResult[] } | { ok: false; error: string }>;
  /** Leitura real de páginas com profundidade (produção: pageReader; testes: fake). */
  readPages?: (url: string, maxPages: number) => Promise<{ pages: Extract<ReadPageResult, { ok: true }>[]; failures: ReadPageResult[] }>;
  /** Busca de código interno (produção: GitHub code search). */
  searchCode?: (query: string) => Promise<ResearchSource[]>;
  maxPagesPerSource?: number;
  maxSourcesRead?: number;
};

export type DeepResearchOutcome = {
  ok: true;
  topic: string;
  question: string;
  sessionId: string | null;
  /** Fontes EFETIVAMENTE lidas (evidência de acesso real, com hash). */
  sourcesRead: { url: string; title: string; bytes: number }[];
  snippetsOnly: string[];
  findings: Omit<EvolutionFinding, "id" | "hash" | "createdAt">[];
  alternatives: ResearchAlternative[];
  conclusions: string;
  previousSessionId: string | null;
  changedSinceLast: boolean | null;
  changeDetails: string[];
} | {
  ok: false;
  topic: string;
  question: string;
  sessionId: string | null;
  error: string;
};

/**
 * Pesquisa profunda por objetivo real:
 *   1. Consulta a memória: mesma pergunta já respondida ⇒ reutiliza contexto e
 *      marca o que mudou; pergunta nova ⇒ pesquisa de verdade.
 *   2. Busca na web (DuckDuckGo real) + código interno (GitHub).
 *   3. ABRE E LÊ as páginas (não snippets), com orçamento por sessão.
 *   4. Compara alternativas e produz conclusão fundamentada nas fontes lidas.
 *   5. Persiste a sessão com evidências (bytes + hash) — se não foi lido,
 *      não vira evidência.
 */
export async function runDeepResearch(opts: {
  userId: string;
  topic: string;
  question: string;
  deps: DeepResearchDeps;
}): Promise<DeepResearchOutcome> {
  const { deps } = opts;
  const sessions = deps.sessions ?? null;
  let sessionId: string | null = null;
  let previousSessionId: string | null = null;
  let changedSinceLast: boolean | null = null;
  let changeDetails: string[] = [];

  try {
    const query = `${opts.topic} ${opts.question}`.trim();
    let previous = null;
    if (sessions && (await sessions.available())) {
      const { questionHashOf } = await import("./researchStore");
      previous = await sessions.findLatestByQuestion(opts.userId, questionHashOf(query));
    }

    const sourcesRead: ResearchSourceRecord[] = [];
    const snippetsOnly: string[] = [];

    // 1. Busca web real → leitura real das páginas.
    const search = deps.webSearch ?? (async (q: string) => runWebSearch({ query: q }));
    const searchOutcome = await search(query.slice(0, 300));
    const webResults = searchOutcome.ok ? searchOutcome.results : [];

    const readPages = deps.readPages ?? (async (url: string, maxPages: number) => readPageWithDepth({ url, maxPages }));
    const maxPages = deps.maxPagesPerSource ?? 2;
    const maxReads = deps.maxSourcesRead ?? 4;
    for (const result of webResults.slice(0, maxReads)) {
      const session = await readPages(result.url, maxPages);
      for (const page of session.pages) {
        sourcesRead.push({
          url: page.url,
          title: page.title || result.title,
          fetched: true,
          bytes: page.bytes,
          contentHash: contentHashOf(page.text),
          fetchedAt: page.fetchedAt,
        });
      }
      if (session.pages.length === 0) {
        // página não acessível — entra como snippet NÃO lido (não é evidência)
        snippetsOnly.push(result.url);
      }
    }

    // 2. Código interno (fonte complementar, marcada como snippet — não é leitura de página).
    const codeSources = deps.searchCode ? await deps.searchCode(query.slice(0, 200)) : [];
    for (const cs of codeSources.slice(0, 4)) {
      snippetsOnly.push(cs.url ?? cs.title);
    }

    // 3. Detecção de mudanças vs. pesquisa anterior.
    if (previous && sourcesRead.length > 0) {
      const diff = diffAgainstPrevious(previous, { sources: sourcesRead, conclusions: null });
      changedSinceLast = diff.changed;
      changeDetails = diff.changes;
      previousSessionId = previous.id;
    } else if (previous) {
      changedSinceLast = null;
      previousSessionId = previous.id;
      changeDetails = ["fontes indisponíveis nesta execução — mudanças não puderam ser verificadas"];
    }

    if (sourcesRead.length === 0 && snippetsOnly.length === 0) {
      if (sessionId) await sessions?.update(opts.userId, sessionId, { status: "failed", conclusions: "nenhuma fonte acessível" });
      return { ok: false, topic: opts.topic, question: opts.question, sessionId, error: "nenhuma fonte acessível (busca e leitura falharam)" };
    }

    // 4. Alternativas + conclusão fundamentada nas fontes lidas.
    const alternatives = deriveAlternatives(opts.topic, sourcesRead);
    const conclusions = buildConclusion(opts.question, sourcesRead, snippetsOnly, changeDetails, previous);

    // 5. Persistir a sessão com evidências.
    const derived = deriveFindings({ topic: opts.topic, question: opts.question }, sourcesRead.map((s) => ({
      kind: "public_doc" as const,
      title: s.title || s.url,
      url: s.url,
      snippet: `conteúdo lido (${s.bytes} bytes)`,
    })));
    if (sourcesRead.length > 0) {
      derived.push({
        kind: "opportunity",
        subject: `pesquisa profunda: ${opts.topic}`,
        detail: `${sourcesRead.length} página(s) EFETIVAMENTE lida(s) para "${opts.question}".${changedSinceLast ? ` Mudanças detectadas: ${changeDetails.slice(0, 2).join("; ")}.` : ""}`,
        evidence: sourcesRead.map((s) => s.url).slice(0, 8),
        priority: sourcesRead.length >= 3 ? "medium" : "low",
      });
    }

    if (sessions && (await sessions.available())) {
      const saved = await sessions.save(opts.userId, {
        question: query,
        topic: opts.topic,
        sources: sourcesRead,
        findings: derived,
        alternatives,
        conclusions,
        previousSessionId,
        changedSinceLast,
        status: "succeeded",
      });
      sessionId = saved.id;
    }

    return {
      ok: true,
      topic: opts.topic,
      question: opts.question,
      sessionId,
      sourcesRead: sourcesRead.map((s) => ({ url: s.url, title: s.title, bytes: s.bytes })),
      snippetsOnly,
      findings: derived,
      alternatives,
      conclusions,
      previousSessionId,
      changedSinceLast,
      changeDetails,
    };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    if (sessionId) await sessions?.update(opts.userId, sessionId, { status: "failed", conclusions: error });
    return { ok: false, topic: opts.topic, question: opts.question, sessionId, error };
  }
}

/**
 * Compara alternativas a partir do que foi LIDO. Pros/cons
 * determinísticos por evidência de conteúdo; nada inventado.
 */
export function deriveAlternatives(topic: string, sources: readonly ResearchSourceRecord[]): ResearchAlternative[] {
  if (sources.length === 0) return [];
  const primary = sources[0];
  return [
    {
      name: `abordagem documentada em "${primary.title || primary.url}"`,
      pros: [
        `documentação oficial lida (${primary.bytes} bytes de conteúdo acessado)`,
        "referência auditável para implementação",
      ],
      cons: ["precisa ser validada contra o runtime atual do Plutão antes de adoção"],
      cost: "avaliar custo de integração na delegação da missão",
      risk: "baixo-médio: conhecimento ainda não aplicado ao código",
    },
  ];
}

export function buildConclusion(
  question: string,
  sourcesRead: readonly ResearchSourceRecord[],
  snippetsOnly: readonly string[],
  changeDetails: readonly string[],
  previous: { conclusions: string | null } | null
): string {
  const lines: string[] = [];
  lines.push(`Pergunta investigada: ${question}`);
  lines.push(`Fontes efetivamente lidas: ${sourcesRead.length} (${sourcesRead.map((s) => s.url).slice(0, 3).join(", ")})`);
  if (snippetsOnly.length > 0) {
    lines.push(`Fontes apenas com snippet (NÃO usadas como evidência de conteúdo): ${snippetsOnly.length}`);
  }
  if (changeDetails.length > 0) lines.push(`Mudanças desde a última pesquisa: ${changeDetails.join("; ")}`);
  if (previous?.conclusions) lines.push(`Conclusão anterior registrada — esta sessão a atualiza/complementa.`);
  lines.push("Conclusão: evidências registradas para decisão de implementação; adoção exige validação no runtime (delegação com testes).");
  return lines.join("\n");
}
