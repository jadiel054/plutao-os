import { describe, expect, it } from "vitest";
import {
  capabilityForMcpTool,
  formatMcpToolResult,
  parseCustomMcpServersPayload,
  sanitizeMcpTools,
  validateCustomMcpServerInput,
} from "../customServersView";
import { listCustomMcpTools, callCustomMcpToolRaw, parseMcpResponseBody } from "../customClient";
import { isAutoApproveCapable, isDestructiveCapability } from "@/lib/agente/autonomy";
import { evaluateCapability } from "@/lib/capabilities/registry";
import { describeWriteGate } from "@/lib/connectors/gateDetailView";

describe("registro MCP personalizado — validação e SSRF", () => {
  it("aceita nome + URL https pública", () => {
    const r = validateCustomMcpServerInput({ name: "Tabsus", url: "https://mcp.csx.app/mcp" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.input.url).toContain("mcp.csx.app");
  });

  it("recusa http, localhost, IP privado, metadata e credencial na URL", () => {
    for (const url of [
      "http://mcp.exemplo.com/mcp",
      "https://localhost/mcp",
      "https://127.0.0.1/mcp",
      "https://192.168.0.10/mcp",
      "https://169.254.169.254/latest/meta-data",
      "https://user:pass@mcp.exemplo.com/mcp",
      "https://intranet/mcp",
    ]) {
      const r = validateCustomMcpServerInput({ name: "X", url });
      expect(r.ok, url).toBe(false);
    }
  });

  it("exige nome e URL", () => {
    expect(validateCustomMcpServerInput({ name: "", url: "https://a.b.co" }).ok).toBe(false);
    expect(validateCustomMcpServerInput({ name: "X", url: "" }).ok).toBe(false);
  });
});

describe("ferramentas MCP — classificação fail-closed", () => {
  it("leitura só com readOnlyHint explícito", () => {
    const tools = sanitizeMcpTools([
      { name: "buscar", description: "lê", annotations: { readOnlyHint: true } },
      { name: "apagar", description: "escreve", annotations: { destructiveHint: true } },
      { name: "misterio" },
    ]);
    expect(capabilityForMcpTool(tools, "buscar")).toBe("tool_call_read");
    expect(capabilityForMcpTool(tools, "apagar")).toBe("tool_call_write");
    expect(capabilityForMcpTool(tools, "misterio")).toBe("tool_call_write");
    expect(capabilityForMcpTool(tools, "inexistente")).toBe("tool_call_write");
  });

  it("descrição é truncada e resultado é limitado", () => {
    const tools = sanitizeMcpTools([{ name: "x", description: "a".repeat(5000) }]);
    expect(tools[0]!.description.length).toBeLessThanOrEqual(500);
    const out = formatMcpToolResult({
      content: [{ type: "text", text: "b".repeat(50_000) }],
    });
    expect(out.length).toBeLessThan(21_000);
    expect(out).toContain("truncado");
  });

  it("payload com segredo é descartado pelo parser do cliente", () => {
    const parsed = parseCustomMcpServersPayload({
      tableExists: true,
      servers: [
        { id: "1", name: "Ok", url: "https://a.b.co", tools: [] },
        { id: "2", name: "Vazado", url: "https://a.b.co", secretEncrypted: "x" },
      ],
    });
    expect(parsed.servers.map((s) => s.id)).toEqual(["1"]);
  });
});

describe("gate na escrita MCP", () => {
  it("capabilities registradas e escrita nunca auto-aprova", () => {
    expect(evaluateCapability("mcp", "tools_list").allowed).toBe(true);
    expect(evaluateCapability("mcp", "tool_call_read").allowed).toBe(true);
    expect(evaluateCapability("mcp", "tool_call_write").allowed).toBe(true);
    expect(isDestructiveCapability("tool_call_write", "mcp")).toBe(true);
    expect(isAutoApproveCapable("tool_call_write", "full", "mcp")).toBe(false);
    expect(isAutoApproveCapable("tool_call_write", "elevated", "mcp")).toBe(false);
  });

  it("card detalhado explica faz/não-faz sem vazar payload", () => {
    const detail = describeWriteGate({
      provider: "mcp",
      capability: "tool_call_write",
      target: "Tabsus · consultar",
      summary: "x",
      payload: { serverName: "Tabsus", toolName: "consultar", args: { segredo: "nao-vaza" } },
    });
    expect(detail.known).toBe(true);
    expect(detail.does.join(" ")).toContain("Tabsus");
    expect(JSON.stringify(detail)).not.toContain("nao-vaza");
  });
});

function jsonResponse(body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("cliente MCP — Streamable HTTP mockado", () => {
  it("initialize → tools/list com sessão e credencial só no header", async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      calls.push({ url, headers, body: String(init.body) });
      const payload = JSON.parse(String(init.body)) as { method: string; id?: number };
      if (payload.method === "initialize") {
        return jsonResponse(
          { jsonrpc: "2.0", id: payload.id, result: { protocolVersion: "2025-03-26" } },
          { "Mcp-Session-Id": "sess-1" }
        );
      }
      if (payload.method === "notifications/initialized") {
        return new Response(null, { status: 202 });
      }
      if (payload.method === "tools/list") {
        expect(headers["Mcp-Session-Id"]).toBe("sess-1");
        return jsonResponse({
          jsonrpc: "2.0",
          id: payload.id,
          result: {
            tools: [
              { name: "buscar_onibus", description: "horários", annotations: { readOnlyHint: true } },
              { name: "reservar", description: "reserva" },
            ],
          },
        });
      }
      throw new Error(`método inesperado ${payload.method}`);
    }) as typeof fetch;

    const result = await listCustomMcpTools("https://mcp.exemplo.com/mcp", "token-secreto", fetchFn);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.transport).toBe("streamable_http");
      expect(result.tools).toHaveLength(2);
      expect(result.tools[0]!.readOnly).toBe(true);
      expect(result.tools[1]!.readOnly).toBe(false);
    }
    expect(calls[0]!.headers.Authorization).toBe("Bearer token-secreto");
    expect(JSON.stringify(calls.map((c) => c.body))).not.toContain("token-secreto");
  });

  it("tools/call devolve resultado e erro honesto sem vazar credencial", async () => {
    const fetchFn = (async (_url: string, init: RequestInit) => {
      const payload = JSON.parse(String(init.body)) as { method: string; id?: number };
      if (payload.method === "initialize") {
        return jsonResponse({ jsonrpc: "2.0", id: payload.id, result: {} });
      }
      if (payload.method === "notifications/initialized") return new Response(null, { status: 202 });
      return jsonResponse({
        jsonrpc: "2.0",
        id: payload.id,
        result: { content: [{ type: "text", text: "ônibus 123 às 10h" }] },
      });
    }) as typeof fetch;
    const result = await callCustomMcpToolRaw(
      "https://mcp.exemplo.com/mcp",
      "token-secreto",
      "buscar_onibus",
      {},
      fetchFn
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(formatMcpToolResult(result.result)).toContain("ônibus 123");

    const denied = (async () =>
      new Response("no", { status: 401 })) as unknown as typeof fetch;
    const failed = await listCustomMcpTools("https://mcp.exemplo.com/mcp", "token-secreto", denied);
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.message).toContain("credencial");
      expect(failed.message).not.toContain("token-secreto");
    }
  });

  it("parse de corpo SSE pega a última mensagem", () => {
    const body = 'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"a":1}}\n\n';
    expect(parseMcpResponseBody(body, "text/event-stream")).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: { a: 1 },
    });
  });
});
