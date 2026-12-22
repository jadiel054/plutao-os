/**
 * TURNO IDEMPOTENTE (PR-2): claim atômico na linha pré-persistida.
 * Fake fiel da porta (mesmo predicado do UPDATE condicional) prova a
 * máquina de estados; SQL gerado prova a condição no Drizzle.
 */
import { describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/neon-http";
import type { Db } from "@plutao/db";
import {
  claimChatTurn,
  DrizzleChatTurnClaim,
  finishChatTurn,
  parseTurnClientId,
  TURN_EXECUTING_STALE_MS,
  type ChatTurnClaimPort,
  type TurnMessageRow,
} from "../turnClaim";

const CONV = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-22T12:00:00.000Z");

class FakeTurnPort implements ChatTurnClaimPort {
  row: TurnMessageRow | null;
  constructor(row: Partial<TurnMessageRow> | null) {
    this.row = row
      ? {
          id: "msg-1",
          queueState: "delivered",
          turnState: null,
          turnStartedAt: null,
          ...row,
        }
      : null;
  }
  async tryClaimTurn(input: {
    conversationId: string;
    clientId: string;
    nowIso: string;
    staleBeforeIso: string;
  }): Promise<string | null> {
    const row = this.row;
    if (!row) return null;
    const claimable =
      ((row.queueState === "queued" || row.queueState === "delivered") &&
        row.turnState === null) ||
      row.turnState === "released" ||
      (row.turnState === "executing" &&
        row.turnStartedAt !== null &&
        Date.parse(row.turnStartedAt) <= Date.parse(input.staleBeforeIso));
    if (!claimable) return null;
    row.queueState = "paired";
    row.turnState = "executing";
    row.turnStartedAt = input.nowIso;
    return row.id;
  }
  async findByClientId(): Promise<TurnMessageRow | null> {
    return this.row ? { ...this.row } : null;
  }
  async finishTurn(input: {
    outcome: "paired" | "released";
  }): Promise<boolean> {
    if (!this.row || this.row.turnState !== "executing") return false;
    this.row.queueState = "paired";
    this.row.turnState = input.outcome;
    return true;
  }
}

describe("claimChatTurn", () => {
  it("delivered → paired/executing no início (turno longo não redrena)", async () => {
    const port = new FakeTurnPort({});
    const result = await claimChatTurn({
      conversationId: CONV,
      clientId: "c-1",
      port,
      now: NOW,
    });
    expect(result).toEqual({ kind: "claimed", messageId: "msg-1" });
    expect(port.row).toMatchObject({
      queueState: "paired",
      turnState: "executing",
      turnStartedAt: NOW.toISOString(),
    });
  });

  it("duplicado concorrente → executing; já pareado → paired; sem linha → not_found", async () => {
    const executing = new FakeTurnPort({
      queueState: "paired",
      turnState: "executing",
      turnStartedAt: NOW.toISOString(),
    });
    await expect(
      claimChatTurn({ conversationId: CONV, clientId: "c-1", port: executing, now: NOW })
    ).resolves.toEqual({ kind: "executing" });

    const paired = new FakeTurnPort({ queueState: "paired", turnState: "paired" });
    await expect(
      claimChatTurn({ conversationId: CONV, clientId: "c-1", port: paired, now: NOW })
    ).resolves.toEqual({ kind: "paired" });

    const legacyPaired = new FakeTurnPort({ queueState: "paired", turnState: null });
    await expect(
      claimChatTurn({ conversationId: CONV, clientId: "c-1", port: legacyPaired, now: NOW })
    ).resolves.toEqual({ kind: "paired" });

    await expect(
      claimChatTurn({
        conversationId: CONV,
        clientId: "c-1",
        port: new FakeTurnPort(null),
        now: NOW,
      })
    ).resolves.toEqual({ kind: "not_found" });
  });

  it("executing velho (> teto) é reivindicável; released também", async () => {
    const stale = new FakeTurnPort({
      queueState: "paired",
      turnState: "executing",
      turnStartedAt: new Date(NOW.getTime() - TURN_EXECUTING_STALE_MS - 1).toISOString(),
    });
    await expect(
      claimChatTurn({ conversationId: CONV, clientId: "c-1", port: stale, now: NOW })
    ).resolves.toEqual({ kind: "claimed", messageId: "msg-1" });

    const port = new FakeTurnPort({});
    await claimChatTurn({ conversationId: CONV, clientId: "c-1", port, now: NOW });
    await expect(
      finishChatTurn({ conversationId: CONV, clientId: "c-1", outcome: "released", port })
    ).resolves.toBe(true);
    expect(port.row).toMatchObject({ queueState: "paired", turnState: "released" });
    await expect(
      claimChatTurn({ conversationId: CONV, clientId: "c-1", port, now: NOW })
    ).resolves.toEqual({ kind: "claimed", messageId: "msg-1" });
    await finishChatTurn({ conversationId: CONV, clientId: "c-1", outcome: "paired", port });
    await expect(
      claimChatTurn({ conversationId: CONV, clientId: "c-1", port, now: NOW })
    ).resolves.toEqual({ kind: "paired" });
  });

  it("parseTurnClientId: só string curta não vazia", () => {
    expect(parseTurnClientId(" c-1 ")).toBe("c-1");
    expect(parseTurnClientId("")).toBeNull();
    expect(parseTurnClientId(null)).toBeNull();
    expect(parseTurnClientId(42)).toBeNull();
    expect(parseTurnClientId("x".repeat(200))).toHaveLength(128);
  });
});

describe("SQL do claim do turno (Drizzle)", () => {
  function capturingPort() {
    const captured: Array<{ sql: string; params: unknown[] }> = [];
    const client = async (sql: string, params: unknown[]) => {
      captured.push({ sql, params });
      return { rows: [], fields: [], rowCount: 0, command: "UPDATE", rowAsArray: false };
    };
    const db = drizzle(client as never);
    return { port: new DrizzleChatTurnClaim(db as unknown as Db), captured };
  }

  it("UPDATE condicional: paired/executing só de queued/delivered, released ou executing vencido", async () => {
    const { port, captured } = capturingPort();
    await port.tryClaimTurn({
      conversationId: CONV,
      clientId: "c-1",
      nowIso: NOW.toISOString(),
      staleBeforeIso: new Date(NOW.getTime() - TURN_EXECUTING_STALE_MS).toISOString(),
    });
    expect(captured).toHaveLength(1);
    const { sql, params } = captured[0]!;
    expect(sql).toMatch(/update "messages"/i);
    expect(sql).toMatch(/queueState/);
    expect(sql).toMatch(/turnState/);
    expect(sql).toMatch(/'queued', 'delivered'/);
    expect(sql).toMatch(/'released'/);
    expect(sql).toMatch(/'executing'/);
    expect(sql).toMatch(/turnStartedAt/);
    expect(sql).toMatch(/returning/i);
    expect(params).toContain("c-1");
    expect(params).toContain(CONV);
  });

  it("finish só fecha executing", async () => {
    const { port, captured } = capturingPort();
    await port.finishTurn({ conversationId: CONV, clientId: "c-1", outcome: "released" });
    const { sql, params } = captured[0]!;
    expect(sql).toMatch(/update "messages"/i);
    expect(sql).toMatch(/turnState' = 'executing'/);
    expect(params).toContain("released");
  });
});
