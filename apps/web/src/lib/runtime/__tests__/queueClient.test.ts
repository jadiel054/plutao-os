import { describe, expect, it, vi } from "vitest";
import {
  formatQueueError,
  formatQueueProcessSummary,
  parseQueueErrorBody,
  summarizeQueueProcessResponse,
} from "../queueClient";
import {
  classifyRuntimeQueueError,
  extractSqlState,
  queueErrorFromException,
  runtimeQueueErrorResponse,
  safeJsonResponse,
} from "../runtimeJobErrors";

describe("parseQueueErrorBody", () => {
  it("usa o corpo JSON tipado do servidor (código, mensagem, retryable, referência)", () => {
    expect(
      parseQueueErrorBody(503, {
        ok: false,
        code: "QUEUE_SCHEMA_MISMATCH",
        message: "O banco não tem o schema esperado pela fila (migration pendente).",
        retryable: false,
        reference: "q_abc123",
      })
    ).toEqual({
      code: "QUEUE_SCHEMA_MISMATCH",
      message: "O banco não tem o schema esperado pela fila (migration pendente).",
      retryable: false,
      reference: "q_abc123",
    });
  });

  it("não quebra com HTML/texto de erro do framework (fallback por status)", () => {
    const error = parseQueueErrorBody(500, "<html>Internal Server Error</html>");
    expect(error.code).toBe("QUEUE_UNAVAILABLE");
    expect(error.retryable).toBe(true);
    expect(error.message).not.toContain("<html>");
  });

  it("normaliza mensagem com quebras de linha e tamanho excessivo", () => {
    const error = parseQueueErrorBody(503, { code: "X", message: `linha1\nlinha2 ${"a".repeat(500)}` });
    expect(error.message.length).toBeLessThanOrEqual(240);
    expect(error.message).not.toContain("\n");
  });

  it("formatQueueError junta código, mensagem e referência", () => {
    expect(
      formatQueueError({ code: "QUEUE_UNAVAILABLE", message: "Fila fora", retryable: true, reference: "q_1" })
    ).toBe("QUEUE_UNAVAILABLE · Fila fora (ref q_1)");
  });
});

describe("summarizeQueueProcessResponse", () => {
  it("lê o resumo real do POST (processados, falhas, restantes)", () => {
    const parsed = summarizeQueueProcessResponse({
      processed: [
        { id: "job-1", status: "SUCCEEDED" },
        { id: "job-2", status: "FAILED", error: "MODEL_CALL_FAILED" },
      ],
      summary: { processed: 2, succeeded: 1, failed: 1, cancelled: 0, requeued: 0, remaining: 3 },
      recovery: { recovered: [{}], failed: [], stalePending: { count: 2, oldestAvailableAt: null } },
    });

    expect(parsed.summary).toEqual({
      processed: 2,
      succeeded: 1,
      failed: 1,
      cancelled: 0,
      requeued: 0,
      remaining: 3,
    });
    expect(parsed.entries[1]).toMatchObject({ id: "job-2", status: "FAILED", error: "MODEL_CALL_FAILED" });
    expect(parsed.recovery).toEqual({ recovered: 1, failed: 0, stalePending: 2 });
    expect(formatQueueProcessSummary(parsed.summary)).toBe(
      "Processados 2 · falhas 1 · ok 1 · restantes 3"
    );
  });

  it("sem resumo do servidor, deriva das entradas e deixa restantes como desconhecido", () => {
    const parsed = summarizeQueueProcessResponse({ processed: [{ id: "a", status: "PENDING" }] });
    expect(parsed.summary).toMatchObject({ processed: 1, requeued: 1, remaining: null });
    expect(parsed.recovery).toBeNull();
    expect(formatQueueProcessSummary(parsed.summary)).toContain("restantes ?");
  });
});

describe("runtimeJobErrors", () => {
  it("extrai SQLSTATE da cadeia de cause", () => {
    const error = new Error("wrapper", { cause: { code: "42P01", message: "relation does not exist" } });
    expect(extractSqlState(error)).toBe("42P01");
  });

  it("classifica tabela ausente como schema mismatch (não retryable)", () => {
    const classified = classifyRuntimeQueueError({ code: "42P01" });
    expect(classified).toMatchObject({ code: "QUEUE_SCHEMA_MISMATCH", retryable: false, status: 503 });
    expect(classified.message).toContain("0024");
  });

  it("classifica migration 0035 pendente (NOT NULL em mission_id)", () => {
    const classified = classifyRuntimeQueueError({ code: "23502" });
    expect(classified.code).toBe("QUEUE_SCHEMA_MISMATCH");
    expect(classified.message).toContain("0035");
  });

  it("classifica falha de conexão como retryable", () => {
    expect(classifyRuntimeQueueError({ code: "08006" })).toMatchObject({
      code: "QUEUE_UNAVAILABLE",
      retryable: true,
    });
  });

  it("resposta de erro é sempre JSON, mesmo se NextResponse falhar na serialização", async () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const res = runtimeQueueErrorResponse({
      code: "PROCESS_FAILED",
      reference: "p_test",
      extra: { circular },
    });
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.status).toBe(500);
  });

  it("safeJsonResponse cai para Response cru quando o payload não serializa (BigInt)", async () => {
    const res = safeJsonResponse({ value: BigInt(1) }, 200);
    expect(res.headers.get("content-type")).toContain("application/json");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: false, code: "UNEXPECTED" });
    expect(res.status).toBe(500);
  });

  it("queueErrorFromException nunca vaza a mensagem crua do banco", async () => {
    const error = new Error("password authentication failed for user postgresql://user:secret@host/db");
    const res = queueErrorFromException({ scope: "test", reference: "q_x", error });
    const body = (await res.json()) as Record<string, unknown>;
    expect(JSON.stringify(body)).not.toContain("secret");
    expect(body).toMatchObject({ ok: false, retryable: true });
  });

  it("não imprime segredos no console", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    queueErrorFromException({
      scope: "test",
      reference: "q_y",
      error: new Error("connect failed postgresql://user:supersecret@host/db"),
    });
    const logged = spy.mock.calls.map((args) => args.join(" ")).join("\n");
    spy.mockRestore();
    expect(logged).toContain("q_y");
    expect(logged).not.toContain("supersecret");
  });
});
