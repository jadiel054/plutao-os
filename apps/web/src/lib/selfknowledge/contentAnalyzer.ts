/**
 * Análise de CONTEÚDO de arquivos do repositório — determinística e sem
 * heurística de nome: o que é registrado aqui foi EXTRAÍDO do texto real
 * (exports, rotas, tabelas do schema, tools do runtime, fluxos de rede,
 * dependências). Conteúdo externo/não confiável NUNCA entra como instrução —
 * aqui só entram fatos estruturais do código do próprio Plutão.
 */

export type ContentFacts = {
  /** Exportações nomeadas + default. */
  exports: string[];
  /** Rotas HTTP declaradas (método + caminho) em route.ts / server. */
  httpRoutes: string[];
  /** Tabelas declaradas (pgTable "nome"). */
  dbTables: string[];
  /** Tools do runtime despachadas (case "tool.name"). */
  runtimeTools: string[];
  /** Chamadas de rede/fluxo relevantes: fetch, enqueue, delegate, connector. */
  flows: string[];
  /** Variáveis de ambiente usadas (contratos de configuração). */
  envUsed: string[];
  /** Provedores de IA/infra referenciados. */
  providers: string[];
  /** Imports resolvidos (relações). */
  imports: string[];
  /** Linguagem/tipo principal. */
  language: "typescript" | "javascript" | "sql" | "json" | "yaml" | "java" | "kotlin" | "markdown" | "other";
};

export type ContentAnalysis = {
  summary: string;
  facts: ContentFacts;
};

const BINARY_EXT = /\.(png|jpe?g|gif|webp|ico|svg|woff2?|ttf|eot|otf|mp4|mp3|zip|gz|tgz|jar|apk|so|dylib|dll|exe|bin|pdf)$/i;

export function isAnalyzablePath(path: string): boolean {
  if (BINARY_EXT.test(path)) return false;
  if (/(^|\/)(node_modules|\.next|dist|build|\.git|\.turbo|coverage)\//.test(path)) return false;
  if (/(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml)$/.test(path)) return false;
  if (/\.min\.(js|css)$/.test(path)) return false;
  return true;
}

function detectLanguage(path: string): ContentFacts["language"] {
  if (/\.(ts|tsx)$/.test(path)) return "typescript";
  if (/\.(js|jsx|mjs|cjs)$/.test(path)) return "javascript";
  if (/\.sql$/.test(path)) return "sql";
  if (/\.json$/.test(path)) return "json";
  if (/\.(ya?ml)$/.test(path)) return "yaml";
  if (/\.java$/.test(path)) return "java";
  if (/\.(kt|kts)$/.test(path)) return "kotlin";
  if (/\.md$/.test(path)) return "markdown";
  return "other";
}

function uniqueSorted(values: Iterable<string>, limit: number): string[] {
  return [...new Set(values)].sort().slice(0, limit);
}

function matchAll(source: string, re: RegExp, group = 1, limit = 200): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(re)) {
    if (m[group]) out.push(String(m[group]));
    if (out.length >= limit) break;
  }
  return out;
}

