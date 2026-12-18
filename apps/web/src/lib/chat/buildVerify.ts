/**
 * F7 do teste de fogo — verificação do código GERADO na criação pelo chat.
 *
 * Diagnóstico (2026-12-18): executar testes do sistema gerado não tem onde
 * rodar em produção — a tool `process` é recusada fail-closed no serverless
 * (exige flag + storage local com diretório real) e executar código não
 * confiável dentro do processo do servidor seria inaceitável. Actions
 * sandbox exigiria workflow novo + despacho com o código do usuário, fora
 * desta fatia.
 *
 * O que esta fatia faz de verdade, sem fingir:
 *  1. Verificação determinística dos arquivos gerados, SEM executar código:
 *     sintaxe JS (compilação apenas, via vm.Script — nunca roda), JSON
 *     válido, referências locais do HTML existindo no conjunto, script
 *     inline do HTML compilando e CSS com chaves balanceadas.
 *  2. Falha volta ao modelo no mesmo fluxo para corrigir (buildRunner).
 *  3. Com deploy, a URL real é conferida por fetch (status + conteúdo) —
 *     o build da Vercel + essa conferência são declarados como o teste de
 *     integração, não como "testes executados".
 */

import { Script } from "node:vm";

export type GeneratedFile = { path: string; content: string };

export type VerifyFailure = { path: string; problem: string };

export type VerifyReport = {
  checked: number;
  failures: VerifyFailure[];
  /** Arquivos sem verificação possível aqui (ex.: TypeScript) — declarados. */
  skipped: string[];
};

const MAX_CHECK_CHARS = 400_000;

/**
 * Sintaxe JS por compilação apenas (nunca executa). Módulos ESM: import/
 * export são neutralizados só para a checagem de sintaxe do restante —
 * erro real de sintaxe continua aparecendo.
 */
export function checkJsSyntax(code: string): string | null {
  try {
    new Script(code);
    return null;
  } catch (first) {
    const neutralized = code
      .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']*["'];?/gm, "")
      .replace(/^\s*import\s+["'][^"']*["'];?/gm, "")
      .replace(/^\s*export\s+default\s+/gm, "const __default__ = ")
      .replace(/^\s*export\s+(?=(const|let|var|function|class|async)\b)/gm, "")
      .replace(/^\s*export\s*\{[^}]*\};?/gm, "");
    if (neutralized === code) {
      return first instanceof Error ? first.message : "erro de sintaxe";
    }
    try {
      new Script(neutralized);
      return null;
    } catch (second) {
      return second instanceof Error ? second.message : "erro de sintaxe";
    }
  }
}

