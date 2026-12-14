/**
 * Cliente MCP remoto (fatia 6) — Streamable HTTP com fallback SSE legado.
 *
 * Protocolo (spec MCP): POST JSON-RPC `initialize` → notificação
 * `notifications/initialized` → `tools/list` / `tools/call`, com
 * `Accept: application/json, text/event-stream`, sessão via header
 * `Mcp-Session-Id` e versão em `MCP-Protocol-Version`. Servidor legado
 * SSE: GET abre o stream, evento `endpoint` diz onde POSTar, respostas
 * chegam como eventos `message` no mesmo stream.
 *
 * Limites duros (servidor é código de terceiro): timeout por chamada,
 * teto de bytes da resposta, redirect recusado (SSRF), URL revalidada
 * no egress guard a cada conexão. Erro é honesto e nunca carrega a
 * credencial.
 */
import { assertPublicHttpUrl } from "@/lib/computer/urlGuard";
import {
  mcpEndpointCandidates,
  sanitizeMcpTools,
  type CustomMcpTool,
  type CustomMcpTransport,
  type McpProbeKind,
} from "./customServersView";

export const MCP_PROTOCOL_VERSION = "2025-03-26";
const TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 512 * 1024;

export type McpClientError = { ok: false; code: string; message: string };
export type McpListToolsResult =
  | { ok: true; transport: Exclude<CustomMcpTransport, "unknown">; tools: CustomMcpTool[] }
  | McpClientError;
export type McpCallToolResult =
  | { ok: true; transport: Exclude<CustomMcpTransport, "unknown">; result: unknown }
  | McpClientError;

type FetchFn = typeof fetch;

function rpcRequest(id: number, method: string, params: Record<string, unknown>) {
  return { jsonrpc: "2.0", id, method, params };
}

const INITIALIZE_PARAMS = {
  protocolVersion: MCP_PROTOCOL_VERSION,
  capabilities: {},
  clientInfo: { name: "plutao-os", version: "1.0" },
};

async function readBoundedText(res: Response): Promise<string> {
  const text = await res.text();
  if (text.length > MAX_RESPONSE_BYTES) {
    throw new Error("resposta do servidor MCP grande demais");
  }
  return text;
}

/** Extrai a mensagem JSON-RPC de corpo JSON ou de stream SSE. */
export function parseMcpResponseBody(body: string, contentType: string): unknown {
  if (!body.trim()) return null;
  if (contentType.includes("text/event-stream") || body.includes("\ndata:") || body.startsWith("data:")) {
    let last: unknown = null;
    for (const line of body.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      try {
        last = JSON.parse(data);
      } catch {
        /* linha não-JSON do stream: ignora */
      }
    }
    return last;
  }
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

function rpcError(message: unknown): string | null {
  if (!message || typeof message !== "object") return "resposta inválida do servidor MCP";
  const record = message as Record<string, unknown>;
  if (record.error && typeof record.error === "object") {
    const err = record.error as Record<string, unknown>;
    const text = typeof err.message === "string" ? err.message.slice(0, 300) : "erro do servidor";
    return `Servidor MCP recusou: ${text}`;
  }
  return null;
}

function rpcResult(message: unknown): unknown {
  if (!message || typeof message !== "object") return null;
  return (message as Record<string, unknown>).result ?? null;
}

class McpHttpSession {
  private sessionId: string | null = null;
  private nextId = 1;

  constructor(
    private readonly url: string,
    private readonly secret: string | null,
    private readonly fetchFn: FetchFn
  ) {}

  private headers(): Record<string, string> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
    };
    if (this.sessionId) headers["Mcp-Session-Id"] = this.sessionId;
    if (this.secret) headers.Authorization = `Bearer ${this.secret}`;
    return headers;
  }

  async post(payload: unknown): Promise<{ status: number; message: unknown }> {
    const res = await this.fetchFn(this.url, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const session = res.headers.get("mcp-session-id");
    if (session) this.sessionId = session;
    const body = await readBoundedText(res);
    return {
      status: res.status,
      message: parseMcpResponseBody(body, res.headers.get("content-type") ?? ""),
    };
  }

  async request(method: string, params: Record<string, unknown>): Promise<unknown> {
    const { status, message } = await this.post(rpcRequest(this.nextId++, method, params));
    if (status === 401 || status === 403) {
      throw new Error("servidor MCP recusou a credencial (401/403)");
    }
    if (status >= 400) throw new Error(`servidor MCP respondeu HTTP ${status}`);
    const error = rpcError(message);
    if (error) throw new Error(error);
    return rpcResult(message);
  }

  async initialize(): Promise<void> {
    await this.request("initialize", INITIALIZE_PARAMS);
    // Notificação sem id; servidor pode responder 202 sem corpo.
    await this.post({ jsonrpc: "2.0", method: "notifications/initialized" }).catch(() => null);
  }
}

