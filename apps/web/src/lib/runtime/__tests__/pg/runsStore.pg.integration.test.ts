/**
 * Teste de integração (RUN_PG_TESTS=1): Fatia A em PostgreSQL real —
 * aplica a migration 0057 (o arquivo de verdade), cria run, abre/fecha
 * gate, prova fencing de época, idempotência, índice parcial de 1 gate
 * pending e fold = cache. Fica neste diretório porque é o que o job
 * `integration` do CI executa.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { drizzle, type NodePgClient } from "drizzle-orm/node-postgres";
import type { Db } from "@plutao/db";
import {
  appendRunEvent,
  closeGate,
  createRun,
  foldPersistedRun,
  openGate,
  DrizzleRunStore,
} from "@/lib/runs/runStore";
import { StaleRunEpochError } from "@plutao/domain";

const RUN = process.env.RUN_PG_TESTS === "1";
const d = RUN ? describe : describe.skip;

let pool: Pool;
let store: DrizzleRunStore;
const userId = randomUUID();
const conversationId = randomUUID();
const createdRunIds: string[] = [];

beforeAll(async () => {
  if (!RUN) return;
  pool = new Pool({ connectionString: process.env.DATABASE_URL });
  await pool.query(
    [
      "CREATE TABLE IF NOT EXISTS users (id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL);",
      "CREATE TABLE IF NOT EXISTS agents (id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL, user_id uuid);",
      "CREATE TABLE IF NOT EXISTS conversations (id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL, user_id uuid REFERENCES users(id) ON DELETE cascade);",
    ].join("\n")
  );
  const migration = readFileSync(
    path.resolve(
      process.cwd(),
      "packages/db/drizzle/0057_runs_run_events_gates.sql"
    ),
    "utf8"
  );
  await pool.query(migration);
  // Idempotente: aplicar de novo não quebra.
  await pool.query(migration);
  await pool.query("INSERT INTO users (id) VALUES ($1) ON CONFLICT DO NOTHING", [
    userId,
  ]);
  await pool.query(
    "INSERT INTO conversations (id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
    [conversationId, userId]
  );
  store = new DrizzleRunStore(
    drizzle(pool as unknown as NodePgClient) as unknown as Db
  );
});

afterAll(async () => {
  if (!RUN) return;
  for (const runId of createdRunIds) {
    await pool.query("DELETE FROM runs WHERE id = $1", [runId]);
  }
  await pool.query("DELETE FROM conversations WHERE id = $1", [conversationId]);
  await pool.query("DELETE FROM users WHERE id = $1", [userId]);
  await pool.end();
});

d("runs/run_events/gates em PostgreSQL real (0057)", () => {
  it("cria run, abre/fecha gate e o fold bate com o cache", async () => {
    const run = await createRun(store, {
      userId,
      botId: null,
      conversationId,
      objective: "ver produtos na Kiwify (pg)",
      createdBy: "user",
    });
    createdRunIds.push(run.id);
    expect(run.status).toBe("running");

    const { gate } = await openGate(store, {
      runId: run.id,
      epoch: 1,
      kind: "login_password",
      platform: "dashboard.kiwify.com.br",
      origin: "https://dashboard.kiwify.com.br",
    });
    expect(gate.status).toBe("pending");
    expect((await store.getRun(run.id))!.status).toBe("waiting_user");

    // Índice parcial: segundo gate pending direto no banco é recusado.
    await expect(
      pool.query(
        "INSERT INTO gates (run_id, epoch, kind, status) VALUES ($1, 1, 'challenge', 'pending')",
        [run.id]
      )
    ).rejects.toThrow(/unique|duplicate/i);

    await closeGate(store, { runId: run.id, epoch: 1, outcome: "resolved" });
    const current = await store.getRun(run.id);
    expect(current!.status).toBe("running");
    const fold = await foldPersistedRun(store, run.id);
    expect(fold.status).toBe(current!.status);
    expect(fold.lastSeq).toBe(current!.lastSeq);
    expect(fold.pendingGateKind).toBeNull();
  });

  it("fencing: época velha rejeitada e descartada registrada", async () => {
    const active = await store.findActiveRunForConversation(conversationId);
    expect(active).not.toBeNull();
    await appendRunEvent(store, {
      runId: active!.id,
      epoch: active!.epoch,
      type: "plan_updated",
      advanceEpoch: true,
      payload: { objective: "redirecionado" },
    });
    await expect(
      appendRunEvent(store, {
        runId: active!.id,
        epoch: active!.epoch,
        type: "tool_started",
        actor: "tool",
      })
    ).rejects.toBeInstanceOf(StaleRunEpochError);
    const events = await store.listEvents(active!.id);
    expect(events.some((e) => e.payload.discarded === true)).toBe(true);
  });

  it("idempotência e concorrência: seq monotônico sem duplicar", async () => {
    const active = await store.findActiveRunForConversation(conversationId);
    expect(active).not.toBeNull();
    const epoch = active!.epoch;
    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        appendRunEvent(store, {
          runId: active!.id,
          epoch,
          type: "observation",
          payload: { i },
          idempotencyKey: `pg-obs-${i}`,
        })
      )
    );
    const dup = await appendRunEvent(store, {
      runId: active!.id,
      epoch,
      type: "observation",
      payload: { i: 0 },
      idempotencyKey: "pg-obs-0",
    });
    expect(dup.duplicate).toBe(true);
    const events = await store.listEvents(active!.id);
    const seqs = events.map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
    const fold = await foldPersistedRun(store, active!.id);
    const current = await store.getRun(active!.id);
    expect(fold.lastSeq).toBe(current!.lastSeq);
    expect(fold.status).toBe(current!.status);
  });
});