function normalizeRef(fromPath: string, ref: string): string {
  const clean = ref.split(/[?#]/)[0].replace(/^\.\//, "").replace(/^\//, "");
  if (!fromPath.includes("/")) return clean;
  const dir = fromPath.slice(0, fromPath.lastIndexOf("/"));
  const parts = (dir + "/" + clean).split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (part === "." || part === "") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

function checkHtml(file: GeneratedFile, known: Set<string>, failures: VerifyFailure[]): void {
  const refs = [...file.content.matchAll(/(?:src|href)\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]);
  for (const ref of refs) {
    if (/^(https?:|data:|mailto:|tel:|#|\/\/)/i.test(ref)) continue;
    const target = normalizeRef(file.path, ref);
    if (target && !known.has(target)) {
      failures.push({ path: file.path, problem: `referencia "${ref}", que não existe nos arquivos gerados` });
    }
  }
  for (const match of file.content.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
    const code = match[1].trim();
    if (!code) continue;
    const problem = checkJsSyntax(code);
    if (problem) failures.push({ path: file.path, problem: `script inline com erro de sintaxe: ${problem}` });
  }
}

function checkCss(file: GeneratedFile, failures: VerifyFailure[]): void {
  const withoutComments = file.content.replace(/\/\*[\s\S]*?\*\//g, "");
  let depth = 0;
  for (const ch of withoutComments) {
    if (ch === "{") depth++;
    if (ch === "}") depth--;
    if (depth < 0) break;
  }
  if (depth !== 0) {
    failures.push({ path: file.path, problem: "CSS com chaves desbalanceadas" });
  }
}

/** Verificação determinística do conjunto gerado. Não executa código. */
export function verifyGeneratedFiles(files: GeneratedFile[]): VerifyReport {
  const failures: VerifyFailure[] = [];
  const skipped: string[] = [];
  const known = new Set(files.map((f) => f.path.replace(/^\.\//, "")));
  let checked = 0;

  for (const file of files) {
    const path = file.path.replace(/^\.\//, "");
    if (file.content.length > MAX_CHECK_CHARS) {
      skipped.push(path);
      continue;
    }
    if (/\.(mjs|cjs|js|jsx)$/i.test(path)) {
      // JSX não compila como JS puro: declarado, não fingido.
      if (/\.jsx$/i.test(path)) {
        skipped.push(path);
        continue;
      }
      checked++;
      const problem = checkJsSyntax(file.content);
      if (problem) failures.push({ path, problem: `erro de sintaxe: ${problem}` });
    } else if (/\.json$/i.test(path)) {
      checked++;
      try {
        JSON.parse(file.content);
      } catch (error) {
        failures.push({
          path,
          problem: `JSON inválido: ${error instanceof Error ? error.message : "erro de parse"}`,
        });
      }
    } else if (/\.html?$/i.test(path)) {
      checked++;
      checkHtml({ ...file, path }, known, failures);
    } else if (/\.css$/i.test(path)) {
      checked++;
      checkCss({ ...file, path }, failures);
    } else if (/\.(ts|tsx)$/i.test(path)) {
      skipped.push(path);
    }
  }
  return { checked, failures, skipped };
}

export type DeployCheck = {
  url: string;
  ok: boolean;
  status: number | null;
  title: string | null;
  problem: string | null;
};

/**
 * Conferência real da URL do deploy: fetch com teto de tempo, só https
 * *.vercel.app (a URL observada nas tools — nunca endereço arbitrário).
 */
export async function verifyDeployUrl(
  url: string,
  fetchFn: typeof fetch = fetch,
  timeoutMs = 8_000
): Promise<DeployCheck> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { url, ok: false, status: null, title: null, problem: "URL inválida" };
  }
  if (parsed.protocol !== "https:" || !/\.vercel\.app$/i.test(parsed.hostname)) {
    return { url, ok: false, status: null, title: null, problem: "URL fora do domínio de deploy esperado" };
  }
  try {
    const response = await fetchFn(url, {
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "follow",
    });
    const body = (await response.text().catch(() => "")).slice(0, 200_000);
    const title = body.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim() || null;
    const ok = response.ok && body.length > 0;
    return {
      url,
      ok,
      status: response.status,
      title,
      problem: ok ? null : `respondeu ${response.status}${body ? "" : " sem conteúdo"}`,
    };
  } catch (error) {
    return {
      url,
      ok: false,
      status: null,
      title: null,
      problem: error instanceof Error ? error.message : "falha ao conferir a URL",
    };
  }
}

/** Resumo honesto para a conversa — o que foi conferido e o que não foi. */
export function formatVerifyReport(report: VerifyReport, deploy: DeployCheck | null): string {
  const lines: string[] = [];
  if (report.checked > 0 || report.failures.length > 0) {
    lines.push(
      report.failures.length === 0
        ? `Verificação do código gerado: ${report.checked} arquivo(s) conferido(s), nenhum problema encontrado (sintaxe e referências).`
        : `Verificação do código gerado: ${report.failures.length} problema(s) — ` +
            report.failures.map((f) => `${f.path}: ${f.problem}`).join("; ") +
            "."
    );
  }
  if (report.skipped.length > 0) {
    lines.push(`Sem verificação de sintaxe aqui: ${report.skipped.join(", ")}.`);
  }
  if (deploy) {
    lines.push(
      deploy.ok
        ? `URL do deploy conferida: respondeu ${deploy.status}${deploy.title ? `, título "${deploy.title}"` : ""}. O build da publicação é o teste de integração deste sistema.`
        : `URL do deploy NÃO confirmada: ${deploy.problem ?? "sem resposta"}.`
    );
  } else if (report.checked > 0) {
    lines.push(
      "Testes executando o código não rodam neste ambiente; com deploy, o build da publicação e a conferência da URL fazem esse papel."
    );
  }
  return lines.join("\n");
}
