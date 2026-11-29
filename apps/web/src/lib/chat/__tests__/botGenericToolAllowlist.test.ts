/**
 * Allowlist de provedores no runner genérico de conectores.
 *
 * O runner genérico cobre provedores além dos runners dedicados (neon,
 * stripe, automação etc.). Com allowlist de bot, um provedor fora dela é
 * bloqueado ANTES de qualquer token/API: o retorno é `executed: false` sem
 * contexto — o modelo não recebe promessa de execução.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ getDb: vi.fn() }));

vi.mock("@/lib/connectors/service", () => ({
  getAccessToken: vi.fn(async () => null),
}));

import { detectAndExecuteGenericTool, detectCapabilityIntent } from "../genericToolRunner";

describe("detectAndExecuteGenericTool — allowlist do bot", () => {
  it("reconhece o provedor da intenção (base do filtro)", () => {
    const intent = detectCapabilityIntent("vercel");
    expect(intent?.manifest.provider).toBe("vercel");
  });

  it("bloqueia provedor fora da allowlist sem contexto de execução", async () => {
    const res = await detectAndExecuteGenericTool({
      text: "vercel",
      userId: "user-1",
      allowedProviders: ["note"],
    });
    expect(res).toEqual({ executed: false });
  });

  it("permite o provedor na allowlist e segue o fluxo normal (conector desconectado)", async () => {
    const res = await detectAndExecuteGenericTool({
      text: "vercel",
      userId: "user-1",
      allowedProviders: ["vercel"],
    });
    expect(res.executed).toBe(false);
    expect(res.contextText).toContain("CONECTOR VERCEL DESCONECTADO");
  });

  it("sem allowlist preserva o comportamento histórico do Nix", async () => {
    const res = await detectAndExecuteGenericTool({ text: "vercel", userId: "user-1" });
    expect(res.contextText).toContain("CONECTOR VERCEL DESCONECTADO");
  });

  it("texto sem intenção de conector não executa nada", async () => {
    const res = await detectAndExecuteGenericTool({
      text: "bom dia, tudo bem?",
      userId: "user-1",
      allowedProviders: ["vercel"],
    });
    expect(res).toEqual({ executed: false });
  });
});
