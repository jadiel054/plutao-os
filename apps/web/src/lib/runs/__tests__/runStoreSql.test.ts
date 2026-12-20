/**
 * SQL gerado pelo DrizzleRunStore (produção Neon HTTP): a escrita
 * evento+status+gate vai num único batch transacional, com CAS em
 * (epoch, status, last_seq) e inserts gated no estado pós-CAS.
 * A execução real do SQL é provada no teste pg (RUN_PG_TESTS=1).
 */
import { describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/neon-http";
import type { Db } from "@plutao/db";
import { DrizzleRunStore } from "../runStore";

const RUN_ID = "11111111-1111-4111-8111-111111111111";
const EVENT_ID = "22222222-2222-4222-8222-222222222222";
const GATE_ID = "33333333-3333-4333-8333-333333333333";

type BuiltQuery = { sql: string; params: unknown[] };

function capturingStore() {
  const captured: BuiltQuery[] = [];
  // Cliente Neon mock: captura as queries do batch transacional sem rede.
  const client = Object.assign(
    (sql: string, params: unknown[]) => ({ sql, params }),
    {
      transaction: async (built: BuiltQuery[]) => {
        captured.push(...built);
        return built.map(() => ({
          rows: [[RUN_ID]],
          fields: [{ name: "id" }],
          rowCount: 1,
          command: "UPDATE",
          rowAsArray: true,
        }));
      },
    }
  );
  const db = drizzle(client as never);
  return { store: new DrizzleRunStore(db as unknown as Db), captured };
}

function toSql(queries: BuiltQuery[]): string[] {
  return queries.map((q) => q.sql);
}

describe("commitAppend gera batch transacional com CAS", () => {
  it("gate_opened: update CAS + insert evento gated + insert gate gated", async () => {
    const { store, captured } = capturingStore();
    const result = await store.commitAppend({
      runId: RUN_ID,
      expectedEpoch: 1,
      expectedStatus: "running",
      expectedLastSeq: 3,
      advanceEpoch: false,
      newStatus: "waiting_user",
      event: {
        id: EVENT_ID,
        type: "gate_opened",
        actor: "harness",
        correlationId: "step-1",
        idempotencyKey: "step-1:gate_opened",
        payload: { gateKind: "login_password", platform: "kiwify.com.br" },
      },
      gateOp: {
        kind: "open",
        gate: {
          id: GATE_ID,
          kind: "login_password",
          platform: "kiwify.com.br",
          origin: "https://dashboard.kiwify.com.br",
          accountLabel: null,
          expiresAt: null,
        },
      },
    });
    expect(result.committed).toBe(true);
    expect(captured).toHaveLength(3);
    const [update, insertEvent, insertGate] = toSql(captured);
    expect(update).toMatch(/^update "runs" set/);
    expect(update).toContain('"epoch" =');
    expect(update).toContain('"last_seq" =');
    expect(insertEvent).toMatch(/^insert into "run_events"/);
    expect(insertEvent).toContain("select");
    expect(insertEvent).toContain('from "runs"');
    expect(insertEvent).toContain(
      'insert into "run_events" ("id", "run_id", "epoch", "seq", "type", "actor", "correlation_id", "idempotency_key", "payload", "created_at")'
    );
    expect(insertGate).toMatch(/^insert into "gates"/);
    expect(insertGate).toContain(
      'insert into "gates" ("id", "run_id", "epoch", "kind", "platform", "origin", "account_label", "status", "expires_at", "resolved_at", "created_at", "updated_at")'
    );
    expect(insertGate).toContain('from "runs"');
  });

  it("gate close: update do gate gated por exists no estado pós-CAS", async () => {
    const { store, captured } = capturingStore();
    await store.commitAppend({
      runId: RUN_ID,
      expectedEpoch: 1,
      expectedStatus: "waiting_user",
      expectedLastSeq: 4,
      advanceEpoch: false,
      newStatus: "running",
      event: {
        id: EVENT_ID,
        type: "gate_resolved",
        actor: "user",
        correlationId: null,
        idempotencyKey: null,
        payload: {},
      },
      gateOp: { kind: "close", gateId: GATE_ID, status: "resolved" },
    });
    const sqls = toSql(captured);
    expect(sqls).toHaveLength(3);
    expect(sqls[2]).toMatch(/^update "gates" set/);
    expect(sqls[2]).toContain("exists");
  });
});