/** Fallback SSE legado: GET stream + POST no endpoint anunciado. */
async function viaSse(
  url: string,
  secret: string | null,
  fetchFn: FetchFn,
  run: (call: (method: string, params: Record<string, unknown>) => Promise<unknown>) => Promise<unknown>
): Promise<unknown> {
  const headers: Record<string, string> = { Accept: "text/event-stream" };
  if (secret) headers.Authorization = `Bearer ${secret}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS * 3);
  try {
    const res = await fetchFn(url, { headers, redirect: "error", signal: controller.signal });
    if (!res.ok || !res.body) throw new Error(`servidor MCP (SSE) respondeu HTTP ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let endpoint: string | null = null;
    const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
    let nextId = 1;
    let received = 0;

    const pump = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > MAX_RESPONSE_BYTES * 4) throw new Error("stream MCP grande demais");
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split(/\r?\n\r?\n/);
        buffer = events.pop() ?? "";
        for (const event of events) {
          let eventName = "message";
          const dataLines: string[] = [];
          for (const line of event.split(/\r?\n/)) {
            if (line.startsWith("event:")) eventName = line.slice(6).trim();
            if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
          }
          const data = dataLines.join("\n");
          if (eventName === "endpoint" && data) {
            endpoint = new URL(data, url).toString();
            continue;
          }
          if (!data) continue;
          try {
            const message = JSON.parse(data) as Record<string, unknown>;
            const id = typeof message.id === "number" ? message.id : null;
            if (id !== null && pending.has(id)) {
              const waiter = pending.get(id)!;
              pending.delete(id);
              const error = rpcError(message);
              if (error) waiter.reject(new Error(error));
              else waiter.resolve(rpcResult(message));
            }
          } catch {
            /* evento não-JSON: ignora */
          }
        }
      }
      for (const waiter of pending.values()) waiter.reject(new Error("stream MCP encerrou"));
    })();
    pump.catch(() => null);

    // Espera o endpoint (com teto).
    const deadline = Date.now() + TIMEOUT_MS;
    while (!endpoint && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    if (!endpoint) throw new Error("servidor MCP (SSE) não anunciou endpoint");
    const guarded = assertPublicHttpUrl(endpoint);
    if (!guarded.ok) throw new Error("endpoint SSE recusado pelo egress guard");

    const call = async (method: string, params: Record<string, unknown>) => {
      const id = nextId++;
      const promise = new Promise<unknown>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        setTimeout(() => {
          if (pending.delete(id)) reject(new Error("tempo esgotado esperando o servidor MCP"));
        }, TIMEOUT_MS);
      });
      const postHeaders: Record<string, string> = { "Content-Type": "application/json" };
      if (secret) postHeaders.Authorization = `Bearer ${secret}`;
      const postRes = await fetchFn(guarded.url, {
        method: "POST",
        headers: postHeaders,
        body: JSON.stringify(rpcRequest(id, method, params)),
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (postRes.status >= 400) {
        pending.delete(id);
        throw new Error(`servidor MCP (SSE) respondeu HTTP ${postRes.status}`);
      }
      return promise;
    };

    await call("initialize", INITIALIZE_PARAMS);
    return await run(call);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function withSession<T>(
  url: string,
  secret: string | null,
  fetchFn: FetchFn,
  run: (call: (method: string, params: Record<string, unknown>) => Promise<unknown>) => Promise<T>
): Promise<{ transport: "streamable_http" | "sse"; value: T }> {
  const guarded = assertPublicHttpUrl(url);
  if (!guarded.ok) throw new Error(`URL recusada: ${guarded.reason}`);
  try {
    const session = new McpHttpSession(guarded.url, secret, fetchFn);
    await session.initialize();
    const value = await run((method, params) => session.request(method, params));
    return { transport: "streamable_http", value };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Credencial recusada e erro de protocolo não melhoram no SSE.
    if (/401\/403|recusou:/.test(message)) throw error;
    const value = await viaSse(guarded.url, secret, fetchFn, run);
    return { transport: "sse", value: value as T };
  }
}

function toClientError(error: unknown): McpClientError {
  const message =
    error instanceof Error ? error.message : "falha ao falar com o servidor MCP";
  const friendly = /abort|timeout|tempo esgotado/i.test(message)
    ? "Tempo esgotado falando com o servidor MCP. Ele está no ar?"
    : message.slice(0, 400);
  return { ok: false, code: "MCP_UNREACHABLE", message: friendly };
}

/** Conecta e lista as ferramentas reais do servidor. */
export async function listCustomMcpTools(
  url: string,
  secret: string | null,
  fetchFn: FetchFn = fetch
): Promise<McpListToolsResult> {
  try {
    const { transport, value } = await withSession(url, secret, fetchFn, async (call) => {
      const result = (await call("tools/list", {})) as Record<string, unknown> | null;
      return sanitizeMcpTools(result?.tools);
    });
    return { ok: true, transport, tools: value };
  } catch (error) {
    return toClientError(error);
  }
}

const PROBE_TIMEOUT_MS = 6_000;

export type McpProbeResult = {
  kind: McpProbeKind;
  status: number | null;
  message: string;
};

/**
 * Sonda leve de um candidato a endpoint MCP (autocompletar): um
 * `initialize` curto classifica conectado / pede autenticação / não é
 * MCP aqui / inalcançável. Redirect recusado e egress guard em toda
 * URL, como no resto do cliente.
 */
export async function probeCustomMcpEndpoint(
  url: string,
  secret: string | null,
  fetchFn: FetchFn = fetch
): Promise<McpProbeResult> {
  const guarded = assertPublicHttpUrl(url);
  if (!guarded.ok) {
    return { kind: "not_mcp", status: null, message: `URL recusada: ${guarded.reason}` };
  }
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
  };
  if (secret) headers.Authorization = `Bearer ${secret}`;
  try {
    const res = await fetchFn(guarded.url, {
      method: "POST",
      headers,
      body: JSON.stringify(rpcRequest(1, "initialize", INITIALIZE_PARAMS)),
      redirect: "error",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    const body = await res.text().catch(() => "");
    if (res.status === 401 || res.status === 403) {
      return {
        kind: "auth_required",
        status: res.status,
        message: "O servidor pede autenticação/autorização.",
      };
    }
    if (res.ok) {
      const message = parseMcpResponseBody(body, res.headers.get("content-type") ?? "");
      const isRpc =
        message !== null &&
        typeof message === "object" &&
        (message as Record<string, unknown>).jsonrpc === "2.0";
      if (isRpc) return { kind: "connected", status: res.status, message: "Endpoint MCP respondeu." };
      return { kind: "not_mcp", status: res.status, message: "Respondeu, mas não como MCP." };
    }
    // SSE legado: POST pode dar 404/405; o GET abre o stream de eventos.
    if (res.status === 404 || res.status === 405) {
      const sseHeaders: Record<string, string> = { Accept: "text/event-stream" };
      if (secret) sseHeaders.Authorization = `Bearer ${secret}`;
      const sse = await fetchFn(guarded.url, {
        headers: sseHeaders,
        redirect: "error",
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      }).catch(() => null);
      if (sse) {
        const contentType = sse.headers.get("content-type") ?? "";
        await sse.body?.cancel().catch(() => null);
        if (sse.status === 401 || sse.status === 403) {
          return { kind: "auth_required", status: sse.status, message: "O servidor pede autenticação/autorização." };
        }
        if (sse.ok && contentType.includes("text/event-stream")) {
          return { kind: "connected", status: sse.status, message: "Endpoint MCP (SSE) respondeu." };
        }
      }
    }
    return {
      kind: "not_mcp",
      status: res.status,
      message: `HTTP ${res.status} neste caminho.`,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      kind: "unreachable",
      status: null,
      message: /abort|timeout/i.test(message)
        ? "Tempo esgotado sondando o servidor."
        : message.slice(0, 200),
    };
  }
}

export type McpResolveResult =
  | { ok: true; url: string; probe: McpProbeResult; tried: string[] }
  | { ok: false; tried: string[]; lastMessage: string };

/**
 * Descobre o endpoint a partir do domínio: sonda os caminhos comuns
 * em ordem e fica com o primeiro que responde como MCP (conectado ou
 * pedindo autenticação). Nenhum respondeu = erro honesto com o que
 * foi tentado, sem registrar endereço inventado.
 */
export async function resolveCustomMcpEndpoint(
  url: string,
  secret: string | null,
  fetchFn: FetchFn = fetch
): Promise<McpResolveResult> {
  const candidates = mcpEndpointCandidates(url);
  const tried: string[] = [];
  let lastMessage = "Nenhum caminho respondeu como MCP.";
  for (const candidate of candidates) {
    tried.push(candidate);
    const probe = await probeCustomMcpEndpoint(candidate, secret, fetchFn);
    if (probe.kind === "connected" || probe.kind === "auth_required") {
      return { ok: true, url: candidate, probe, tried };
    }
    lastMessage = probe.message;
  }
  return { ok: false, tried, lastMessage };
}

/** Chama uma ferramenta. Gate de escrita é responsabilidade do serviço. */
export async function callCustomMcpToolRaw(
  url: string,
  secret: string | null,
  toolName: string,
  args: Record<string, unknown>,
  fetchFn: FetchFn = fetch
): Promise<McpCallToolResult> {
  try {
    const { transport, value } = await withSession(url, secret, fetchFn, (call) =>
      call("tools/call", { name: toolName, arguments: args })
    );
    return { ok: true, transport, result: value };
  } catch (error) {
    return toClientError(error);
  }
}
