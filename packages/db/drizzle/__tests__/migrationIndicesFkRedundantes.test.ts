/**
 * Migration 0002 (índices FK + redundantes, P6 da auditoria 2026-12-25
 * itens B2/B3) — contrato estrutural, sem banco.
 *
 * A aplicação real sobre baseline+0001 é provada no Postgres do CI
 * (baselineAdoption.pg.integration.test.ts aplica todas as entradas
 * pós-baseline pelo migrator real e confere os índices no catálogo).
 * Em produção a migration NÃO foi aplicada: só entra quando o Jadiel
 * nomear. O SQL é idempotente porque o estado físico de produção não
 * está provado por read-back (risco B5 schema × produção).
 *
 * Escopo conferido contra schema Drizzle + snapshot 0001 + baseline:
 * - cron_cursors.user_id e runtime_jobs.execution_id NÃO ganham índice
 *   novo: já são UNIQUE (cron_cursors_user_id_key /
 *   runtime_jobs_execution_id_key), ou seja, já têm índice líder.
 * - bot_workspace_files/bot_memories/bot_files/bot_skills user_id NÃO
 *   são dropados: o outro índice dessas tabelas lidera por bot_id, logo
 *   (user_id) não é prefixo dele — dropar criaria FK sem índice líder.
 *   Só cai o que é prefixo estrito comprovado.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const baselineDir = path.resolve(__dirname, "../../drizzle-baseline");
const journal = JSON.parse(
  readFileSync(path.join(baselineDir, "meta/_journal.json"), "utf8")
);
const sql = readFileSync(
  path.join(baselineDir, "0002_indices_fk_redundantes.sql"),
  "utf8"
);
const snapshot = JSON.parse(
  readFileSync(path.join(baselineDir, "meta/0002_snapshot.json"), "utf8")
);
const snapshot0001 = JSON.parse(
  readFileSync(path.join(baselineDir, "meta/0001_snapshot.json"), "utf8")
);

const CREATED: Array<[string, string, string]> = [
  ["projects_user_id_idx", "projects", "user_id"],
  ["missions_project_id_idx", "missions", "project_id"],
  ["conversations_project_id_idx", "conversations", "project_id"],
  ["password_reset_tokens_user_id_idx", "password_reset_tokens", "user_id"],
  ["mcp_auth_codes_user_id_idx", "mcp_auth_codes", "user_id"],
  ["artemis_tasks_gate_id_idx", "artemis_tasks", "gate_id"],
  ["conversation_events_artifact_id_idx", "conversation_events", "artifact_id"],
  ["guest_sessions_converted_user_id_idx", "guest_sessions", "converted_user_id"],
  ["bot_credentials_bot_id_idx", "bot_credentials", "bot_id"],
  ["bot_mandates_bot_id_idx", "bot_mandates", "bot_id"],
];

const DROPPED = [
  // (user_id) ⊂ (user_id, scope)
  "consent_records_user_id_idx",
  // (user_id) ⊂ unique (user_id, day)
  "usage_counters_user_id_idx",
  // (user_id) ⊂ unique (user_id, provider)
  "connectors_user_id_idx",
  // (user_id) ⊂ (user_id, subject)
  "agent_experiences_user_id_idx",
];

const KEPT_USER_ID_INDEXES = [
  "bot_workspace_files_user_id_idx",
  "bot_memories_user_id_idx",
  "bot_files_user_id_idx",
  "bot_skills_user_id_idx",
];

function snapshotIndexNames(snap: {
  tables: Record<string, { indexes?: Record<string, unknown> }>;
}): Set<string> {
  const names = new Set<string>();
  for (const table of Object.values(snap.tables)) {
    for (const name of Object.keys(table.indexes ?? {})) names.add(name);
  }
  return names;
}

describe("migration 0002_indices_fk_redundantes", () => {
  it("está registrada no journal como idx 2, depois da 0001", () => {
    expect(journal.entries[0].tag).toBe("0000_plutao_baseline");
    expect(journal.entries[1].tag).toBe("0001_access_allowlist");
    expect(journal.entries[2]).toMatchObject({
      idx: 2,
      tag: "0002_indices_fk_redundantes",
      breakpoints: true,
    });
    expect(journal.entries[2].when).toBeGreaterThan(journal.entries[1].when);
    expect(snapshot.prevId).toBe(snapshot0001.id);
  });

  it("cria os 10 índices líderes de FK que faltavam, idempotente", () => {
    for (const [name, table, column] of CREATED) {
      expect(sql).toContain(
        `CREATE INDEX IF NOT EXISTS "${name}" ON "${table}" USING btree ("${column}")`
      );
    }
    expect(sql.match(/CREATE INDEX/g)).toHaveLength(CREATED.length);
  });

  it("dropa só os 4 prefixos estritos comprovados, idempotente", () => {
    for (const name of DROPPED) {
      expect(sql).toContain(`DROP INDEX IF EXISTS "${name}"`);
    }
    expect(sql.match(/DROP INDEX/g)).toHaveLength(DROPPED.length);
  });

  it("não cria índice duplicado onde já há UNIQUE líder", () => {
    expect(sql).not.toContain("cron_cursors");
    expect(sql).not.toContain("runtime_jobs");
    const cron = snapshot.tables["public.cron_cursors"];
    expect(Object.keys(cron.uniqueConstraints)).toContain(
      "cron_cursors_user_id_key"
    );
    const runtimeJobs = snapshot.tables["public.runtime_jobs"];
    expect(Object.keys(runtimeJobs.uniqueConstraints)).toContain(
      "runtime_jobs_execution_id_key"
    );
  });

  it("não dropa user_id de bot_* (não é prefixo do índice por bot_id)", () => {
    for (const name of KEPT_USER_ID_INDEXES) {
      expect(sql).not.toContain(name);
    }
  });

  it("snapshot 0002 reflete o estado final dos índices", () => {
    const names = snapshotIndexNames(snapshot);
    for (const [name] of CREATED) expect(names.has(name)).toBe(true);
    for (const name of DROPPED) expect(names.has(name)).toBe(false);
    for (const name of KEPT_USER_ID_INDEXES) {
      expect(names.has(name)).toBe(true);
    }
    // Nenhuma tabela nova/removida: é migration só de índices.
    expect(Object.keys(snapshot.tables).sort()).toEqual(
      Object.keys(snapshot0001.tables).sort()
    );
  });
});
