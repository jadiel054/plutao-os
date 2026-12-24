/**
 * Software Factory FASE 2 — tool `process`: execução real de comandos.
 *
 * Executa binários allowlisted via `spawn` SEM shell, confinado ao workspace
 * da sandbox do usuário/execution (`sandboxNamespace` + `resolveSandboxPath`).
 *
 * Fail-closed:
 *  - Desabilitada por padrão: exige `SOFTWARE_FACTORY_PROCESS_ENABLED=1`.
 *    Em serverless (Vercel) o runtime não dispõe de process durável — a tool
 *    permanece recusada até que o ambiente declare capacidade explícita.
 *  - Binário fora da allowlist, argumento com metacaractere de shell, cwd
 *    fora da sandbox ou tempo/área de saída acima do teto são recusados.
 *  - Ambiente do processo filho é limpo (nada de secrets do servidor):
 *    apenas PATH, HOME (apontado para o workspace) e variáveis de proxy
 *    explícitas (HTTP(S)_PROXY) — nunca herda `process.env` inteiro.
 *
 * Limitação documentada (não vendida como isolamento absoluto): o confinamento
 * aqui é de workspace + allowlist + env limpo. Execute em ambiente dedicado
 * (container/VM) para isolamento em nível de SO. Veja docs/SOFTWARE_FACTORY.md.
 *
 * M2 (caminho gratuito) — sessão de terminal durável:
 * com `session: { scope }` no input, o cwd + env + histórico da sessão são
 * restaurados do Neon (`terminal_sessions`, migration 0047, cifrado) antes de
 * executar e persistidos ao fim — o terminal "lembra" onde estava e o que
 * rodou entre execuções do worker. Sem `session`, o comportamento legado não
 * muda (cada comando nasce na raiz do workspace, sem memória). O retorno
 * carrega `terminalSession: { restored, persisted, loadError?, persistError? }`
 * — sempre visível, nunca silencioso. Falha ao carregar ou persistir NÃO
 * invalida o comando: a sessão é um auxílio, não um pré-requisito.
 */

import { spawn } from "node:child_process";
import {
  getStorageBackend,
  LocalFilesystemStorage,
} from "./storage";
import { resolveSandboxPath } from "./sandbox";
import { sandboxNamespace } from "./namespace";
import {
  TerminalSessionStateError,
  appendTerminalHistory,
  emptyTerminalSessionState,
  isValidTerminalEnv,
  loadTerminalSessionState,
  saveTerminalSessionState,
  type TerminalSessionState,
} from "@/lib/computer/terminalSessionState";
import type { ToolResult } from "./types";

const MAX_TIMEOUT_MS = 120_000;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 64 * 1024;

/** Binários permitidos para a Software Factory. Shell nunca é invocado. */
const COMMAND_ALLOWLIST = new Set([
  "node",
  "npm",
  "npx",
  "git",
  "ls",
  "cat",
  "echo",
  "mkdir",
  "touch",
  "mv",
  "cp",
]);

/** Binários explicitamente recusados mesmo por engano de registro futuro. */
const COMMAND_DENYLIST = new Set([
  "rm",
  "rmdir",
  "chmod",
  "chown",
  "sh",
  "bash",
  "zsh",
  "fish",
  "curl",
  "wget",
  "ssh",
  "sudo",
  "kill",
  "pkill",
]);

/** Metacaracteres que indicariam shell injection se um shell escapassem.
 * `|` é a gap clássica de pipe; `(`/`)`/newline são seguros com shell:false
 * (args literais, ex.: `node -e` usa parênteses) e não são recusados. */
