import { describe, expect, it } from "vitest";
import { stripReasoningTags } from "../emptyAnswer";
import { isStopAbort } from "../stopAbort";
import { mcpServerToConnectorView } from "../connectorRuntime";
import { inventoryActivityStep } from "../evidenceGuard";

describe("stripReasoningTags", () => {
  it("só raciocínio vira vazio (dispara retry, não vira resposta)", () => {
    expect(stripReasoningTags("<raciocinio>pensando…</raciocinio>")).toBe("");
    expect(stripReasoningTags("<raciocinio>x</raciocinio><resposta>Oi</resposta>")).toBe("Oi");
  });
});

describe("isStopAbort", () => {
  it("network error após stop é cancelamento, não erro cru", () => {
    expect(isStopAbort(new TypeError("network error"), true)).toBe(true);
    expect(isStopAbort(new TypeError("network error"), false)).toBe(false);
    const abort = new Error("aborted");
    abort.name = "AbortError";
    expect(isStopAbort(abort, false)).toBe(true);
  });
});

describe("mcpServerToConnectorView", () => {
  it("Kiwify MCP conectado aparece na timeline de conectadas", () => {
    const view = mcpServerToConnectorView({
      id: "srv-1",
      name: "Kiwify",
      url: "https://mcp.kiwify.example/mcp",
      transport: "streamable_http",
      state: "connected",
      hasSecret: false,
      oauthStatus: "authorized",
      oauthScope: null,
      oauthTokenExpiresAt: null,
      tools: [{ name: "products_list", description: "lista produtos", readOnly: true }],
      lastError: null,
      lastTestedAt: "2026-12-19T00:00:00.000Z",
      createdAt: "2026-12-19T00:00:00.000Z",
      updatedAt: "2026-12-19T00:00:00.000Z",
    } as never);
    expect(view.status).toBe("connected");
    expect(view.displayName).toBe("Kiwify");
    expect(inventoryActivityStep([view])).toContain("Kiwify");
  });
});
