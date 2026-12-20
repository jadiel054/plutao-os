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
        captured.push(...built);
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
    expect(captured).toHaveLength(1);
    const { sql, params } = captured[0];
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

  it("claim vira delivered (não apaga) só em linha ainda queued", async () => {
    const { port, captured } = capturingPort();
    await port.claimQueued(CONV, ITEM);
    const { sql } = captured[0];
    expect(sql).toMatch(/update "messages"/i);
    expect(sql).not.toMatch(/delete from/i);
    expect(sql).toMatch(/delivered/);
    expect(sql).toMatch(/queueState' = 'queued'/);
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
