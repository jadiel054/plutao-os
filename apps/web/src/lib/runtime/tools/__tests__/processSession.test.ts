import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Modo sessão da tool `process` (M2, caminho gratuito): o cwd + env +
 * histórico da sessão sobrevivem entre execuções via Neon (cifrado) — com o
 * módulo real de estado e o banco mockado em memória (o Chromium não entra
 * aqui; o e2e real vive no worker do GitHub Actions).
 */
vi.mock("@/lib/db", () => ({ getDb: vi.fn() }));

import { getDb } from "@/lib/db";
import { runProcess } from "../process";
import { decryptTerminalState } from "@/lib/computer/terminalSessionState";
import {
  getStorageBackend,
  LocalFilesystemStorage,
  setStorageBackend,
  resetStorage,
} from "../storage";

const NODE_AVAILABLE = process.version.startsWith("v");
const TEST_KEY = "test-terminal-state-secret-123456";
const USER_ID = "55555555-5555-4555-8555-555555555555";
const EXEC_ID = "66666666-6666-4666-8666-666666666666";
const NAMESPACE = `${USER_ID}__${EXEC_ID}`;

let baseDir: string;
let savedEnv: Record<string, string | undefined>;
/** "Banco" em memória: scope -> state_encrypted. */
let store: Map<string, string>;

function makeDb(opts: { failSelect?: boolean; failInsert?: boolean } = {}) {
  const values = vi.fn((v: { scope: string; stateEncrypted: string }) => {
    if (opts.failInsert) throw new Error("insert falhou (simulado)");
    store.set(v.scope, v.stateEncrypted);
    return { onConflictDoUpdate: vi.fn().mockResolvedValue([]) };
  });
  const insert = vi.fn().mockReturnValue({ values });
  const where = vi.fn(async () => {
    if (opts.failSelect) throw new Error("select falhou (simulado)");
    const row = store.get("store");
    return row ? [{ scope: "store", stateEncrypted: row }] : [];
  });
  const from = vi.fn().mockReturnValue({ where });
  const select = vi.fn().mockReturnValue({ from });
  return { insert, select, delete: vi.fn() };
}

function savedState() {
  const blob = store.get("store");
  expect(blob).toBeDefined();
  return JSON.parse(decryptTerminalState(blob as string));
}

