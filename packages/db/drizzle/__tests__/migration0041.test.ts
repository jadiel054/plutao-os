/**
 * 0041 — contrato estrutural da migration (sem banco).
 *
 * Garante no TEXTO do SQL o que a revisão exigiu:
 *  1. ORDEM sem janela de concorrência: os dois índices únicos parciais (e o
 *     trigger de política de exclusão) são criados ANTES do DROP do índice
 *     global da 0031 — em nenhum momento da transição existe um estado sem
 *     gate de exclusividade (duas instâncias Vercel nunca reservam em
 *     paralelo durante a migration).
 *  2. FK `ON DELETE SET NULL` preserva histórico, e o trigger
 *     `close_bot_session_on_unlink` fecha qualquer SESSÃO VIVA no
 *     desvínculo do bot (antes de o NULL ser gravado): nenhum órfão vivo,
 *     nenhum conflito com o índice único genérico.
 *  3. Idempotência dos statements (IF NOT EXISTS / IF EXISTS / OR REPLACE).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const sql = readFileSync(
  path.resolve(__dirname, "../0041_bot_computer_sessions.sql"),
  "utf8"
);
// Cada statement tem as linhas de comentário removidas antes das asserções:
// o header da migration menciona os mesmos identificadores que o SQL, e sem
// esse strip o `find`/`findIndex` retornaria o bloco de comentários em vez do
// statement real (falso positivo/negativo estrutural).
const statements = sql
  .split("--> statement-breakpoint")
  .map((statement) =>
    statement
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n")
      .trim()
  )
  .filter(Boolean);

function indexOfStatement(predicate: (statement: string) => boolean): number {
  const index = statements.findIndex(predicate);
  expect(index, "statement esperado não encontrado na 0041").toBeGreaterThanOrEqual(0);
  return index;
}

describe("migration 0041 — contrato estrutural", () => {
  it("a coluna bot_id é a PRIMEIRA operação (FK ON DELETE SET NULL)", () => {
    expect(statements[0]).toContain("ADD COLUMN IF NOT EXISTS");
    expect(statements[0]).toContain("bot_id");
    expect(statements[0]).toContain("ON DELETE SET NULL");
    expect(statements[0]).toContain('REFERENCES "agents"("id")');
  });

  it("os índices únicos novos são criados ANTES do DROP do índice global antigo", () => {
    const botIdx = indexOfStatement((s) => s.includes("computer_sessions_bot_idx"));
    const generic = indexOfStatement((s) =>
      s.includes("computer_sessions_single_generic_live_uidx")
    );
    const botLive = indexOfStatement((s) =>
      s.includes("computer_sessions_bot_live_uidx")
    );
    const dropOld = indexOfStatement((s) =>
      s.includes('DROP INDEX IF EXISTS "computer_sessions_single_live_uidx"')
    );

    expect(botIdx).toBeGreaterThan(0);
    expect(generic).toBeGreaterThan(botIdx);
    expect(botLive).toBeGreaterThan(generic);
    expect(dropOld).toBeGreaterThan(botLive);
  });

  it("os índices únicos novos são PARCIAIS por predicado (mutuamente exclusivos)", () => {
    const generic = statements.find((s) =>
      s.includes("computer_sessions_single_generic_live_uidx")
    );
    expect(generic).toContain('"closed_at" IS NULL AND "bot_id" IS NULL');

    const botLive = statements.find((s) => s.includes("computer_sessions_bot_live_uidx"));
    expect(botLive).toContain('"user_id", "bot_id"');
    expect(botLive).toContain('"closed_at" IS NULL AND "bot_id" IS NOT NULL');
  });

  it("o trigger de desvínculo fecha SESSÕES VIVAS antes do bot_id virar NULL", () => {
    const fn = statements.find((s) => s.includes("close_bot_session_on_unlink"));
    expect(fn).toBeTruthy();
    expect(fn).toContain("OLD.bot_id IS NOT NULL");
    expect(fn).toContain("NEW.bot_id IS NULL");
    expect(fn).toContain("NEW.closed_at IS NULL");
    // Fecha como terminal (expired + closed_at) — nunca vira sessão genérica viva.
    expect(fn).toContain("NEW.status := 'expired'");
    expect(fn).toContain("NEW.closed_at := now()");

    const trigger = statements.find((s) =>
      s.startsWith("CREATE TRIGGER computer_sessions_close_on_bot_unlink")
    );
    expect(trigger).toBeTruthy();
    expect(trigger).toContain("BEFORE UPDATE OF bot_id");
    // O trigger existe ANTES do DROP do índice antigo (proteção contínua).
    const triggerIdx = indexOfStatement((s) =>
      s.includes("CREATE TRIGGER computer_sessions_close_on_bot_unlink")
    );
    const dropOld = indexOfStatement((s) =>
      s.includes('DROP INDEX IF EXISTS "computer_sessions_single_live_uidx"')
    );
    expect(triggerIdx).toBeLessThan(dropOld);
  });

  it("todos os statements são idempotentes (IF NOT EXISTS / OR REPLACE / DROP IF EXISTS)", () => {
    for (const statement of statements) {
      const head = statement.split("\n")[0];
      const isIdempotent =
        /IF NOT EXISTS|OR REPLACE|DROP (INDEX|TRIGGER) IF EXISTS/.test(head) ||
        statement.includes("ADD COLUMN IF NOT EXISTS");
      if (isIdempotent) continue;

      // CREATE TRIGGER não suporta IF NOT EXISTS: a idempotência vem do par
      // "DROP TRIGGER IF EXISTS <nome>; CREATE TRIGGER <nome> ..." — exigimos
      // que o DROP correspondente apareça ANTES do CREATE.
      const createTrigger = head.match(/^CREATE TRIGGER\s+(\S+)/);
      expect(
        createTrigger,
        `statement sem idempotência: ${head}`
      ).not.toBeNull();
      const triggerName = createTrigger![1].replace(/;$/, "");
      const hasDropBefore = statements
        .slice(0, statements.indexOf(statement))
        .some(
          (prev) =>
            prev.startsWith("DROP TRIGGER IF EXISTS") &&
            prev.includes(triggerName)
        );
      expect(
        hasDropBefore,
        `CREATE TRIGGER "${triggerName}" sem DROP TRIGGER IF EXISTS anterior`
      ).toBe(true);
    }
  });

  it("o rollback documentado remove trigger PRIMEIRO e recria o gate global da 0031", () => {
    const rollback = sql.slice(sql.indexOf("ROLLBACK"), sql.indexOf("VERIFICAÇÃO APÓS"));
    expect(rollback).toContain("DROP TRIGGER IF EXISTS computer_sessions_close_on_bot_unlink");
    const triggerDropPos = rollback.indexOf("DROP TRIGGER");
    const indexDropPos = rollback.indexOf("DROP INDEX");
    expect(triggerDropPos).toBeLessThan(indexDropPos);
    expect(rollback).toContain("CREATE UNIQUE INDEX computer_sessions_single_live_uidx");
    expect(rollback).toContain("DROP COLUMN IF EXISTS bot_id");
  });

  it("o preflight de linhas vivas continua documentado", () => {
    expect(sql).toContain("PREFLIGHT OBRIGATÓRIO");
    expect(sql).toContain("FROM computer_sessions WHERE closed_at IS NULL");
  });
});
