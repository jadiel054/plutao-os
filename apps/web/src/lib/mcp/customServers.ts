/**
 * Servidores MCP personalizados (fatia 6, servidor).
 *
 * Registro real (antes o botão só mostrava toast), teste que lista as
 * ferramentas reais e chamada com Write Gate:
 *  - credencial opcional cifrada AES-256-GCM (padrão do cofre), nunca
 *    de volta ao cliente, decifrada só no uso;
 *  - leitura só para ferramenta anotada `readOnlyHint: true`;
 *  - escrita (ou sem anotação) sempre com card humano — capability na
 *    denylist de auto-aprovação, nem modo Total executa sozinho;
 *  - descrição/resultado de ferramenta é conteúdo não confiável,
 *    truncado antes de qualquer exibição/contexto;
 *  - sem a tabela (migration 0053 não aplicada): leitura devolve
 *    `tableExists: false`, escrita devolve erro tipado.
 */
import { and, desc, eq } from "drizzle-orm";
import { customMcpServers } from "@plutao/db";
import { getDb } from "@/lib/db";
import { canEncryptTokens, decryptToken, encryptToken } from "@/lib/connectors/crypto";
import { guardWrite } from "@/lib/connectors/writeGateGuard";
import { extractSqlState } from "@/lib/runtime/runtimeJobErrors";
import { callCustomMcpToolRaw, listCustomMcpTools } from "./customClient";
import {
  capabilityForMcpTool,
  formatMcpToolResult,
  sanitizeMcpTools,
  MCP_TOOL_CALL_READ,
  MCP_TOOL_CALL_WRITE,
  type CustomMcpServerRecord,
  type CustomMcpServersPayload,
  type CustomMcpState,
  type CustomMcpTransport,
} from "./customServersView";

function isMissingTableError(error: unknown): boolean {
  if (extractSqlState(error) === "42P01") return true;
  const text = error instanceof Error ? error.message : String(error ?? "");
  return /relation "?custom_mcp_servers"? does not exist/i.test(text);
}

type Row = typeof customMcpServers.$inferSelect;

function iso(value: Date | string | null): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

/** DTO público: sem segredo (nem cifrado). Exportado p/ teste. */
export function toCustomMcpServerRecord(row: Row): CustomMcpServerRecord {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    transport: (["streamable_http", "sse"].includes(row.transport)
      ? row.transport
      : "unknown") as CustomMcpTransport,
    state: (["connected", "error"].includes(row.state)
      ? row.state
      : "untested") as CustomMcpState,
    hasSecret: Boolean(row.secretEncrypted),
    tools: sanitizeMcpTools(
      (Array.isArray(row.tools) ? row.tools : []).map((t) => {
        const tool = (t ?? {}) as Record<string, unknown>;
        return {
          name: tool.name,
          description: tool.description,
          annotations: { readOnlyHint: tool.readOnly === true },
        };
      })
    ),
    lastError: row.lastError,
    lastTestedAt: iso(row.lastTestedAt),
    createdAt: iso(row.createdAt) ?? "",
    updatedAt: iso(row.updatedAt) ?? "",
  };
}

export async function listCustomMcpServers(
  userId: string
): Promise<CustomMcpServersPayload> {
  try {
    const rows = await getDb()
      .select()
      .from(customMcpServers)
      .where(eq(customMcpServers.userId, userId))
      .orderBy(desc(customMcpServers.createdAt));
    return { tableExists: true, servers: rows.map(toCustomMcpServerRecord) };
  } catch (error) {
    if (isMissingTableError(error)) return { tableExists: false, servers: [] };
    throw error;
  }
}

async function getRow(userId: string, id: string): Promise<Row | null> {
  const rows = await getDb()
    .select()
    .from(customMcpServers)
    .where(and(eq(customMcpServers.id, id), eq(customMcpServers.userId, userId)))
    .limit(1);
  return rows[0] ?? null;
}

export type RegisterResult =
  | { ok: true; server: CustomMcpServerRecord }
  | { ok: false; code: string; message: string };

export async function registerCustomMcpServer(
  userId: string,
  input: { name: string; url: string; secret: string | null }
): Promise<RegisterResult> {
  if (input.secret && !canEncryptTokens()) {
    return {
      ok: false,
      code: "ENCRYPTION_UNAVAILABLE",
      message: "Cifra indisponível no servidor. Nada foi salvo.",
    };
  }
  try {
    const existing = await getDb()
      .select({ id: customMcpServers.id })
      .from(customMcpServers)
      .where(
        and(eq(customMcpServers.userId, userId), eq(customMcpServers.url, input.url))
      )
      .limit(1);
    if (existing[0]) {
      return {
        ok: false,
        code: "ALREADY_REGISTERED",
        message: "Esse servidor já está registrado com essa URL.",
      };
    }
    const inserted = await getDb()
      .insert(customMcpServers)
      .values({
        userId,
        name: input.name,
        url: input.url,
        secretEncrypted: input.secret ? encryptToken(input.secret) : null,
      })
      .returning();
    return { ok: true, server: toCustomMcpServerRecord(inserted[0]!) };
  } catch (error) {
    if (isMissingTableError(error)) {
      return {
        ok: false,
        code: "TABLE_MISSING",
        message:
          "Registro de servidores MCP ainda não ativado (migration 0053 não aplicada). Nada foi salvo.",
      };
    }
    throw error;
  }
}

