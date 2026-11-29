/**
 * Allowlist de ferramentas do bot no runtime de conectores do Chat.
 *
 * `allowedTools = null/undefined` preserva o comportamento histórico do Nix
 * (todas as tools conectadas executam). Quando o bot tem allowlist, uma tool
 * fora dela simplesmente não roda — nada de "quase executar" nem de prometer
 * ação que o runtime vai recusar.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ getDb: vi.fn() }));

vi.mock("@/lib/connectors/service", () => ({
  getConnectorRow: vi.fn(),
  getAccessToken: vi.fn(),
  listConnectorsForUser: vi.fn(async () => []),
}));

vi.mock("@/lib/chat/exportToolRunner", () => ({
  detectAndExecuteExportTool: vi.fn(),
}));

vi.mock("@/lib/chat/githubToolRunner", () => ({
  detectAndExecuteGitHubTool: vi.fn(),
}));

vi.mock("@/lib/chat/vercelToolRunner", () => ({
  detectAndExecuteVercelTool: vi.fn(),
}));

vi.mock("@/lib/chat/genericToolRunner", () => ({
  detectAndExecuteGenericTool: vi.fn(),
}));

import {
  runConnectedConnectorTools,
  type ConnectorRuntimeSnapshot,
} from "../connectorRuntime";
import { detectAndExecuteExportTool } from "@/lib/chat/exportToolRunner";
import { detectAndExecuteGitHubTool } from "@/lib/chat/githubToolRunner";
import { detectAndExecuteVercelTool } from "@/lib/chat/vercelToolRunner";
import { detectAndExecuteGenericTool } from "@/lib/chat/genericToolRunner";

const SNAPSHOT: ConnectorRuntimeSnapshot = {
  connectors: [],
  systemBlock: "",
  githubConnected: true,
  githubLogin: "octocat",
  vercelConnected: true,
  vercelLogin: "vercel-user",
  vercelToken: "v-token",
  supabaseConnected: false,
  telegramConnected: false,
  cloudflareConnected: false,
  renderConnected: false,
};

const TEXT = "criar repositorio e publicar na vercel";

beforeEach(() => {
  vi.mocked(detectAndExecuteExportTool).mockReset().mockResolvedValue({
    executed: true,
    contextText: "[EXPORT] arquivo gerado",
  } as never);
  vi.mocked(detectAndExecuteGitHubTool).mockReset().mockResolvedValue({
    executed: true,
    contextText: "[GITHUB] repositório criado",
  } as never);
  vi.mocked(detectAndExecuteVercelTool).mockReset().mockResolvedValue({
    executed: true,
    contextText: "[VERCEL] deploy publicado",
  } as never);
  vi.mocked(detectAndExecuteGenericTool).mockReset().mockResolvedValue({ executed: false } as never);
});

describe("runConnectedConnectorTools — allowlist do bot", () => {
  it("bot sem exports/github/vercel não executa nenhuma dessas tools", async () => {
    const res = await runConnectedConnectorTools({
      userId: "user-1",
      userText: TEXT,
      snapshot: SNAPSHOT,
      allowedTools: ["note"],
    });

    expect(detectAndExecuteExportTool).not.toHaveBeenCalled();
    expect(detectAndExecuteGitHubTool).not.toHaveBeenCalled();
    expect(detectAndExecuteVercelTool).not.toHaveBeenCalled();
    expect(res.exportTool?.executed).toBe(false);
    expect(res.github.executed).toBe(false);
    expect(res.vercel.executed).toBe(false);
    expect(res.contextBlocks).toEqual([]);
  });

  it("bot com github habilitado executa github e mantém exports desligado", async () => {
    const res = await runConnectedConnectorTools({
      userId: "user-1",
      userText: TEXT,
      snapshot: SNAPSHOT,
      allowedTools: ["note", "github"],
    });

    expect(detectAndExecuteGitHubTool).toHaveBeenCalledTimes(1);
    expect(detectAndExecuteExportTool).not.toHaveBeenCalled();
    expect(res.github.executed).toBe(true);
    expect(res.exportTool?.executed).toBe(false);
    expect(res.contextBlocks).toEqual(["[GITHUB] repositório criado"]);
  });

  it("sem allowlist (Nix) todas as tools conectadas continuam executando", async () => {
    const res = await runConnectedConnectorTools({
      userId: "user-1",
      userText: TEXT,
      snapshot: SNAPSHOT,
    });

    expect(detectAndExecuteExportTool).toHaveBeenCalledTimes(1);
    expect(detectAndExecuteGitHubTool).toHaveBeenCalledTimes(1);
    expect(detectAndExecuteVercelTool).toHaveBeenCalledTimes(1);
    expect(res.contextBlocks).toHaveLength(3);
  });

  it("propaga a allowlist para o runner genérico (provedores)", async () => {
    await runConnectedConnectorTools({
      userId: "user-1",
      userText: TEXT,
      snapshot: SNAPSHOT,
      allowedTools: ["note"],
    });
    expect(detectAndExecuteGenericTool).toHaveBeenCalledWith(
      expect.objectContaining({ allowedProviders: ["note"] })
    );

    vi.mocked(detectAndExecuteGenericTool).mockClear();
    const noConnectors: ConnectorRuntimeSnapshot = {
      ...SNAPSHOT,
      githubConnected: false,
      vercelConnected: false,
      vercelToken: null,
    };
    await runConnectedConnectorTools({
      userId: "user-1",
      userText: TEXT,
      snapshot: noConnectors,
    });
    expect(detectAndExecuteGenericTool).toHaveBeenCalledWith(
      expect.objectContaining({ allowedProviders: null })
    );
  });
});
