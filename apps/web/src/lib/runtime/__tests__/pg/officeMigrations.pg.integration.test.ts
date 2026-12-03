/**
 * Integração REAL com PostgreSQL — cadeia de migrations 0000→0042 + semântica
 * do Escritório Digital (0040 hierarquia, 0041 computador por bot, 0042 geração
 * de ciclo de vida + gate FOR UPDATE).
 *
 * Diferente dos demais arquivos pg (que bootstrappam tabelas mínimas no banco
 * compartilhado do CI), este arquivo cria um BANCO PRÓPRIO efêmero e aplica a
 * cadeia COMPLETA de `packages/db/drizzle` na ordem do `_journal.json`. Isso
 * prova que as migrations executam do zero na ordem declarada e que os gates
 * de exclusividade/trigger existem e funcionam no PostgreSQL — não em mocks.
 *
 * PRE-BASELINE (documentado): a tabela `chat_messages` existia no produção
 * ANTES da baseline 0000 (2026-09-09) e nunca foi criada por migration — a
 * 0005 pressupõe sua existência. Em um banco fresco ela é criada aqui como
 * bootstrap pré-baseline (réplica mínima), reproduzindo o estado do produção.
 *
 * Isolamento: banco criado/derrubado por execução; os demais arquivos pg
 * continuam no banco compartilhado (DATABASE_URL) sem interferência.
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

const RUN = process.env.RUN_PG_TESTS === "1" && Boolean(process.env.DATABASE_URL);
const d = RUN ? describe : describe.skip;

const REPO_DRIZZLE = ((): string => {
  const candidates = [
    path.resolve(process.cwd(), "packages/db/drizzle"),
    path.resolve(process.cwd(), "../../packages/db/drizzle"),
  ];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) throw new Error(`drizzle dir não encontrado: ${candidates.join(", ")}`);
  return found;
})();

let admin: Pool;
let pool: Pool;
let dbName = "";

function parseAdminUrl(): string {
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname = "/postgres";
  return url.toString();
}

async function applyMigrationChain(target: Pool): Promise<void> {
  const journal = JSON.parse(fs.readFileSync(path.join(REPO_DRIZZLE, "meta/_journal.json"), "utf8"));
  // Bootstrap pré-baseline (ver header): tabela de produção anterior a 0000.
  await target.query(
    `CREATE TABLE IF NOT EXISTS "chat_messages" (
       "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
       "created_at" timestamp with time zone DEFAULT now() NOT NULL
     );`
  );
  for (const entry of journal.entries) {
    const file = path.join(REPO_DRIZZLE, `${entry.tag}.sql`);
    const sql = fs.readFileSync(file, "utf8");
    for (const statement of sql
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean)) {
      await target.query(statement);
    }
  }
}

async function newClient(): Promise<PoolClient> {
  return pool.connect();
}

function sessionRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `sess-${Math.random().toString(36).slice(2, 10)}`,
    conversation_id: "conv-1",
    user_id: "user-1",
    status: "active",
    provider: "browserless",
    lease_expires_at: new Date(Date.now() + 60_000),
    last_seen_at: new Date(),
    billing_month: "2026-12",
    ...over,
  };
}

async function insertSession(over: Record<string, unknown> = {}): Promise<void> {
  const row = sessionRow(over);
  await pool.query(
    `INSERT INTO computer_sessions
       (id, conversation_id, user_id, status, provider, lease_expires_at, last_seen_at, billing_month, bot_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [row.id, row.conversation_id, row.user_id, row.status, row.provider, row.lease_expires_at, row.last_seen_at, row.billing_month, row.bot_id ?? null]
  );
}

d("cadeia de migrations + Escritório Digital (PostgreSQL real)", () => {
  beforeAll(async () => {
    if (!RUN) return;
    admin = new Pool({ connectionString: parseAdminUrl() });
    dbName = `plutao_office_chain_${Date.now().toString(36)}`;
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${dbName}`;
    pool = new Pool({ connectionString: url.toString() });
    await applyMigrationChain(pool);
  }, 60_000);

  afterAll(async () => {
    if (!RUN) return;
    await pool?.end();
    if (dbName) await admin.query(`DROP DATABASE IF EXISTS ${dbName}`).catch(() => undefined);
    await admin?.end();
  });

  it("a cadeia 0000→0042 aplica na ordem do journal com a estrutura final correta", async () => {
    // 0040 — hierarquia
    for (const [name, q, expectRows] of [
      ["missions.parent_mission_id", "SELECT 1 FROM information_schema.columns WHERE table_name='missions' AND column_name='parent_mission_id'", 1],
      ["missions.delegation_role", "SELECT 1 FROM information_schema.columns WHERE table_name='missions' AND column_name='delegation_role'", 1],
      ["missions_parent_mission_idx", "SELECT 1 FROM pg_indexes WHERE indexname='missions_parent_mission_idx'", 1],
      ["missions_parent_user_idx", "SELECT 1 FROM pg_indexes WHERE indexname='missions_parent_user_idx'", 1],
      ["agents.lifecycle_generation (0042)", "SELECT 1 FROM information_schema.columns WHERE table_name='agents' AND column_name='lifecycle_generation'", 1],
      ["computer_sessions.bot_id", "SELECT 1 FROM information_schema.columns WHERE table_name='computer_sessions' AND column_name='bot_id'", 1],
      ["computer_sessions_bot_live_uidx", "SELECT 1 FROM pg_indexes WHERE indexname='computer_sessions_bot_live_uidx'", 1],
      ["computer_sessions_single_generic_live_uidx", "SELECT 1 FROM pg_indexes WHERE indexname='computer_sessions_single_generic_live_uidx'", 1],
      ["computer_sessions_bot_idx", "SELECT 1 FROM pg_indexes WHERE indexname='computer_sessions_bot_idx'", 1],
      ["trigger close_bot_session_on_unlink", "SELECT 1 FROM pg_trigger WHERE tgname='computer_sessions_close_on_bot_unlink' AND NOT tgisinternal", 1],
      ["função close_bot_session_on_unlink", "SELECT 1 FROM pg_proc WHERE proname='close_bot_session_on_unlink'", 1],
    ] as Array<[string, string, number]>) {
      const r = await pool.query(q);
      expect(r.rows, name).toHaveLength(expectRows);
    }
    // O gate GLOBAL da 0031 foi removido pela 0041 (por último, na ordem certa).
    const oldGate = await pool.query("SELECT 1 FROM pg_indexes WHERE indexname='computer_sessions_single_live_uidx'");
    expect(oldGate.rows, "índice global 0031 deve ter sido removido").toHaveLength(0);
  });

  it("dois bots do MESMO usuário mantêm sessões vivas SIMULTÂNEAS (clients separados)", async () => {
    await pool.query("INSERT INTO users (email) VALUES ('office-a@test.local') ON CONFLICT DO NOTHING");
    const u = await pool.query("SELECT id FROM users WHERE email='office-a@test.local'");
    const userId = u.rows[0].id as string;
    for (const name of ["Bot A", "Bot B"]) {
      await pool.query(
        "INSERT INTO agents (user_id, name, kind, status) VALUES ($1,$2,'bot','active')",
        [userId, name]
      );
    }
    const bots = await pool.query(
      "SELECT id FROM agents WHERE user_id=$1 AND kind='bot' ORDER BY name",
      [userId]
    );
    expect(bots.rows).toHaveLength(2);

    // Duas instâncias (clients separados) reservando bots diferentes em paralelo.
    const [a, b] = bots.rows;
    const [c1, c2] = await Promise.all([newClient(), newClient()]);
    try {
      await Promise.all([
        c1.query(
          `INSERT INTO computer_sessions (id, conversation_id, user_id, status, provider, lease_expires_at, last_seen_at, billing_month, bot_id)
           VALUES ('s-par-a','conv-a',$1,'active','browserless',now()+interval '60 seconds',now(),'2026-12',$2)`,
          [String(userId), a.id]
        ),
        c2.query(
          `INSERT INTO computer_sessions (id, conversation_id, user_id, status, provider, lease_expires_at, last_seen_at, billing_month, bot_id)
           VALUES ('s-par-b','conv-b',$1,'active','browserless',now()+interval '60 seconds',now(),'2026-12',$2)`,
          [String(userId), b.id]
        ),
      ]);
    } finally {
      c1.release();
      c2.release();
    }
    const live = await pool.query(
      "SELECT bot_id FROM computer_sessions WHERE user_id=$1 AND closed_at IS NULL ORDER BY bot_id",
      [String(userId)]
    );
    expect(live.rows).toHaveLength(2);
    expect(new Set(live.rows.map((r) => String(r.bot_id)))).toEqual(
      new Set([String(a.id), String(b.id)])
    );
  });

  it("o MESMO bot não abre duas sessões vivas (23505 — sequencial E concorrente)", async () => {
    const bot = await pool.query(
      "SELECT id, user_id FROM agents WHERE kind='bot' ORDER BY name LIMIT 1"
    );
    const botId = String(bot.rows[0].id);
    const userId = String(bot.rows[0].user_id);

    // Parte da sessão viva anterior (teste de paralelismo): fecha para medir
    // o gate do zero.
    await pool.query(
      "UPDATE computer_sessions SET status='closed', closed_at=now() WHERE bot_id=$1 AND closed_at IS NULL",
      [botId]
    );

    // Sessão base (primeira reserva é legítima).
    await insertSession({ id: "s-base", user_id: userId, bot_id: botId, conversation_id: "conv-base" });

    // Duplicata sequencial → 23505 no índice único parcial por bot.
    await expect(
      insertSession({ id: "s-dup-seq", user_id: userId, bot_id: botId, conversation_id: "conv-dup" })
    ).rejects.toMatchObject({ code: "23505", constraint: "computer_sessions_bot_live_uidx" });

    // Fecha a base para medir a corrida do zero: com o gate livre, duas
    // instâncias Vercel reservando o MESMO bot → exatamente um vencedor.
    await pool.query(
      "UPDATE computer_sessions SET status='closed', closed_at=now() WHERE id='s-base'"
    );
    const [c1, c2] = await Promise.all([newClient(), newClient()]);
    const attempt = (client: PoolClient, id: string) =>
      client
        .query(
          `INSERT INTO computer_sessions (id, conversation_id, user_id, status, provider, lease_expires_at, last_seen_at, billing_month, bot_id)
           VALUES ($1,'conv-race',$2,'active','browserless',now()+interval '60 seconds',now(),'2026-12',$3)`,
          [id, userId, botId]
        )
        .then(() => "ok" as const)
        .catch((err: { code?: string }) => (err.code === "23505" ? ("rejected" as const) : Promise.reject(err)));
    try {
      const results = await Promise.all([attempt(c1, "s-race-1"), attempt(c2, "s-race-2")]);
      expect(results.sort()).toEqual(["ok", "rejected"]);
    } finally {
      c1.release();
      c2.release();
    }
    const live = await pool.query(
      "SELECT id FROM computer_sessions WHERE bot_id=$1 AND closed_at IS NULL",
      [botId]
    );
    expect(live.rows).toHaveLength(1);
  });

  it("sessão GENÉRICA: única viva por instalação, e convive com sessão de bot", async () => {
    // Já existe pelo menos uma sessão viva de bot dos testes anteriores.
    const botLive = await pool.query("SELECT count(*)::int AS n FROM computer_sessions WHERE closed_at IS NULL AND bot_id IS NOT NULL");
    expect(botLive.rows[0].n).toBeGreaterThan(0);

    await insertSession({ id: "s-gen-1", user_id: "user-generico", bot_id: null, conversation_id: "conv-gen" });
    // Segunda genérica viva → 23505 no índice genérico.
    await expect(
      insertSession({ id: "s-gen-2", user_id: "user-generico-2", bot_id: null, conversation_id: "conv-gen-2" })
    ).rejects.toMatchObject({ code: "23505", constraint: "computer_sessions_single_generic_live_uidx" });

    // A genérica e a de bot coexistem (políticas mutuamente exclusivas).
    const live = await pool.query(
      "SELECT count(*)::int AS n FROM computer_sessions WHERE closed_at IS NULL GROUP BY (bot_id IS NULL) ORDER BY 1"
    );
    expect(live.rows.length).toBeGreaterThanOrEqual(2);
  });

  it("fechar a sessão de um bot NÃO afeta a sessão viva de outro bot", async () => {
    const bots = await pool.query(
      "SELECT DISTINCT bot_id, user_id FROM computer_sessions WHERE closed_at IS NULL AND bot_id IS NOT NULL ORDER BY bot_id"
    );
    expect(bots.rows.length).toBeGreaterThanOrEqual(2);
    const [first] = bots.rows;
    await pool.query(
      "UPDATE computer_sessions SET status='closed', closed_at=now() WHERE bot_id=$1 AND closed_at IS NULL",
      [String(first.bot_id)]
    );
    const others = await pool.query(
      "SELECT count(*)::int AS n FROM computer_sessions WHERE closed_at IS NULL AND bot_id IS NOT NULL AND bot_id <> $1",
      [String(first.bot_id)]
    );
    expect(others.rows[0].n).toBe(bots.rows.length - 1);
  });

  it("excluir bot com sessão VIVA: trigger fecha (expired), preserva histórico e não vira sessão genérica viva", async () => {
    await pool.query("INSERT INTO users (email) VALUES ('office-del@test.local') ON CONFLICT DO NOTHING");
    const u = await pool.query("SELECT id FROM users WHERE email='office-del@test.local'");
    const userId = String(u.rows[0].id);
    await pool.query("INSERT INTO agents (user_id, name, kind, status) VALUES ($1,'Bot Delete','bot','active')", [userId]);
    const bot = await pool.query("SELECT id FROM agents WHERE user_id=$1 AND kind='bot'", [userId]);
    const botId = String(bot.rows[0].id);
    await insertSession({ id: "s-del", user_id: userId, bot_id: botId, conversation_id: "conv-del", status: "running" });

    // Histórico fechado anterior do mesmo bot (permanece consultável).
    await pool.query(
      `INSERT INTO computer_sessions (id, conversation_id, user_id, status, provider, lease_expires_at, last_seen_at, billing_month, bot_id, closed_at)
       VALUES ('s-del-old','conv-del',$1,'closed','browserless',now(),now(),'2026-12',$2, now() - interval '1 hour')`,
      [userId, botId]
    );

    await pool.query("DELETE FROM agents WHERE id=$1", [botId]);

    // A sessão viva foi fechada PELO TRIGGER antes do SET NULL.
    const live = await pool.query("SELECT * FROM computer_sessions WHERE id='s-del'");
    expect(live.rows).toHaveLength(1);
    const row = live.rows[0];
    expect(row.bot_id).toBeNull(); // FK aplicou SET NULL…
    expect(row.status).toBe("expired"); // …mas o trigger fechou ANTES
    expect(row.closed_at).not.toBeNull();
    expect(String(row.error)).toContain("bot");

    // A linha fechada NÃO vira sessão genérica VIVA: o índice genérico conta
    // apenas linhas com closed_at IS NULL — a sessão convertida não entra
    // (nenhuma "fantasma" genérica ativa) e não bloqueia novas reservas de bot.
    const genericLive = await pool.query(
      "SELECT count(*)::int AS n FROM computer_sessions WHERE bot_id IS NULL AND closed_at IS NULL"
    );
    expect(genericLive.rows[0].n).toBe(1); // apenas a sessão genérica criada antes
    const genericRows = await pool.query(
      "SELECT id FROM computer_sessions WHERE bot_id IS NULL AND closed_at IS NOT NULL AND id='s-del'"
    );
    expect(genericRows.rows, "sessão convertida fica preservada como HISTÓRICO fechado").toHaveLength(1);

    // Histórico preservado e consultável.
    const history = await pool.query(
      "SELECT count(*)::int AS n FROM computer_sessions WHERE user_id=$1",
      [userId]
    );
    expect(history.rows[0].n).toBe(2);
  });

  it("hierarquia 0040: FK parent_mission_id funciona, ON DELETE SET NULL preserva a filha", async () => {
    await pool.query("INSERT INTO users (email) VALUES ('office-hier@test.local') ON CONFLICT DO NOTHING");
    const u = await pool.query("SELECT id FROM users WHERE email='office-hier@test.local'");
    const userId = String(u.rows[0].id);
    await pool.query(
      `INSERT INTO missions (user_id, objective, status) VALUES ($1,'Missão principal da loja','EXECUTING')`,
      [userId]
    );
    const parent = await pool.query(
      "SELECT id FROM missions WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1",
      [userId]
    );
    const parentId = String(parent.rows[0].id);
    await pool.query(
      `INSERT INTO missions (user_id, objective, status, parent_mission_id, delegation_role)
       VALUES ($1,'Estrutura técnica','EXECUTING',$2,'Desenvolvedor')`,
      [userId, parentId]
    );
    const child = await pool.query(
      "SELECT parent_mission_id, delegation_role FROM missions WHERE user_id=$1 AND parent_mission_id IS NOT NULL",
      [userId]
    );
    expect(child.rows[0].parent_mission_id).toBe(parentId);
    expect(child.rows[0].delegation_role).toBe("Desenvolvedor");

    // Consulta da árvore pelo índice composto (parent, user).
    const tree = await pool.query(
      "SELECT id FROM missions WHERE parent_mission_id=$1 AND user_id=$2",
      [parentId, userId]
    );
    expect(tree.rows).toHaveLength(1);

    // Remover o pai NÃO quebra a filha (SET NULL).
    await pool.query("DELETE FROM missions WHERE id=$1", [parentId]);
    const orphan = await pool.query(
      "SELECT parent_mission_id, objective FROM missions WHERE objective='Estrutura técnica'"
    );
    expect(orphan.rows).toHaveLength(1);
    expect(orphan.rows[0].parent_mission_id).toBeNull();
  });

  /**
   * MESMO gate da rodada 7 em NeonSessionStore.tryReserve (0042):
   * INSERT ... SELECT ... FROM agents ... FOR UPDATE OF a + RETURNING.
   * Params espelham o store (probe PgDialect): [sessionId, conversationId,
   * userId, provider, lease, seen, month, created, botId, userId] —
   * `a.id` é coluna, não param; casts ::uuid apenas no gate
   * (computer_sessions.user_id/bot_id são TEXT; agents são UUID).
   */
  const gateSql = `
    INSERT INTO computer_sessions
      (id, conversation_id, user_id, status, provider, controller,
       lease_expires_at, last_seen_at, units_used, billing_month, bot_id, created_at)
    SELECT
      $1, $2, $3, 'creating', $4, 'agent',
      $5, $6, 0, $7, a.id, $8
    FROM agents a
    WHERE a.id = $9::uuid
      AND a.user_id = $10::uuid
      AND a.is_archived = false
      AND a.status = 'active'
    FOR UPDATE OF a
    RETURNING id
  `;
  const gateReserve = (client: PoolClient | Pool, id: string, conv: string, botId: string, userId: string) =>
    client.query(gateSql, [
      id, conv, userId, "browserless",
      new Date(Date.now() + 60_000), new Date(), "2026-12", new Date(),
      botId, userId,
    ]);

  it("gate 0042 (FOR UPDATE): arquivamento NÃO COMMITADO bloqueia a reserva; ao COMMITAR, EvalPlanQual reavalia e RECUSA (0 linhas, nada inserido)", async () => {
    await pool.query("INSERT INTO users (email) VALUES ('office-gate42@test.local') ON CONFLICT DO NOTHING");
    const u = await pool.query("SELECT id FROM users WHERE email='office-gate42@test.local'");
    const userId = String(u.rows[0].id);
    const bot = await pool.query(
      "INSERT INTO agents (user_id, name, kind) VALUES ($1,'Bot Gate 42','bot') RETURNING id, lifecycle_generation",
      [userId]
    );
    const botId = String(bot.rows[0].id);
    expect(Number(bot.rows[0].lifecycle_generation)).toBe(0);

    const a = await newClient();
    const b = await newClient();
    try {
      // BARRIEIRA REAL: TX A segura o lock de linha do bot (arquivamento em
      // andamento, não commitado).
      await a.query("BEGIN");
      await a.query(
        "UPDATE agents SET is_archived = true, status = 'archived', lifecycle_generation = lifecycle_generation + 1 WHERE id = $1",
        [botId]
      );

      // A reserva (client B, statement único em autocommit) BLOQUEIA no lock.
      const gatePromise = gateReserve(b, "s-g42-1", "conv-g42-1", botId, userId).then(
        (r) => ({ done: true as const, rows: r.rows.length }),
        (err) => Promise.reject(err)
      );
      const blocked = await Promise.race([
        gatePromise.then(() => false),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 500)),
      ]);
      expect(blocked, "reserva deve BLOQUEAR no lock de linha do arquivamento").toBe(true);

      // O arquivamento comita: o PostgreSQL reavalia a linha (EvalPlanQual) —
      // `is_archived = false` agora falha e a reserva termina com 0 linhas.
      await a.query("COMMIT");
      const result = await gatePromise;
      expect(result.done).toBe(true);
      expect(result.rows, "EvalPlanQual: bot arquivado → 0 linhas (BOT_ARCHIVED)").toBe(0);
      const orphan = await pool.query("SELECT id FROM computer_sessions WHERE id = 's-g42-1'");
      expect(orphan.rows, "nenhuma sessão é criada sem autorização durável").toHaveLength(0);
    } finally {
      a.release();
      b.release();
    }

    // RESTAURAR (commit CAS por geração) reautoriza o gate — recuperação
    // determinística: a próxima transição repara o estado.
    const restore = await pool.query(
      "UPDATE agents SET is_archived = false, status = 'active', lifecycle_generation = lifecycle_generation + 1 WHERE id = $1 AND lifecycle_generation = 1 RETURNING lifecycle_generation",
      [botId]
    );
    expect(restore.rows).toHaveLength(1);
    expect(Number(restore.rows[0].lifecycle_generation)).toBe(2);

    const ok = await gateReserve(pool, "s-g42-2", "conv-g42-2", botId, userId);
    expect(ok.rows, "bot restaurado (geração 2) volta a reservar").toHaveLength(1);
  });

  it("gate 0042: arquivamento ROLLBACK → a reserva bloqueada PROSSEGUE com a linha original (lock libera, predicado vale)", async () => {
    await pool.query("INSERT INTO users (email) VALUES ('office-g42b@test.local') ON CONFLICT DO NOTHING");
    const u = await pool.query("SELECT id FROM users WHERE email='office-g42b@test.local'");
    const userId = String(u.rows[0].id);
    const bot = await pool.query(
      "INSERT INTO agents (user_id, name, kind) VALUES ($1,'Bot Gate 42b','bot') RETURNING id",
      [userId]
    );
    const botId = String(bot.rows[0].id);

    const a = await newClient();
    const b = await newClient();
    try {
      await a.query("BEGIN");
      await a.query("UPDATE agents SET is_archived = true WHERE id = $1", [botId]);
      const gatePromise = gateReserve(b, "s-g42b-1", "conv-g42b-1", botId, userId);
      const blocked = await Promise.race([
        gatePromise.then(() => false),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 500)),
      ]);
      expect(blocked).toBe(true);
      // Arquivamento ABORTA: a linha original (ativa) permanece — a reserva
      // adquire o lock, reavalia (predicado vale) e INSERE.
      await a.query("ROLLBACK");
      const result = await gatePromise;
      expect(result.rows).toHaveLength(1);
      const live = await pool.query(
        "SELECT bot_id, status FROM computer_sessions WHERE id = 's-g42b-1'"
      );
      expect(live.rows).toHaveLength(1);
      expect(String(live.rows[0].bot_id)).toBe(botId);
    } finally {
      a.release();
      b.release();
    }
  });

  it("CORRIDA inversa: reserva vence o lock → arquivamento comita depois → novas reservas 0 linhas e o revert CAS não sobrescreve transição concorrente", async () => {
    await pool.query("INSERT INTO users (email) VALUES ('office-g42c@test.local') ON CONFLICT DO NOTHING");
    const u = await pool.query("SELECT id FROM users WHERE email='office-g42c@test.local'");
    const userId = String(u.rows[0].id);
    const bot = await pool.query(
      "INSERT INTO agents (user_id, name, kind) VALUES ($1,'Bot Gate 42c','bot') RETURNING id",
      [userId]
    );
    const botId = String(bot.rows[0].id);

    // 1. A reserva vence a fila: sessão viva criada (janela da corrida).
    const won = await gateReserve(pool, "s-g42c-1", "conv-g42c-1", botId, userId);
    expect(won.rows).toHaveLength(1);

    // 2. O arquivamento comita DEPOIS (commit CAS por geração, +1 no mesmo
    //    UPDATE — exatamente o commitLifecycleTransition da rota).
    const commit = await pool.query(
      "UPDATE agents SET is_archived = true, status = 'archived', lifecycle_generation = lifecycle_generation + 1 WHERE id = $1 AND (is_archived = false OR status <> 'archived') RETURNING lifecycle_generation",
      [botId]
    );
    expect(commit.rows).toHaveLength(1);
    const gen1 = Number(commit.rows[0].lifecycle_generation);
    expect(gen1).toBe(1);

    // 3. A partir do commit, QUALQUER nova reserva → 0 linhas (gate), mesmo
    //    com a sessão da janela ainda viva (a strict close da rota a encerra).
    const refused = await gateReserve(pool, "s-g42c-2", "conv-g42c-2", botId, userId);
    expect(refused.rows).toHaveLength(0);

    // 4. A sessão da janela existe e é CAPTURÁVEL por id (insumo do strict
    //    close com fencing da rota).
    const window = await pool.query(
      "SELECT id FROM computer_sessions WHERE bot_id = $1 AND closed_at IS NULL",
      [botId]
    );
    expect(window.rows.map((r) => String(r.id))).toEqual(["s-g42c-1"]);

    // 5. REVERT CAS: uma transição concorrente (restaurar) comita primeiro;
    //    o revert da operação antiga com a geração STALE aplica 0 linhas —
    //    nunca sobrescreve a transição legítima.
    const concurrent = await pool.query(
      "UPDATE agents SET is_archived = false, status = 'active', lifecycle_generation = lifecycle_generation + 1 WHERE id = $1 AND lifecycle_generation = $2 RETURNING lifecycle_generation",
      [botId, gen1]
    );
    expect(concurrent.rows).toHaveLength(1);
    const gen2 = Number(concurrent.rows[0].lifecycle_generation);
    const staleRevert = await pool.query(
      "UPDATE agents SET is_archived = true, status = 'archived', lifecycle_generation = lifecycle_generation + 1 WHERE id = $1 AND lifecycle_generation = $2 RETURNING id",
      [botId, gen1] // geração capturada pela operação antiga — já não é a atual
    );
    expect(staleRevert.rows, "revert CAS com geração stale NÃO aplica").toHaveLength(0);
    const final = await pool.query(
      "SELECT is_archived, status, lifecycle_generation FROM agents WHERE id = $1",
      [botId]
    );
    expect(final.rows[0].is_archived).toBe(false); // estado da vencedora preservado
    expect(Number(final.rows[0].lifecycle_generation)).toBe(gen2);
  });

  it("exclusividade 0041 continua no gate 0042: mesma reserva concorrente → exatamente um vencedor (23505)", async () => {
    await pool.query("INSERT INTO users (email) VALUES ('office-g42d@test.local') ON CONFLICT DO NOTHING");
    const u = await pool.query("SELECT id FROM users WHERE email='office-g42d@test.local'");
    const userId = String(u.rows[0].id);
    const bot = await pool.query(
      "INSERT INTO agents (user_id, name, kind) VALUES ($1,'Bot Gate 42d','bot') RETURNING id",
      [userId]
    );
    const botId = String(bot.rows[0].id);

    const [c1, c2] = await Promise.all([newClient(), newClient()]);
    const attempt = (client: PoolClient, id: string) =>
      gateReserve(client, id, "conv-g42d", botId, userId)
        .then(() => "ok" as const)
        .catch((err: { code?: string }) =>
          err.code === "23505" ? ("rejected" as const) : Promise.reject(err)
        );
    try {
      const results = await Promise.all([attempt(c1, "s-g42d-1"), attempt(c2, "s-g42d-2")]);
      expect(results.sort()).toEqual(["ok", "rejected"]);
    } finally {
      c1.release();
      c2.release();
    }
    const live = await pool.query(
      "SELECT count(*)::int AS n FROM computer_sessions WHERE bot_id = $1 AND closed_at IS NULL",
      [botId]
    );
    expect(live.rows[0].n).toBe(1);
  });
});