export async function deleteCustomMcpServer(
  userId: string,
  id: string
): Promise<{ ok: boolean; message?: string }> {
  try {
    const deleted = await getDb()
      .delete(customMcpServers)
      .where(and(eq(customMcpServers.id, id), eq(customMcpServers.userId, userId)))
      .returning({ id: customMcpServers.id });
    if (!deleted[0]) return { ok: false, message: "Servidor não encontrado." };
    return { ok: true };
  } catch (error) {
    if (isMissingTableError(error)) {
      return { ok: false, message: "Registro ainda não ativado (migration 0053)." };
    }
    throw error;
  }
}

function secretForUse(row: Row): string | null {
  if (!row.secretEncrypted) return null;
  try {
    return decryptToken(row.secretEncrypted);
  } catch {
    return null;
  }
}

export type TestResult =
  | { ok: true; server: CustomMcpServerRecord }
  | { ok: false; code: string; message: string; server?: CustomMcpServerRecord };

/** Testa de verdade: conecta, lista ferramentas e grava estado real. */
export async function testCustomMcpServer(
  userId: string,
  id: string,
  fetchFn: typeof fetch = fetch
): Promise<TestResult> {
  let row: Row | null;
  try {
    row = await getRow(userId, id);
  } catch (error) {
    if (isMissingTableError(error)) {
      return { ok: false, code: "TABLE_MISSING", message: "Registro ainda não ativado (migration 0053)." };
    }
    throw error;
  }
  if (!row) return { ok: false, code: "NOT_FOUND", message: "Servidor não encontrado." };

  const listed = await listCustomMcpTools(row.url, secretForUse(row), fetchFn);
  const now = new Date();
  if (!listed.ok) {
    const updated = await getDb()
      .update(customMcpServers)
      .set({ state: "error", lastError: listed.message, lastTestedAt: now, updatedAt: now })
      .where(eq(customMcpServers.id, id))
      .returning();
    return {
      ok: false,
      code: listed.code,
      message: listed.message,
      server: updated[0] ? toCustomMcpServerRecord(updated[0]) : undefined,
    };
  }
  const updated = await getDb()
    .update(customMcpServers)
    .set({
      state: "connected",
      transport: listed.transport,
      tools: listed.tools,
      lastError: null,
      lastTestedAt: now,
      updatedAt: now,
    })
    .where(eq(customMcpServers.id, id))
    .returning();
  return { ok: true, server: toCustomMcpServerRecord(updated[0]!) };
}

export type CallResult =
  | { ok: true; output: string }
  | { ok: false; code: string; message: string; gateId?: string };

/**
 * Chama ferramenta do servidor registrado.
 * Leitura anotada executa direto; escrita passa pelo Write Gate e só
 * executa com `gateId` aprovado (a rota de gates chama de volta aqui
 * com o payload persistido). Sem gate aprovado, devolve GATE_PENDING.
 */
export async function callCustomMcpTool(opts: {
  userId: string;
  serverId: string;
  toolName: string;
  args?: Record<string, unknown>;
  gateId?: string | null;
  missionId?: string | null;
  fetchFn?: typeof fetch;
}): Promise<CallResult> {
  let row: Row | null;
  try {
    row = await getRow(opts.userId, opts.serverId);
  } catch (error) {
    if (isMissingTableError(error)) {
      return { ok: false, code: "TABLE_MISSING", message: "Registro ainda não ativado (migration 0053)." };
    }
    throw error;
  }
  if (!row) return { ok: false, code: "NOT_FOUND", message: "Servidor MCP não encontrado." };

  const tools = toCustomMcpServerRecord(row).tools;
  const capability = capabilityForMcpTool(tools, opts.toolName);
  const args = opts.args ?? {};

  if (capability === MCP_TOOL_CALL_WRITE) {
    const guard = await guardWrite({
      userId: opts.userId,
      provider: "mcp",
      capability: MCP_TOOL_CALL_WRITE,
      target: `${row.name} · ${opts.toolName}`,
      summary: `Chamar a ferramenta "${opts.toolName}" do servidor MCP "${row.name}" (${row.url})`,
      payload: { serverId: row.id, serverName: row.name, toolName: opts.toolName, args },
      contentPreview: JSON.stringify(args).slice(0, 500),
      missionId: opts.missionId ?? null,
      gateId: opts.gateId ?? null,
    });
    if (guard.kind === "refused") {
      return { ok: false, code: guard.code, message: guard.error };
    }
    if (guard.kind === "gate_pending") {
      return {
        ok: false,
        code: "GATE_PENDING",
        message: guard.output,
        gateId: guard.gateId,
      };
    }
    const called = await callCustomMcpToolRaw(
      row.url,
      secretForUse(row),
      opts.toolName,
      args,
      opts.fetchFn
    );
    const output = called.ok ? formatMcpToolResult(called.result) : called.message;
    await guard.finalize({ ok: called.ok, output: called.ok ? output : null, error: called.ok ? null : output });
    return called.ok
      ? { ok: true, output }
      : { ok: false, code: called.code, message: called.message };
  }

  // Leitura anotada pelo servidor.
  void MCP_TOOL_CALL_READ;
  const called = await callCustomMcpToolRaw(
    row.url,
    secretForUse(row),
    opts.toolName,
    args,
    opts.fetchFn
  );
  return called.ok
    ? { ok: true, output: formatMcpToolResult(called.result) }
    : { ok: false, code: called.code, message: called.message };
}
