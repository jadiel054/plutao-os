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
  /**
   * Profundidade HONESTA da análise:
   *   - "full": parsing estrutural real (AST p/ TS/JS, JSON.parse p/ JSON);
   *   - "partial": extração por padrões (fallback, SQL, YAML, Kotlin/Java);
   *   - "unsupported": formato sem análise semântica (markdown, texto).
   */
  depth: "full" | "partial" | "unsupported";
  /** Técnica usada (auditoria): "ast" = árvore sintática, "regex" = padrões, "json" = parser JSON. */
  kind: "ast" | "regex" | "json" | "format";
  /** Por que a profundidade é essa (auditoria da cobertura). */
  depthNote?: string;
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
 * Analisa o CONTEÚDO de um arquivo e devolve fatos estruturais (regex).
 * Fail-safe: entrada não textual/vazia produz análise vazia (nunca exceção).
 * Para TS/JS prefira `analyzeContentDeep` (AST real do compilador TypeScript).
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

  const depth: ContentAnalysis["depth"] =
    language === "typescript" || language === "javascript"
      ? "partial"
      : language === "markdown" || language === "other"
        ? "unsupported"
        : "partial";
  return {
    summary: summarize(path, facts, source),
    facts,
    depth,
    kind: depth === "unsupported" ? "format" : "regex",
    depthNote:
      depth === "unsupported"
        ? "formato sem análise semântica (conteúdo registrado, não interpretado)"
        : language === "typescript" || language === "javascript"
          ? "extração por padrões (fallback sem AST)"
          : "extração por padrões estruturais do formato",
  };
}

// ============================================================================
// Análise PROFUNDA com AST real (compilador TypeScript) para TS/JS.
// ============================================================================

import type * as tsTypes from "typescript";

type TsModule = typeof import("typescript");

/** Extrai fatos caminhando a AST — relações semânticas reais, não regex. */
function extractFactsWithAst(ts: TsModule, sf: tsTypes.SourceFile, path: string): ContentFacts {
  const facts: ContentFacts = {
    exports: [],
    httpRoutes: [],
    dbTables: [],
    runtimeTools: [],
    flows: [],
    envUsed: [],
    providers: [],
    imports: [],
    language: detectLanguage(path),
  };

  const RUNTIME_FLOWS: readonly [RegExp, string][] = [
    [/^fetch$/, "http.fetch"],
    [/^enqueueMissionExecutionJob$/, "queue.enqueue"],
    [/^delegateTaskToBot$/, "bots.delegate"],
    [/^chatCompletion$/, "llm.completion"],
    [/^getDb$/, "db.query"],
    [/^evaluateInternalTool$/, "capability.check"],
    [/^(guardWrite)$/, "write.gate"],
  ];

  const visit = (node: tsTypes.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      facts.imports.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node)) {
      const exprText = node.expression.getText(sf).replace(/\s+/g, "");
      if (exprText === "import" && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
        facts.imports.push(node.arguments[0].text);
      } else if (exprText === "require" && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
        facts.imports.push(node.arguments[0].text);
      } else if (ts.isIdentifier(node.expression) && node.expression.text === "pgTable" && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
        facts.dbTables.push(node.arguments[0].text);
      } else {
        for (const [re, flow] of RUNTIME_FLOWS) {
          if (re.test(exprText)) {
            facts.flows.push(flow);
            break;
          }
        }
      }
    } else if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "process" && node.name.text === "env") {
      if (node.parent && ts.isPropertyAccessExpression(node.parent) && ts.isIdentifier(node.parent.name)) {
        facts.envUsed.push(node.parent.name.text);
      }
    } else if (ts.isCaseClause(node)) {
      if (ts.isStringLiteral(node.expression)) facts.runtimeTools.push(node.expression.text);
    } else if (ts.isStringLiteral(node)) {
      const m = node.text.match(/^(mistral|openai|anthropic|gemini|github|vercel|supabase|telegram|cloudflare|render|stripe)$/i);
      if (m) facts.providers.push(m[1].toLowerCase());
    }

    if (ts.canHaveModifiers(node)) {
      const modifiers = ts.getModifiers(node) ?? [];
      const isExported = modifiers.some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword);
      if (isExported) {
        if (ts.isFunctionDeclaration(node) && node.name) {
          facts.exports.push(node.name.text);
          if (/^route\.tsx?$/.test(path) && /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(node.name.text)) {
            facts.httpRoutes.push(`${node.name.text} ${path}`);
          }
        } else if (ts.isClassDeclaration(node) && node.name) {
          facts.exports.push(node.name.text);
        } else if (ts.isVariableStatement(node)) {
          for (const decl of node.declarationList.declarations) {
            if (ts.isIdentifier(decl.name)) {
              facts.exports.push(decl.name.text);
              if (/^route\.tsx?$/.test(path) && /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(decl.name.text)) {
                facts.httpRoutes.push(`${decl.name.text} ${path}`);
              }
            }
          }
        } else if ((ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isEnumDeclaration(node)) && node.name) {
          facts.exports.push(node.name.text);
        }
      }
    }
    if (ts.isExportAssignment(node)) {
      facts.exports.push("default");
    }

    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sf, visit);

  facts.exports = uniqueSorted(facts.exports, 40);
  facts.httpRoutes = uniqueSorted(facts.httpRoutes, 20);
  facts.dbTables = uniqueSorted(facts.dbTables, 40);
  facts.runtimeTools = uniqueSorted(facts.runtimeTools, 60);
  facts.flows = uniqueSorted(facts.flows, 12);
  facts.envUsed = uniqueSorted(facts.envUsed, 20);
  facts.providers = uniqueSorted(facts.providers, 12);
  facts.imports = uniqueSorted(facts.imports, 100).filter((s) => /^[@.]/.test(s) || s.startsWith("@plutao/"));
  return facts;
}

