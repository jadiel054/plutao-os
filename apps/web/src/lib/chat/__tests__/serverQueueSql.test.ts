/**
 * FATIA E — SQL gerado pela porta Drizzle da fila: insert atômico com
 * teto + idempotência na mesma instrução, delete/promote só de linha
 * ainda queued. Captura via cliente Neon mock (sem rede); execução
 * real é provada na bateria/pg.
 */
import { describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/neon-http";
import type { Db } from "@plutao/db";
import { DrizzleServerQueueMessages } from "../serverQueueServer";

const CONV = "22222222-2222-4222-8222-222222222222";
const ITEM = "33333333-3333-4333-8333-333333333333";

type BuiltQuery = { sql: string; params: unknown[] };

function capturingPort() {
  const captured: BuiltQuery[] = [];
  const client = Object.assign(
    async (sql: string, params: unknown[]) => {
      captured.push({ sql, params });
      return { rows: [], fields: [], rowCount: 0, command: "SELECT", rowAsArray: false };
    },
    {
      transaction: async (built: BuiltQuery[]) => {
        // No neon real, clientQuery é preguiçoso e só o transaction
        // executa; aqui o mock já capturou na chamada — não duplicar
        // (built chega como promises, sem sql).
        captured.push(
          ...built.filter((q) => q && typeof q.sql === "string")
        );
        return built.map(() => ({
          rows: [],
          fields: [],
          rowCount: 0,
          command: "SELECT",
          rowAsArray: true,
        }));
      },
    }
  );
  const db = drizzle(client as never);
  return { port: new DrizzleServerQueueMessages(db as unknown as Db), captured };
}

describe("SQL da fila no servidor", () => {
  it("insert só grava abaixo do teto e sem clientId duplicado na fila", async () => {
    const { port, captured } = capturingPort();
    const inserted = await port.insertQueuedIfAllowed({
      id: ITEM,
      conversationId: CONV,
      text: "mensagem íntegra",
      metadata: { queueState: "queued", queueMode: "steer", clientId: "c-1", queuedAt: "2026-12-20T00:00:00.000Z" },
      clientId: "c-1",
      cap: 3,
    });
    expect(inserted).toBeNull(); // mock não devolve linha
    // Transação (batch): lock por conversa ANTES do insert-select.
    expect(captured).toHaveLength(2);
    expect(captured[0].sql).toMatch(/pg_advisory_xact_lock\(hashtext\(/i);
    expect(captured[0].params).toContain(CONV);
    const { sql, params } = captured[1];
    expect(sql).toMatch(/insert into "messages"/i);
    expect(sql).toMatch(/select count\(\*\) from messages m/i);
    expect(sql).toMatch(/queueState' = 'queued'/);
    expect(sql).toMatch(/not exists/i);
    expect(sql).toMatch(/clientId'/);
    expect(params).toContain("mensagem íntegra");
    expect(params).toContain("c-1");
    expect(params).toContain(3);
  });

  it("delete (claim/discard) só apaga linha ainda queued da conversa", async () => {
    const { port, captured } = capturingPort();
    await port.deleteQueued(CONV, ITEM);
    const { sql } = captured[0];
    expect(sql).toMatch(/delete from "messages"/i);
    expect(sql).toMatch(/queueState' = 'queued'/);
    expect(sql).toMatch(/returning/i);
  });

  it("claim vira delivered (não apaga) só em linha ainda queued, com lease", async () => {
    const { port, captured } = capturingPort();
    await port.claimQueued(CONV, ITEM, {
      claimedAt: "2026-12-22T19:00:00.000Z",
      claimExpiresAt: "2026-12-22T19:02:00.000Z",
    });
    const { sql, params } = captured[0];
    expect(sql).toMatch(/update "messages"/i);
    expect(sql).not.toMatch(/delete from/i);
    expect(sql).toMatch(/delivered/);
    expect(sql).toMatch(/queueState' = 'queued'/);
    expect(sql).toMatch(/claimedAt/);
    expect(sql).toMatch(/claimExpiresAt/);
    expect(params).toContain("2026-12-22T19:00:00.000Z");
    expect(params).toContain("2026-12-22T19:02:00.000Z");
  });

  it("requeue só de delivered com lease vencido (paired nunca)", async () => {
    const { port, captured } = capturingPort();
    await port.requeueExpiredClaims(CONV, "2026-12-22T19:05:00.000Z");
    const { sql, params } = captured[0];
    expect(sql).toMatch(/update "messages"/i);
    expect(sql).toMatch(/queueState' = 'delivered'/);
    expect(sql).not.toMatch(/paired/);
    expect(sql).toMatch(/claimExpiresAt/);
    expect(sql).toMatch(/"queued"/);
    expect(params).toContain("2026-12-22T19:05:00.000Z");
  });

  it("stop grava sob o mesmo lock por conversa, antes do insert", async () => {
    const { port, captured } = capturingPort();
    await expect(
      port.insertStopMessageIfAbsent({
        id: ITEM,
        conversationId: CONV,
        content: "Parei a execução.",
        metadata: { origin: "stop", stopRunId: "run-1", stopRunIds: ["run-1"] },
        runIds: ["run-1"],
      })
    ).rejects.toMatchObject({ code: "stop_sem_registro" });
    // findExisting (select) + batch [lock, insert] + findExisting.
    const lockIdx = captured.findIndex((q) =>
      /pg_advisory_xact_lock\(hashtext\(/i.test(q.sql)
    );
    const insertIdx = captured.findIndex((q) => /insert into "messages"/i.test(q.sql));
    expect(lockIdx).toBeGreaterThanOrEqual(0);
    expect(insertIdx).toBe(lockIdx + 1);
    expect(captured[lockIdx].params).toContain(CONV);
    expect(captured[insertIdx].sql).toMatch(/not exists/i);
    expect(captured[insertIdx].sql).toMatch(/stopRunId/);
  });

  it("promote queue→steer só em linha ainda queued, via jsonb_set", async () => {
    const { port, captured } = capturingPort();
    await port.promoteQueuedToSteer(CONV, ITEM);
    const { sql } = captured[0];
    expect(sql).toMatch(/update "messages"/i);
    expect(sql).toMatch(/jsonb_set/);
    expect(sql).toMatch(/queueMode/);
    expect(sql).toMatch(/queueState' = 'queued'/);
  });
});