const SHELL_METACHAR = /[;&|`$\\]/;

export function isProcessToolEnabled(): boolean {
  return (
    process.env.NODE_ENV !== "production" &&
    process.env.SOFTWARE_FACTORY_PROCESS_ENABLED === "1"
  );
}

export type ProcessToolInput = {
  cmd: string;
  args?: string[];
  cwd?: string;
  timeoutMs?: number;
  /** M2: sessão de terminal durável — restaura cwd/env/histórico do escopo. */
  session?: { scope: string };
  /** M2: variáveis de env da sessão (só com `session`; definidas pelo agente). */
  env?: Record<string, string>;
};

/** Resumo da sessão de terminal no retorno (M2) — nunca silencioso. */
export type TerminalSessionResult = {
  restored: boolean;
  persisted: boolean;
  loadError?: string;
  persistError?: string;
};

export function parseProcessInput(input: string): { ok: true; value: ProcessToolInput } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(String(input ?? ""));
  } catch {
    return { ok: false, error: "input inválido: esperado JSON {cmd, args?, cwd?, timeoutMs?}" };
  }
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, error: "input inválido: esperado objeto JSON" };
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.cmd !== "string" || !obj.cmd.trim()) {
    return { ok: false, error: "campo 'cmd' (string) é obrigatório" };
  }
  if (obj.args !== undefined && (!Array.isArray(obj.args) || !obj.args.every((a) => typeof a === "string" || typeof a === "number"))) {
    return { ok: false, error: "'args' deve ser um array de strings/números" };
  }
  if (obj.cwd !== undefined && typeof obj.cwd !== "string") {
    return { ok: false, error: "'cwd' deve ser string relativa à sandbox" };
  }
  if (obj.timeoutMs !== undefined && (typeof obj.timeoutMs !== "number" || !Number.isFinite(obj.timeoutMs))) {
    return { ok: false, error: "'timeoutMs' deve ser número" };
  }
  if (obj.session !== undefined) {
    if (
      !obj.session ||
      typeof obj.session !== "object" ||
      typeof (obj.session as Record<string, unknown>).scope !== "string" ||
      !((obj.session as Record<string, unknown>).scope as string).trim() ||
      ((obj.session as Record<string, unknown>).scope as string).length > 128 ||
      /\s/.test((obj.session as Record<string, unknown>).scope as string)
    ) {
      return { ok: false, error: "'session.scope' deve ser string sem espaços, até 128 caracteres" };
    }
  }
  if (obj.env !== undefined && !isValidTerminalEnv(obj.env)) {
    return {
      ok: false,
      error: "'env' deve ser objeto { CHAVE: valor } (chaves A-Z_, até 64 vars, valores até 4 KB)",
    };
  }
  if (obj.env !== undefined && obj.session === undefined) {
    return { ok: false, error: "'env' exige 'session' (o env só vive dentro de uma sessão de terminal)" };
  }
  return {
    ok: true,
    value: {
      cmd: obj.cmd,
      args: (obj.args ?? []).map(String),
      cwd: typeof obj.cwd === "string" ? obj.cwd : undefined,
      timeoutMs: typeof obj.timeoutMs === "number" ? obj.timeoutMs : undefined,
      session:
        obj.session !== undefined
          ? { scope: (obj.session as Record<string, unknown>).scope as string }
          : undefined,
      env: obj.env !== undefined ? (obj.env as Record<string, string>) : undefined,
    },
  };
}

/**
 * Ambiente mínimo e limpo para o processo filho. HOME aponta para o workspace;
 * nenhuma variável do servidor (secrets) é propagada — nem mesmo por engano.
 * `extraEnv` é reservado para injeção auditada pelo chamador (nunca usa direto
 * do `process.env`).
 */
export function buildChildEnv(workspaceDir: string, extraEnv: Record<string, string> = {}): Record<string, string> {
  return {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: workspaceDir,
    LANG: "C.UTF-8",
    ...extraEnv,
  };
}

function truncate(buf: Buffer, maxBytes: number): { text: string; truncated: boolean } {
  const truncated = buf.length > maxBytes;
  return { text: buf.subarray(0, maxBytes).toString("utf-8"), truncated };
}

export type ProcessRunResult =
  | (ToolResult & {
      ok: true;
      exitCode: number | null;
      timedOut: boolean;
      truncated: boolean;
      terminalSession?: TerminalSessionResult;
    })
  | (ToolResult & {
      ok: false;
      error: string;
      exitCode?: number | null;
      timedOut?: boolean;
      terminalSession?: TerminalSessionResult;
    });

export async function runProcess(
  input: string,
  executionId: string | undefined,
  userId: string
): Promise<ProcessRunResult> {
  const started = Date.now();

  if (!isProcessToolEnabled()) {
    return {
      ok: false,
      tool: "process",
      input,
      error: process.env.NODE_ENV === "production"
        ? "process está desabilitado em produção até existir isolamento de sistema operacional. Fail-closed: nenhum comando foi executado."
        : "process está desabilitado neste ambiente (SOFTWARE_FACTORY_PROCESS_ENABLED=1 é obrigatório). Fail-closed: nenhum comando foi executado.",
      durationMs: Date.now() - started,
    };
  }

  const parsed = parseProcessInput(input);
  if (!parsed.ok) {
    return { ok: false, tool: "process", input, error: parsed.error, durationMs: Date.now() - started };
  }

  const { cmd, args = [], cwd, timeoutMs, session, env: envInput } = parsed.value;

  if (COMMAND_DENYLIST.has(cmd)) {
    return { ok: false, tool: "process", input, error: `comando recusado: '${cmd}' está na denylist`, durationMs: Date.now() - started };
  }
  if (!COMMAND_ALLOWLIST.has(cmd)) {
    return {
      ok: false,
      tool: "process",
      input,
      error: `comando recusado: '${cmd}' não está na allowlist (${[...COMMAND_ALLOWLIST].sort().join(", ")})`,
      durationMs: Date.now() - started,
    };
  }
  if (args.some((arg) => SHELL_METACHAR.test(arg))) {
    return {
      ok: false,
      tool: "process",
      input,
      error: "argumento recusado: metacaractere de shell detectado (execução sem shell)",
      durationMs: Date.now() - started,
    };
  }

  let namespace: string;
  try {
    namespace = sandboxNamespace(userId, executionId ?? null);
  } catch (error) {
    return {
      ok: false,
      tool: "process",
      input,
      error: `sandbox inválida: ${error instanceof Error ? error.message : String(error)}`,
      durationMs: Date.now() - started,
    };
  }

  // Workspace real = MESMO diretório da tool `filesystem` (backend local).
  // Em memória (serverless) não existe diretório: fail-closed.
  const backend = getStorageBackend();
  if (!(backend instanceof LocalFilesystemStorage)) {
    return {
      ok: false,
      tool: "process",
      input,
      error:
        "process exige backend de storage local com diretório real (FILESYSTEM_STORAGE_TYPE=local); no serverless em memória nenhum comando é executado.",
      durationMs: Date.now() - started,
    };
  }
  const workspaceDir = await backend.workspaceRoot(namespace).catch(() => {
    return null;
  });
  if (!workspaceDir) {
    return {
      ok: false,
      tool: "process",
      input,
      error: "não foi possível garantir o workspace da sandbox para esta execution",
      durationMs: Date.now() - started,
    };
  }

  // M2 — sessão de terminal durável: restaura cwd/env/histórico do escopo.
  // Falha ao carregar NÃO invalida o comando (terminal fresco + código visível).
  let terminalSession: TerminalSessionResult | undefined;
  let sessionState: TerminalSessionState = emptyTerminalSessionState();
  if (session) {
    terminalSession = { restored: false, persisted: false };
    try {
      const saved = await loadTerminalSessionState(session.scope);
      if (saved) {
        sessionState = saved;
        terminalSession.restored = true;
      }
    } catch (error) {
      terminalSession.loadError =
        error instanceof TerminalSessionStateError ? error.code : "TERMINAL_STATE_UNAVAILABLE";
    }
    if (envInput) {
      sessionState = { ...sessionState, env: { ...sessionState.env, ...envInput } };
    }
  }

  // cwd efetivo: o da chamada tem precedência; sem ele, o salvo na sessão;
  // sem sessão, a raiz do workspace. É o cwd efetivo que persiste ao fim.
  const effectiveCwd = cwd ?? (session ? sessionState.cwd : undefined);
  const sessionEnv = session ? sessionState.env : {};

  // Persiste o contexto da sessão (cwd efetivo + comando no histórico).
  // Falha ao persistir NÃO invalida o comando (código visível no retorno).
  const persistTerminalSession = async (exitCode: number | null, output: string): Promise<void> => {
    if (!session || !terminalSession) return;
    try {
      const next = appendTerminalHistory(
        { ...sessionState, cwd: effectiveCwd ?? "." },
        { cmd, args, exitCode, output }
      );
      await saveTerminalSessionState(session.scope, next);
      sessionState = next;
      terminalSession.persisted = true;
    } catch (error) {
      terminalSession.persistError =
        error instanceof TerminalSessionStateError ? error.code : "TERMINAL_STATE_UNAVAILABLE";
    }
  };

  let cwdDir = workspaceDir;
  if (effectiveCwd) {
    try {
      cwdDir = await resolveSandboxPath(effectiveCwd, workspaceDir);
    } catch (error) {
      return {
        ok: false,
        tool: "process",
        input,
        error: `cwd recusado: ${error instanceof Error ? error.message : String(error)}`,
        durationMs: Date.now() - started,
        ...(terminalSession ? { terminalSession } : {}),
      };
    }
  }

  const effectiveTimeout = Math.min(Math.max(1000, timeoutMs ?? DEFAULT_TIMEOUT_MS), MAX_TIMEOUT_MS);
  const stdoutBuf: Buffer[] = [];
  const stderrBuf: Buffer[] = [];

  try {
    const result = await new Promise<{ code: number | null; timedOut: boolean; signal: NodeJS.Signals | null }>(
      (resolvePromise, rejectPromise) => {
        const child = spawn(cmd, args, {
          cwd: cwdDir,
          env: buildChildEnv(cwdDir, sessionEnv) as unknown as NodeJS.ProcessEnv,
          shell: false,
          stdio: ["ignore", "pipe", "pipe"] as const,
        });

        let settleGuard = 0;
        const settle = (
          outcome: { code: number | null; timedOut: boolean; signal: NodeJS.Signals | null }
        ) => {
          settleGuard = 1;
          resolvePromise(outcome);
        };

        child.stdout?.on("data", (chunk: Buffer) => {
          if (stdoutBuf.reduce((n, b) => n + b.length, 0) < MAX_OUTPUT_BYTES * 2) stdoutBuf.push(chunk);
        });
        child.stderr?.on("data", (chunk: Buffer) => {
          if (stderrBuf.reduce((n, b) => n + b.length, 0) < MAX_OUTPUT_BYTES * 2) stderrBuf.push(chunk);
        });

        let timedOut = false;
        const timer = setTimeout(() => {
          timedOut = true;
          try {
            // Mata o grupo inteiro (POSIX) para não deixar netos órfãos.
            if (child.pid) process.kill(-child.pid, "SIGTERM");
          } catch {
            child.kill("SIGTERM");
          }
          setTimeout(() => {
            try {
              if (child.pid) process.kill(-child.pid, "SIGKILL");
            } catch {
              child.kill("SIGKILL");
            }
          }, 2000).unref();
        }, effectiveTimeout);
        timer.unref();

        child.on("error", (err) => {
          clearTimeout(timer);
          if (!settleGuard) rejectPromise(err);
        });
        child.on("close", (code, signal) => {
          clearTimeout(timer);
          if (!settleGuard) settle({ code, timedOut, signal });
        });
      }
    );

    const stdout = truncate(Buffer.concat(stdoutBuf), MAX_OUTPUT_BYTES);
    const stderr = truncate(Buffer.concat(stderrBuf), MAX_OUTPUT_BYTES);
    const ok = result.code === 0 && !result.timedOut;
    const durationMs = Date.now() - started;
    const exitInfo = `exit=${result.code ?? (result.timedOut ? "TIMEOUT" : "null")}`;
    const outputParts = [
      stdout.text && `stdout:\n${stdout.text}`,
      stderr.text && `stderr:\n${stderr.text}`,
      exitInfo,
    ].filter(Boolean) as string[];

    const runOutput = outputParts.join("\n") || "(sem saída)";
    await persistTerminalSession(result.code, runOutput);

    if (!ok) {
      const detail = [stderr.text.trim(), stdout.text.trim()]
        .filter(Boolean)
        .join(" / ")
        .slice(0, 500);
      return {
        ok: false,
        tool: "process",
        input,
        error: `processo terminou com falha (${exitInfo}${detail ? `: ${detail}` : ""})`,
        durationMs,
        exitCode: result.code,
        timedOut: result.timedOut,
        ...(terminalSession ? { terminalSession } : {}),
      };
    }

    return {
      ok: true,
      tool: "process",
      input,
      output: runOutput,
      durationMs,
      exitCode: result.code,
      timedOut: result.timedOut,
      truncated: stdout.truncated || stderr.truncated,
      ...(terminalSession ? { terminalSession } : {}),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await persistTerminalSession(null, message);
    return {
      ok: false,
      tool: "process",
      input,
      error: message,
      durationMs: Date.now() - started,
      ...(terminalSession ? { terminalSession } : {}),
    };
  }
}