describe("Software Factory — tool process, modo sessão (M2)", () => {
  beforeAll(() => {
    baseDir = mkdtempSync(join(tmpdir(), "plutao-process-session-test-"));
  });

  afterAll(() => {
    rmSync(baseDir, { recursive: true, force: true });
    resetStorage();
  });

  beforeEach(() => {
    vi.unstubAllEnvs();
    resetStorage();
    setStorageBackend(new LocalFilesystemStorage(baseDir, "exec"));
    store = new Map();
    savedEnv = {
      PLUTAO_TERMINAL_STATE_SECRET: process.env.PLUTAO_TERMINAL_STATE_SECRET,
      PLUTAO_BROWSER_STATE_SECRET: process.env.PLUTAO_BROWSER_STATE_SECRET,
      CONNECTOR_TOKEN_SECRET: process.env.CONNECTOR_TOKEN_SECRET,
      SESSION_SECRET: process.env.SESSION_SECRET,
      AUTH_SECRET: process.env.AUTH_SECRET,
    };
    process.env.PLUTAO_TERMINAL_STATE_SECRET = TEST_KEY;
    delete process.env.PLUTAO_BROWSER_STATE_SECRET;
    delete process.env.CONNECTOR_TOKEN_SECRET;
    delete process.env.SESSION_SECRET;
    delete process.env.AUTH_SECRET;
    vi.stubEnv("SOFTWARE_FACTORY_PROCESS_ENABLED", "1");
    vi.mocked(getDb).mockReturnValue(makeDb() as never);
  });

  function restoreEnv() {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  it.skipIf(!NODE_AVAILABLE)("sem session, comportamento legado (sem terminalSession)", async () => {
    const result = await runProcess(JSON.stringify({ cmd: "node", args: ["--version"] }), EXEC_ID, USER_ID);
    expect(result.ok).toBe(true);
    expect((result as { terminalSession?: unknown }).terminalSession).toBeUndefined();
    expect(store.size).toBe(0);
    restoreEnv();
  });

  it.skipIf(!NODE_AVAILABLE)("com session nova, persiste cwd e histórico (cifrado)", async () => {
    const backend = getStorageBackend() as LocalFilesystemStorage;
    await backend.createDirectory(NAMESPACE, "sub");
    const result = await runProcess(
      JSON.stringify({ cmd: "node", args: ["--version"], cwd: "sub", session: { scope: "store" } }),
      EXEC_ID,
      USER_ID
    );
    expect(result.ok).toBe(true);
    expect(result.terminalSession).toEqual({ restored: false, persisted: true });
    const state = savedState();
    expect(state.cwd).toBe("sub");
    expect(state.history).toHaveLength(1);
    expect(state.history[0].cmd).toBe("node");
    expect(state.history[0].exitCode).toBe(0);
    restoreEnv();
  });

  it.skipIf(!NODE_AVAILABLE)("segunda chamada sem cwd restaura o cwd salvo", async () => {
    const backend = getStorageBackend() as LocalFilesystemStorage;
    await backend.createDirectory(NAMESPACE, "sub");
    const first = await runProcess(
      JSON.stringify({ cmd: "node", args: ["--version"], cwd: "sub", session: { scope: "store" } }),
      EXEC_ID,
      USER_ID
    );
    expect(first.ok).toBe(true);
    const second = await runProcess(
      JSON.stringify({
        cmd: "node",
        args: ["-e", "console.log(process.cwd())"],
        session: { scope: "store" },
      }),
      EXEC_ID,
      USER_ID
    );
    expect(second.ok).toBe(true);
    expect(second.terminalSession).toEqual({ restored: true, persisted: true });
    if (second.ok) {
      const printedCwd = second.output.split("\n")[1];
      expect(printedCwd.endsWith("/sub")).toBe(true);
    }
    restoreEnv();
  });

  it.skipIf(!NODE_AVAILABLE)("env da sessão é injetado no filho e persiste entre chamadas", async () => {
    const first = await runProcess(
      JSON.stringify({
        cmd: "node",
        args: ["-e", "console.log(process.env.FOO_BAR)"],
        session: { scope: "store" },
        env: { FOO_BAR: "42" },
      }),
      EXEC_ID,
      USER_ID
    );
    expect(first.ok).toBe(true);
    if (first.ok) expect(first.output).toContain("42");
    const second = await runProcess(
      JSON.stringify({
        cmd: "node",
        args: ["-e", "console.log(process.env.FOO_BAR)"],
        session: { scope: "store" },
      }),
      EXEC_ID,
      USER_ID
    );
    expect(second.ok).toBe(true);
    if (second.ok) expect(second.output).toContain("42");
    expect(savedState().env).toEqual({ FOO_BAR: "42" });
    restoreEnv();
  });

  it.skipIf(!NODE_AVAILABLE)("falha ao carregar não invalida o comando (loadError visível)", async () => {
    vi.mocked(getDb).mockReturnValue(makeDb({ failSelect: true }) as never);
    const result = await runProcess(
      JSON.stringify({ cmd: "node", args: ["--version"], session: { scope: "store" } }),
      EXEC_ID,
      USER_ID
    );
    expect(result.ok).toBe(true);
    expect(result.terminalSession?.restored).toBe(false);
    expect(result.terminalSession?.loadError).toBe("TERMINAL_STATE_UNAVAILABLE");
    restoreEnv();
  });

  it.skipIf(!NODE_AVAILABLE)("falha ao persistir não invalida o comando (persistError visível)", async () => {
    vi.mocked(getDb).mockReturnValue(makeDb({ failInsert: true }) as never);
    const result = await runProcess(
      JSON.stringify({ cmd: "node", args: ["--version"], session: { scope: "store" } }),
      EXEC_ID,
      USER_ID
    );
    expect(result.ok).toBe(true);
    expect(result.terminalSession?.persisted).toBe(false);
    expect(result.terminalSession?.persistError).toBe("TERMINAL_STATE_UNAVAILABLE");
    restoreEnv();
  });

  it("env sem session é recusado na validação", async () => {
    const result = await runProcess(
      JSON.stringify({ cmd: "node", args: ["--version"], env: { FOO: "1" } }),
      EXEC_ID,
      USER_ID
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("exige 'session'");
    restoreEnv();
  });

  it.skipIf(!NODE_AVAILABLE)("histórico registra comando com falha e persiste", async () => {
    const result = await runProcess(
      JSON.stringify({
        cmd: "node",
        args: ["-e", "process.exit(3)"],
        session: { scope: "store" },
      }),
      EXEC_ID,
      USER_ID
    );
    expect(result.ok).toBe(false);
    expect(result.terminalSession).toEqual({ restored: false, persisted: true });
    const state = savedState();
    expect(state.history).toHaveLength(1);
    expect(state.history[0].exitCode).toBe(3);
    restoreEnv();
  });
});
