/**
 * Teste de integração da CADEIA de criação no Chat contra PostgreSQL real.
 * Rodam apenas quando RUN_PG_TESTS=1 (job dedicado no CI com serviço postgres:17).
 *
 * Percorre, com o código REAL (sem reconstrução manual da cadeia):
 *   pedido → handleChatBuildRequest (plano gerado por modelo mockado) →
 *   gate persistido → approveGate (real) → enqueueChatBuildJob (real) →
 *   parse/resolve do worker (real) → runChatBuildFlow (real) — verificando
 *   que o pedido original e o plano aprovado chegam ao prompt do agente.
 *
 * Limite deliberado: a rota HTTP api/gates/[id] e o loop do cron do worker
 * (claim/lease do NextRequest) não são exercitados aqui — exigiriam servidor
 * HTTP no job de CI. Toda a lógica de domínio chamada por eles é real e é
 * exatamente o que a rota/worker invocam.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { drizzle, type NodePgClient } from "drizzle-orm/node-postgres";

const env = vi.hoisted(() => ({ db: null as unknown as object }));
const chatCompletionMock = vi.fn();

vi.mock("@/lib/db", () => ({ getDb: () => env.db }));
vi.mock("@plutao/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@plutao/db")>();
  return { ...actual, createDb: () => env.db };
});
vi.mock("@/lib/runtime/model/client", () => ({
  chatCompletion: (...args: unknown[]) => chatCompletionMock(...args),
}));
vi.mock("@/lib/chat/computer", () => ({
  emitComputerState: async () => {},
  getComputerController: async () => null,
  tryAcquireConversationBuild: () => true,
  releaseConversationBuild: () => {},
}));
vi.mock("@/lib/computer/sessionManager", () => ({
  computerSessions: {
    durableControllerState: async () => "agent",
    activeFor: () => null,
  },
}));
vi.mock("@/lib/events/appendConversationEvent", () => ({
  emitAction: async () => {},
  emitObservation: async () => {},
}));

import {
  enqueueChatBuildJob,
  handleChatBuildRequest,
  parseChatBuildJobPayload,
  resolveChatBuildRunContext,
} from "@/lib/chat/buildJobs";
import { runChatBuildFlow } from "@/lib/chat/buildRunner";
import type { ChatBuildPlan } from "@/lib/chat/buildPlan";
import { approveGate, getWriteGate } from "@/lib/connectors/gates";

const RUN = process.env.RUN_PG_TESTS === "1";
const d = RUN ? describe : describe.skip;

let pool: Pool;

const BOOTSTRAP = [
  'CREATE TABLE IF NOT EXISTS "users" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL);',
  'CREATE TABLE IF NOT EXISTS "missions" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL, "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade);',
  `CREATE TABLE IF NOT EXISTS "write_gates" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
    "mission_id" uuid REFERENCES "missions"("id") ON DELETE SET NULL,
    "execution_id" uuid,
    "provider" text NOT NULL,
    "capability" text NOT NULL,
    "target" text NOT NULL,
    "summary" text NOT NULL,
    "payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
    "payload_hash" text,
    "content_preview" text,
    "status" text DEFAULT 'pending' NOT NULL,
    "decision" text,
    "result" jsonb,
    "error" text,
    "decided_at" timestamp with time zone,
    "consumed_at" timestamp with time zone,
    "consumed_by" text,
    "executed_at" timestamp with time zone,
    "expires_at" timestamp with time zone NOT NULL,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT now() NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS "runtime_jobs" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
    "mission_id" uuid REFERENCES "missions"("id") ON DELETE set null,
    "execution_id" uuid,
    "kind" text DEFAULT 'mission_execution' NOT NULL,
    "status" text DEFAULT 'PENDING' NOT NULL,
    "payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
    "attempts" integer DEFAULT 0 NOT NULL,
    "max_attempts" integer DEFAULT 5 NOT NULL,
    "available_at" timestamp with time zone DEFAULT now() NOT NULL,
    "locked_at" timestamp with time zone,
    "lock_token" text,
    "last_error" text,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
    "completed_at" timestamp with time zone
  );`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "runtime_jobs_chat_build_active_uidx"
    ON "runtime_jobs" ("user_id", (payload->>'conversationId'))
    WHERE kind = 'chat_build' AND status IN ('PENDING', 'RUNNING', 'WAITING_APPROVAL');`,
].join("\n");

const USER_ID = randomUUID();
const CONV_ID = randomUUID();
const MODEL = { provider: "gemini" as const, apiKey: "k", model: "m", baseUrl: "http://127.0.0.1:9" };
const USER_TEXT = "crie um site de receitas com pagina inicial e pagina de contato";

const PLAN_JSON = JSON.stringify({
  objective: "site de receitas",
  scope: ["pagina inicial", "pagina de contato"],
  deliverables: ["index.html", "contato.html"],
  steps: ["escrever index.html", "escrever contato.html"],
  toolsNeeded: ["filesystem"],
  limitations: ["sem dominio proprio"],
});

beforeAll(async () => {
  if (!RUN) return;
  // Schema PRÓPRIO do teste: outros testes PG do mesmo banco criam uma
  // "write_gates" simplificada; isolando o search_path evitamos conflito de
  // bootstrap sem alterar os testes existentes.
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    options: "-c search_path=plutao_chat_build_test,public",
  });
  await pool.query('DROP SCHEMA IF EXISTS "plutao_chat_build_test" CASCADE');
  await pool.query('CREATE SCHEMA "plutao_chat_build_test"');
  await pool.query(BOOTSTRAP);
  await pool.query(
    'INSERT INTO "users" ("id") VALUES ($1) ON CONFLICT DO NOTHING',
    [USER_ID]
  );
  env.db = drizzle(pool as unknown as NodePgClient) as unknown as object;
});

beforeEach(async () => {
  if (!RUN) return;
  await pool.query('TRUNCATE "write_gates", "runtime_jobs", "missions" CASCADE');
  chatCompletionMock.mockReset();
});

afterAll(async () => {
  if (!RUN) return;
  await pool.end();
});

d("cadeia pedido → plano → gate → aprovação → job → worker (PostgreSQL real)", () => {
  it("pedido original e plano aprovado chegam ao runChatBuildFlow", async () => {
    // 1) chamada do planejador: modelo devolve o plano em JSON
    chatCompletionMock.mockResolvedValueOnce({ content: PLAN_JSON });

    const outcome = await handleChatBuildRequest({
      userId: USER_ID,
      conversationId: CONV_ID,
      userText: USER_TEXT,
      history: [],
      modelConfig: MODEL,
    });
    expect(outcome.mode).toBe("plan_created");
    if (outcome.mode !== "plan_created") throw new Error("esperava plan_created");

    // 2) gate PERSISTIDO contém o pedido original e o plano
    const gate = await getWriteGate(outcome.gateId, USER_ID);
    expect(gate).not.toBeNull();
    expect(gate?.status).toBe("pending");
    const gatePayload = (gate?.payload ?? {}) as {
      userText?: string;
      plan?: ChatBuildPlan | null;
      conversationId?: string;
    };
    expect(gatePayload.userText).toBe(USER_TEXT);
    expect(gatePayload.plan?.objective).toBe("site de receitas");
    expect(gatePayload.conversationId).toBe(CONV_ID);

    // 3) aprovação (approveGate REAL, como na rota api/gates/[id])
    const approved = await approveGate(outcome.gateId, USER_ID);
    expect(approved?.status).toBe("approved");

    // 4) enqueue (enqueueChatBuildJob REAL, com o payload do gate aprovado)
    const enqueued = await enqueueChatBuildJob({
      userId: USER_ID,
      conversationId: CONV_ID,
      gateId: gate!.id,
      plan: gatePayload.plan ?? null,
      userText: gatePayload.userText ?? "",
    });
    expect(enqueued.created).toBe(true);

    // 5) worker: payload lido do BANCO e contexto resolvido (código real)
    const jobRows = await pool.query(
      'SELECT "payload", "kind", "status" FROM "runtime_jobs" WHERE "id" = $1',
      [enqueued.job.id]
    );
    expect(jobRows.rows).toHaveLength(1);
    expect(jobRows.rows[0].kind).toBe("chat_build");
    const jobPayload = parseChatBuildJobPayload(jobRows.rows[0].payload);
    expect(jobPayload).not.toBeNull();
    const ctx = resolveChatBuildRunContext(jobPayload!);
    expect(ctx).not.toBeNull();
    expect(ctx!.userText).toBe(USER_TEXT);
    expect(ctx!.planText).toContain("Objetivo: site de receitas");
    expect(ctx!.planText).toContain("escrever contato.html");

    // 6) runChatBuildFlow (real) recebe o contexto e o expõe ao modelo
    chatCompletionMock
      .mockResolvedValueOnce({
        content: "",
        toolProposal: {
          name: "filesystem",
          input: JSON.stringify({ action: "write", payload: { path: "index.html", content: "<h1>receitas</h1>" } }),
        },
      })
      .mockResolvedValueOnce({ content: "pronto", toolProposal: null });
    const flow = await runChatBuildFlow({
      userId: USER_ID,
      // conversationId null isola o sandbox/Computer (I/O de storage) sem
      // alterar o caminho de prompt testado; o worker real passa o ID real.
      conversationId: null,
      userText: ctx!.userText,
      planText: ctx!.planText ?? undefined,
      history: [],
      modelConfig: MODEL,
    });
    if (!flow.executed) throw new Error("esperava fluxo executado");
    expect(flow.status).toBe("completed");
    const msgs = chatCompletionMock.mock.calls[1][1] as Array<{ role: string; content: string }>;
    const joined = msgs.map((m) => m.content).join("\n");
    expect(joined).toContain(USER_TEXT);
    expect(joined).toContain("PLANO APROVADO");
    expect(joined).toContain("escrever contato.html");
  });

  it("idempotência: segundo enqueue na mesma conversa não duplica o job ativo", async () => {
    chatCompletionMock.mockResolvedValueOnce({ content: PLAN_JSON });
    const outcome = await handleChatBuildRequest({
      userId: USER_ID,
      conversationId: CONV_ID,
      userText: USER_TEXT,
      history: [],
      modelConfig: MODEL,
    });
    if (outcome.mode !== "plan_created") throw new Error("esperava plan_created");
    const gate = await getWriteGate(outcome.gateId, USER_ID);
    await approveGate(outcome.gateId, USER_ID);
    const gatePayload = (gate?.payload ?? {}) as { plan?: null; userText?: string };
    const first = await enqueueChatBuildJob({
      userId: USER_ID,
      conversationId: CONV_ID,
      gateId: gate!.id,
      plan: gatePayload.plan ?? null,
      userText: gatePayload.userText ?? "",
    });
    const second = await enqueueChatBuildJob({
      userId: USER_ID,
      conversationId: CONV_ID,
      gateId: gate!.id,
      plan: null,
      userText: gatePayload.userText ?? "",
    });
    expect(second.created).toBe(false);
    expect(second.job.id).toBe(first.job.id);
    const count = await pool.query(
      `SELECT count(*)::int AS n FROM "runtime_jobs" WHERE "user_id" = $1 AND "kind" = 'chat_build'`,
      [USER_ID]
    );
    expect(count.rows[0].n).toBe(1);
  });
});