/** Extrai imports relativos/alias (mesma semântica do repoScanner). */
function extractImports(source: string): string[] {
  return matchAll(
    source,
    /(?:^|[\s;])(?:from\s+|import\s*\(\s*|import\s+)["']([@.][^"']+)["']/g,
    1
  );
}

/** Sumariza de forma determinística a partir dos FATOS extraídos (não de palpite). */
function summarize(path: string, facts: ContentFacts, source: string): string {
  const parts: string[] = [];
  parts.push(`${path} (${facts.language})`);
  if (facts.httpRoutes.length > 0) parts.push(`rotas: ${facts.httpRoutes.join(", ")}`);
  if (facts.dbTables.length > 0) parts.push(`tabelas: ${facts.dbTables.join(", ")}`);
  if (facts.runtimeTools.length > 0) parts.push(`tools: ${facts.runtimeTools.join(", ")}`);
  if (facts.exports.length > 0) parts.push(`exports: ${facts.exports.slice(0, 8).join(", ")}${facts.exports.length > 8 ? "…" : ""}`);
  if (facts.flows.length > 0) parts.push(`fluxos: ${uniqueSorted(facts.flows, 6).join(", ")}`);
  if (facts.providers.length > 0) parts.push(`providers: ${facts.providers.join(", ")}`);
  if (facts.envUsed.length > 0) parts.push(`env: ${facts.envUsed.slice(0, 6).join(", ")}`);
  if (facts.imports.length > 0) parts.push(`${facts.imports.length} import(s) mapeados`);
  if (parts.length === 1 && source.trim().length === 0) parts.push("arquivo vazio");
  return parts.join(" | ");
}

/**
 * Analisa o CONTEÚDO de um arquivo e devolve fatos estruturais.
 * Fail-safe: entrada não textual/vazia produz análise vazia (nunca exceção).
 */
export function analyzeContent(path: string, source: string): ContentAnalysis {
  const language = detectLanguage(path);
  const facts: ContentFacts = {
    exports: [],
    httpRoutes: [],
    dbTables: [],
    runtimeTools: [],
    flows: [],
    envUsed: [],
    providers: [],
    imports: [],
    language,
  };

  if (language === "typescript" || language === "javascript") {
    facts.exports = uniqueSorted(
      [
        ...matchAll(source, /export\s+(?:async\s+)?function\s+([A-Za-z0-9_$]+)/g),
        ...matchAll(source, /export\s+(?:const|let|var)\s+([A-Za-z0-9_$]+)/g),
        ...matchAll(source, /export\s+(?:abstract\s+)?class\s+([A-Za-z0-9_$]+)/g),
        ...matchAll(source, /export\s+(?:type|interface|enum)\s+([A-Za-z0-9_$]+)/g),
        ...matchAll(source, /export\s+default\s+(?:async\s+)?function\s+([A-Za-z0-9_$]+)/g),
      ],
      40
    );
    // Next.js App Router: export async function GET/POST/... em route.ts
    const methods = matchAll(source, /export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g);
    facts.httpRoutes = uniqueSorted(methods.map((m) => `${m} ${path}`), 20);
    facts.dbTables = uniqueSorted(matchAll(source, /pgTable\(\s*["'`]([\w.]+)["'`]/g), 40);
    facts.runtimeTools = uniqueSorted(matchAll(source, /case\s+"([\w.]+)"\s*:/g), 60);
    const flows: string[] = [];
    if (/\bfetch\(/.test(source)) flows.push("http.fetch");
    if (/enqueueMissionExecutionJob|runtimeJobs/.test(source)) flows.push("queue.enqueue");
    if (/delegateTaskToBot|bots\.delegate/.test(source)) flows.push("bots.delegate");
    if (/chatCompletion|resolveUserCloudModelConfig/.test(source)) flows.push("llm.completion");
    if (/guardWrite|writeGate/.test(source)) flows.push("write.gate");
    if (/evaluateInternalTool|capabilityBlockReason|evaluateCapability/.test(source)) flows.push("capability.check");
    if (/getDb\(\)/.test(source)) flows.push("db.query");
    if (/cookies\(|headers\(\)/.test(source)) flows.push("auth.context");
    facts.flows = uniqueSorted(flows, 12);
    facts.envUsed = uniqueSorted(matchAll(source, /process\.env\.([A-Z0-9_]+)/g), 20);
    facts.providers = uniqueSorted(
      [
        ...matchAll(source, /["'`](mistral|openai|anthropic|gemini|github|vercel|supabase|telegram|cloudflare|render|stripe)["'`]/gi, 1),
        ...matchAll(source, /@plutao\/(db|domain)/g, 1).map((m) => `@plutao/${m}`),
      ].map((p) => p.toLowerCase()),
      12
    );
    facts.imports = extractImports(source);
  } else if (language === "sql") {
    facts.dbTables = uniqueSorted(matchAll(source, /CREATE TABLE IF NOT EXISTS "([\w.]+)"/g), 40);
    facts.flows = uniqueSorted(
      [
        /CREATE UNIQUE INDEX/i.test(source) ? "constraint.unique" : "",
        /REFERENCES/i.test(source) ? "constraint.fk" : "",
        /TRIGGER/i.test(source) ? "trigger" : "",
      ].filter(Boolean),
      6
    );
  } else if (language === "yaml") {
    facts.flows = uniqueSorted(
      [
        /schedule:/.test(source) ? "cron.schedule" : "",
        /workflow_dispatch/.test(source) ? "ci.manual" : "",
        /secrets\.[A-Z_]+/.test(source) ? "ci.secrets" : "",
      ].filter(Boolean),
      6
    );
    facts.envUsed = uniqueSorted(matchAll(source, /secrets\.([A-Z0-9_]+)/g), 10);
  } else if (language === "java" || language === "kotlin") {
    facts.exports = uniqueSorted(matchAll(source, /(?:public|internal)\s+(?:final\s+)?class\s+([A-Za-z0-9_$]+)/g), 20);
    facts.flows = uniqueSorted(
      [
        /Permission|permission/.test(source) ? "android.permission" : "",
        /Notification/.test(source) ? "android.notification" : "",
        /MediaProjection/.test(source) ? "android.mediaprojection" : "",
      ].filter(Boolean),
      6
    );
  }

  return { summary: summarize(path, facts, source), facts };
}
