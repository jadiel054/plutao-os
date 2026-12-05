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
  /** owner/repo do resultado de code search — habilita leitura REAL do arquivo. */
  repo?: string | null;
  path?: string | null;
  ref?: string | null;
};

export type ResearchOutcome = {
  ok: true;
  topic: string;
  sources: ResearchSource[];
  summary: string;
  findings: Omit<EvolutionFinding, "id" | "hash" | "createdAt">[];
  /** Presente na pesquisa PROFUNDA: "incomplete" = só snippets, NÃO é sucesso. */
  status?: "complete" | "incomplete";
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

  // Busca GLOBAL em código público (sem repositório fixo): como OUTROS
  // projetos resolvem o problema. O repositório do próprio Plutão é tratado
  // pelo autoconhecimento, não como limite da pesquisa.
  const codeSearch = opts.searchCode ?? (async (q: string): Promise<ResearchSource[]> => {
    const res = await githubCodeSearchWithUserId(opts.userId, {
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
 * bloqueados, sem credenciais na URL), + validação de DNS e de CADA
 * redirecionamento (safeFetch), timeout e teto de bytes DURANTE a leitura.
 */
export async function fetchPublicDoc(rawUrl: string): Promise<string | null> {
  const { safeFetchText } = await import("./safeFetch");
  const safe = await safeFetchText(rawUrl, {
    maxBytes: RESEARCH_MAX_BYTES,
    timeoutMs: RESEARCH_TIMEOUT_MS,
  });
  return safe.ok ? safe.text : null;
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
      detail: `pesquisa "${opts.outcome.topic}": ${opts.outcome.sources.length} fonte(s)${
        opts.outcome.status === "incomplete" ? " — STATUS INCOMPLETA (só snippets), NÃO é sucesso de pesquisa profunda" : ""
      }`,
    },
  ]);
  if (opts.outcome.status === "incomplete") {
    return;
  }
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
import type { ResearchSynthesizer, SynthesisSource } from "./researchSynthesis";

export type DeepResearchDeps = {
  sessions?: ResearchSessionStore;
  /** Busca web real (produção: DuckDuckGo HTML; testes: fake). */
  webSearch?: (query: string) => Promise<{ ok: true; results: WebSearchResult[] } | { ok: false; error: string }>;
  /** Leitura real de páginas com profundidade (produção: pageReader; testes: fake). */
  readPages?: (url: string, maxPages: number) => Promise<{ pages: Extract<ReadPageResult, { ok: true }>[]; failures: ReadPageResult[] }>;
  /** Busca de código (produção: GitHub code search GLOBAL em código público). */
  searchCode?: (query: string) => Promise<ResearchSource[]>;
  /**
   * Leitura REAL do conteúdo de arquivos encontrados no code search
   * (produção: GitHub Contents API raw, com autenticação e teto de bytes).
   * Só snippet NÃO é pesquisa profunda concluída.
   */
  readRepoFile?: (repo: string, path: string, ref?: string) => Promise<string | null>;
  /**
   * Síntese por MODELO DE IA (produção: modelo cloud do usuário). Ausente ou
   * falhando ⇒ síntese determinística com aviso honesto — nunca fingida.
   */
  synthesizer?: ResearchSynthesizer;
  maxPagesPerSource?: number;
  maxSourcesRead?: number;
};

export type DeepResearchOutcome = {
  ok: true;
  topic: string;
  question: string;
  sessionId: string | null;
  /** "complete" = ao menos UMA fonte efetivamente lida; "incomplete" = só snippets. */
  status: "complete" | "incomplete";
  /** Fontes EFETIVAMENTE lidas (evidência de acesso real, com hash). */
  sourcesRead: { url: string; title: string; bytes: number }[];
  snippetsOnly: string[];
  findings: Omit<EvolutionFinding, "id" | "hash" | "createdAt">[];
  alternatives: ResearchAlternative[];
  conclusions: string;
  /** "model" = análise semântica por IA; "deterministic" = extração sem modelo. */
  synthesis: "model" | "deterministic";
  synthesisNote: string | null;
  uncertainties: string[];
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
    const pageTexts = new Map<string, string>();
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
        pageTexts.set(page.url, page.text);
      }
      if (session.pages.length === 0) {
        // página não acessível — entra como snippet NÃO lido (não é evidência)
        snippetsOnly.push(result.url);
      }
    }

    // 2. Código GLOBAL (fonte complementar): após o code search, ABRE E LÊ os
    // arquivos encontrados via GitHub raw (F1). Só snippet ≠ leitura.
    const codeSources = deps.searchCode ? await deps.searchCode(query.slice(0, 200)) : [];
    for (const cs of codeSources.slice(0, 4)) {
      let read = false;
      if (deps.readRepoFile && cs.repo && cs.path) {
        try {
          const content = await deps.readRepoFile(cs.repo, cs.path, cs.ref ?? undefined);
          if (content && content.trim().length > 0) {
            const fileUrl = cs.url ?? `https://github.com/${cs.repo}/blob/${cs.ref ?? "main"}/${cs.path}`;
            sourcesRead.push({
              url: fileUrl,
              title: `${cs.repo}/${cs.path}`,
              fetched: true,
              bytes: content.length,
              contentHash: contentHashOf(content),
              fetchedAt: new Date().toISOString(),
            });
            pageTexts.set(fileUrl, content);
            read = true;
          }
        } catch {
          // leitura falhou — fonte permanece como snippet, não como evidência
        }
      }
      if (!read) {
        snippetsOnly.push(cs.url ?? cs.title);
      }
    }

    // F1 (item 6): se nenhum arquivo de código pôde ser lido, tenta ler o
    // README/docs dos repositórios achados — contexto do projeto real em vez
    // de só snippets. Sem leitura possível, a limitação fica registrada no
    // status "incomplete" e nas uncertainties (nunca sucesso disfarçado).
    if (sourcesRead.length === 0 && deps.readRepoFile) {
      const repos = [...new Set(codeSources.map((cs) => cs.repo).filter((r): r is string => Boolean(r)))];
      for (const repo of repos.slice(0, 2)) {
        for (const docPath of ["README.md", "docs/README.md"] as const) {
          try {
            const content = await deps.readRepoFile(repo, docPath, undefined);
            if (content && content.trim().length > 0) {
              const docUrl = `https://github.com/${repo}/blob/HEAD/${docPath}`;
              sourcesRead.push({
                url: docUrl,
                title: `${repo}/${docPath}`,
                fetched: true,
                bytes: content.length,
                contentHash: contentHashOf(content),
                fetchedAt: new Date().toISOString(),
              });
              pageTexts.set(docUrl, content);
              break;
            }
          } catch {
            // leitura de doc falhou — segue como limitação, não como evidência
          }
        }
        if (sourcesRead.length > 0) break;
      }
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

    // F1: só snippets (nada efetivamente lido) NUNCA é sucesso de pesquisa profunda.
    const researchStatus: "complete" | "incomplete" = sourcesRead.length > 0 ? "complete" : "incomplete";

    // 4. Síntese por MODELO quando disponível; fallback determinístico honesto.
    const synthesisSources: SynthesisSource[] = sourcesRead
      .filter((s) => pageTexts.has(s.url))
      .map((s) => ({ url: s.url, title: s.title, text: pageTexts.get(s.url) ?? "", bytes: s.bytes }));
    let alternatives: ResearchAlternative[];
    let conclusions: string;
    let synthesis: "model" | "deterministic" = "deterministic";
    let synthesisNote: string | null = null;
    let uncertainties: string[] = [];
    let modelFindings: { subject: string; detail: string; kind?: "opportunity" | "limitation" | "risk" | "incomplete"; priority?: "low" | "medium" | "high" }[] = [];

    if (synthesisSources.length > 0 && deps.synthesizer) {
      const modelResult = await deps.synthesizer({
        topic: opts.topic,
        question: opts.question,
        sources: synthesisSources,
        changeDetails,
      });
      if (modelResult.ok) {
        synthesis = "model";
        alternatives = modelResult.synthesis.alternatives.length > 0
          ? modelResult.synthesis.alternatives
          : deriveAlternatives(opts.topic, sourcesRead);
        conclusions = modelResult.synthesis.conclusions;
        uncertainties = modelResult.synthesis.uncertainties;
        modelFindings = modelResult.synthesis.findings;
        synthesisNote = `síntese por modelo de IA (${modelResult.model}) sobre ${synthesisSources.length} fonte(s) lida(s)`;
      } else {
        alternatives = deriveAlternatives(opts.topic, sourcesRead);
        conclusions = buildConclusion(opts.question, sourcesRead, snippetsOnly, changeDetails, previous, modelResult.reason);
        synthesisNote = `síntese por modelo de IA NÃO realizada: ${modelResult.reason} — conclusão DETERMINÍSTICA (extração de conteúdo), não análise semântica`;
        uncertainties = ["análise semântica por IA indisponível nesta execução — recomendação sujeita a re-síntese quando o modelo estiver disponível"];
      }
    } else {
      alternatives = deriveAlternatives(opts.topic, sourcesRead);
      conclusions = buildConclusion(opts.question, sourcesRead, snippetsOnly, changeDetails, previous, null);
      synthesisNote = deps.synthesizer
        ? null
        : "síntese determinística: nenhum sintetizador por modelo configurado nesta execução";
    }
    if (researchStatus === "incomplete") {
      conclusions = `[PESQUISA INCOMPLETA — apenas snippets, nenhum arquivo/página efetivamente lido] ${conclusions}`;
      uncertainties = [...new Set([...uncertainties, "nenhuma fonte foi efetivamente lida nesta execução — conclusões baseadas apenas em snippets, não são pesquisa profunda"])];
    }

    // 5. Persistir a sessão com evidências.
    const derived = deriveFindings({ topic: opts.topic, question: opts.question }, sourcesRead.map((s) => ({
      kind: "public_doc" as const,
      title: s.title || s.url,
      url: s.url,
      snippet: `conteúdo lido (${s.bytes} bytes)`,
    })));
    for (const mf of modelFindings) {
      derived.push({
        kind: mf.kind === "risk" ? "limitation" : (mf.kind ?? "opportunity"),
        subject: mf.subject.slice(0, 200),
        detail: mf.detail.slice(0, 1000),
        evidence: synthesisSources.slice(0, 3).map((s) => s.url),
        priority: mf.priority ?? "medium",
        origin: "external_research",
      });
    }
    if (sourcesRead.length > 0) {
      derived.push({
        kind: researchStatus === "incomplete" ? "incomplete" : "opportunity",
        subject: `pesquisa profunda: ${opts.topic}`,
        detail: `${sourcesRead.length} página(s) EFETIVAMENTE lida(s) para "${opts.question}".${researchStatus === "incomplete" ? " PESQUISA INCOMPLETA (só snippets além destas) — NÃO é sucesso de pesquisa profunda." : ""}${changedSinceLast ? ` Mudanças detectadas: ${changeDetails.slice(0, 2).join("; ")}.` : ""}`,
        evidence: sourcesRead.map((s) => s.url).slice(0, 8),
        priority: sourcesRead.length >= 3 ? "medium" : "low",
        origin: "external_research",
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
        status: researchStatus === "complete" ? "succeeded" : "incomplete",
      });
      sessionId = saved.id;
    }

    return {
      ok: true,
      topic: opts.topic,
      question: opts.question,
      sessionId,
      status: researchStatus,
      sourcesRead: sourcesRead.map((s) => ({ url: s.url, title: s.title, bytes: s.bytes })),
      snippetsOnly,
      findings: derived,
      alternatives,
      conclusions,
      synthesis,
      synthesisNote,
      uncertainties,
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
 * Compara alternativas a partir do que foi LIDO — UMA por fonte principal
 * (até 3), com evidência de acesso real. Pros/cons determinísticos; nada
 * inventado. Com modelo disponível, a síntese do modelo substitui esta base.
 */
export function deriveAlternatives(topic: string, sources: readonly ResearchSourceRecord[]): ResearchAlternative[] {
  return sources.slice(0, 3).map((source, index) => ({
    name: `abordagem documentada em "${source.title || source.url}"`,
    pros: [
      `conteúdo efetivamente lido (${source.bytes} bytes acessados em ${source.url})`,
      "referência auditável para implementação",
    ],
    cons: [
      index === 0
        ? "precisa ser validada contra o runtime atual do Plutão antes de adoção"
        : `alternativa concorrente à "${sources[0].title || sources[0].url}" — comparar custo de adoção e compatibilidade`,
    ],
    cost: "avaliar custo de integração na delegação da missão",
    risk: "baixo-médio: conhecimento ainda não aplicado ao código",
  }));
}

export function buildConclusion(
  question: string,
  sourcesRead: readonly ResearchSourceRecord[],
  snippetsOnly: readonly string[],
  changeDetails: readonly string[],
  previous: { conclusions: string | null } | null,
  modelUnavailableReason: string | null = null
): string {
  const lines: string[] = [];
  if (modelUnavailableReason) {
    lines.push(`AVISO: síntese por modelo de IA indisponível (${modelUnavailableReason}) — esta conclusão é DETERMINÍSTICA (extração de conteúdo), NÃO análise semântica.`);
  }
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