/**
 * Análise PROFUNDA: AST real do compilador TypeScript para TS/JS (depth
 * "full"), JSON.parse para JSON, fallback honesto para os demais formatos.
 * Nunca marca análise vazia como profunda: depthNote explica o que foi feito.
 */
export async function analyzeContentDeep(path: string, source: string): Promise<ContentAnalysis> {
  const language = detectLanguage(path);
  const empty = source.trim().length === 0;

  if (!empty && (language === "typescript" || language === "javascript")) {
    try {
      const ts = await import("typescript");
      const sf = ts.createSourceFile(
        path,
        source,
        ts.ScriptTarget.Latest,
        true,
        language === "typescript" ? ts.ScriptKind.TS : ts.ScriptKind.JS
      );
      const parseDiagnostics = ((sf as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics ?? []) as unknown[];
      const facts = extractFactsWithAst(ts, sf, path);
      const depth: ContentAnalysis["depth"] = parseDiagnostics.length === 0 ? "full" : "partial";
      return {
        summary: summarize(path, facts, source),
        facts,
        depth,
        kind: "ast",
        depthNote:
          depth === "full"
            ? "AST real (compilador TypeScript): exports, imports, chamadas e relações extraídos da árvore sintática"
            : `AST com ${parseDiagnostics.length} erro(s) de sintaxe — fatos extraídos parcialmente`,
      };
    } catch {
      // compilador indisponível no runtime — fallback regex honesto abaixo
    }
  }

  if (!empty && language === "json") {
    const base = analyzeContent(path, source);
    try {
      JSON.parse(source);
      return { ...base, depth: "full", kind: "json", depthNote: "JSON válido (JSON.parse) — estrutura completa interpretada" };
    } catch {
      return { ...base, depth: "partial", kind: "json", depthNote: "JSON com erro de sintaxe — conteúdo registrado sem interpretação completa" };
    }
  }

  return analyzeContent(path, source);
}
