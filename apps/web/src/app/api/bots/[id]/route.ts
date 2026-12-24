import { NextRequest, NextResponse } from "next/server";
import { and, eq, ne, or, sql } from "drizzle-orm";
import { agents } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/session";
import { loadOwnedBot, parseBotKnowledge, parseBotTools } from "@/lib/bots/context";
import { archivePatch, validateBotUpdate } from "@/lib/bots/validation";
import { deriveBotToolSummary } from "@/lib/bots/toolSummary";
import { serializeBotToolIds } from "@/lib/bots/constants";

export const runtime = "nodejs";

/**
 * 0041 + 0042 — PROTOCOLO DE CONCORRÊNCIA do ciclo de vida × computador.
 *
 * Serialização RESERVA × CICLO DE VIDA (garantia no POSTGRESQL, entre
 * instâncias Vercel, sem mutex em JavaScript):
 *  - O gate de reserva é `INSERT ... SELECT ... FROM agents ... FOR UPDATE`
 *    (store.ts): bloqueia no lock de linha do arquivamento/restauração e
 *    REAVALIA a linha mais recente (EvalPlanQual) — nenhuma reserva é
 *    autorizada com leitura antiga do estado do bot.
 *  - Cada transição concluída incrementa `agents.lifecycle_generation` (0042)
 *    NO MESMO UPDATE do commit — token monotônico de fencing.
 *
 * ARQUIVAR = commit CAS (exige estado de origem; idempotente) → CAPTURA da
 *    sessão viva por id (completa: após o commit o gate recusa novas) →
 *    STRICT CLOSE COM FENCING (geração + id) → REVERT CAS em falha
 *    definitiva (`WHERE lifecycle_generation = capturado`; 0 linhas = uma
 *    transição concorrente venceu e NÃO é sobrescrita).
 * RESTAURAR = CAPTURA do órfão por id ANTES do commit (reservas pós-commit
 *    são legítimas e NUNCA são fechadas pela restauração) → commit CAS →
 *    strict close COM FENCING do órfão capturado → REVERT CAS (bot volta a
 *    arquivado) em falha definitiva.
 *
 * FENCING do strict close (rodada 8 — ATÔMICO):
 *  1. POR ID: só sessões capturadas são fechadas — uma sessão de geração
 *     mais recente tem outro id e nunca é tocada por operação antiga;
 *  2. POR GERAÇÃO, NO MESMO STATEMENT SQL: `closeBotSessionFenced` só fecha
 *     quando `agents.lifecycle_generation = geração capturada` DENTRO do
 *     próprio `UPDATE ... FROM agents` — sem a janela TOCTOU entre consultar
 *     a geração e fechar (rodada 7). Geração mudou → `fencing_refused`: a
 *     transição concorrente venceu e é a dona da higiene.
 *  3. RESERVA × GERAÇÃO (0043): a reserva grava no gate a geração que a
 *     autorizou (`authorized_generation`); a confirmação pós-createSession
 *     exige IGUALDADE com a geração atual — uma criação da geração 10 não é
 *     aceita após arquivar (11) e restaurar (12): navegador descartado,
 *     `RESERVATION_CANCELLED`, nada registrado.
 *
 * RECUPERAÇÃO de transição interrompida (queda de instância/timeout/falha):
 * determinística — o sweep por lease encerra sessões vivas remanescentes e
 * a PRÓXIMA transição do bot (arquivar idempotente com higiene, ou restaurar
 * com higiene prévia) repara o estado; o revert CAS nunca sobrescreve uma
 * transição legítima concorrente.
 *
 * Invariante pós-sucesso do arquivamento: nenhuma sessão viva do bot existe
 * e nenhuma pode ser criada. Isolamento preservado: close por (userId,
 * botId, sessionId). Nenhuma transação fica aberta durante chamadas ao
 * provedor de navegador (statements únicos em autocommit).
 */
const CLOSE_RETRY_ATTEMPTS = 3;
const CLOSE_RETRY_DELAY_MS = 150;

class ComputerControlPlaneUnavailable extends Error {
  constructor(cause: unknown) {
    super("computer control plane unavailable");
    this.name = "ComputerControlPlaneUnavailable";
    this.cause = cause;
  }
}

function controlPlaneUnavailableResponse(err: unknown) {
  console.error("[api/bots/[id]] transição recusada: control plane do computador indisponível", err);
  return NextResponse.json(
    {
      error:
        "Control plane do computador indisponível: a transição não foi aplicada para não deixar sessão órfã. Tente novamente.",
      code: "COMPUTER_CONTROL_PLANE_UNAVAILABLE",
    },
    { status: 503 }
  );
}

async function updateBotRow(userId: string, id: string, patch: Record<string, unknown>) {
  return getDb()
    .update(agents)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(agents.id, id), eq(agents.userId, userId)))
    .returning();
}

/** Linha atual do bot do dono (caminho idempotente das transições). */
async function selectBotRow(userId: string, id: string) {
  return getDb()
    .select()
    .from(agents)
    .where(and(eq(agents.id, id), eq(agents.userId, userId)))
    .limit(1);
}

/**
 * COMMIT CAS da transição (0042): exige o ESTADO DE ORIGEM e incrementa a
 * geração no MESMO UPDATE — atômico. 0 linhas = bot já está no estado-alvo
 * (idempotência garantida pelo banco, não por checagem prévia).
 */
function commitLifecycleTransition(
  userId: string,
  id: string,
  targetArchived: boolean,
  extraPatch: Record<string, unknown>
) {
  return getDb()
    .update(agents)
    .set({
      ...archivePatch(targetArchived),
      ...extraPatch,
      lifecycleGeneration: sql`${agents.lifecycleGeneration} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(agents.id, id),
        eq(agents.userId, userId),
        targetArchived
          ? // Origem do ARQUIVAR: não-arquivado (qualquer status ≠ archived).
            or(eq(agents.isArchived, false), ne(agents.status, "archived"))
          : // Origem do RESTAURAR: arquivado (ou status ≠ active).
            or(eq(agents.isArchived, true), ne(agents.status, "active"))
      )
    )
    .returning();
}

/**
 * REVERT CAS (0042): só reverte se a GERAÇÃO capturada ainda for a atual —
 * 0 linhas = uma transição concorrente legítima venceu e NÃO é sobrescrita
 * (recuperação: sweep por lease + próxima transição do bot).
 */
function revertLifecycleGeneration(
  userId: string,
  id: string,
  expectedGeneration: number,
  targetArchived: boolean
) {
  return getDb()
    .update(agents)
    .set({
      ...archivePatch(targetArchived),
      lifecycleGeneration: sql`${agents.lifecycleGeneration} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(agents.id, id),
        eq(agents.userId, userId),
        eq(agents.lifecycleGeneration, expectedGeneration)
      )
    )
    .returning();
}

async function computerSessionsManager() {
  return import("@/lib/computer/sessionManager").then((m) => m.computerSessions);
}

/**
 * CAPTURA da sessão viva do bot (por id). Falha de consulta = control plane
 * indisponível → a transição é recusada ANTES de alterar o bot (fail-closed).
 */
async function captureLiveBotSessionId(userId: string, id: string): Promise<string | null> {
  try {
    return await (await computerSessionsManager()).liveSessionIdForBot(userId, id);
  } catch (err) {
    throw new ComputerControlPlaneUnavailable(err);
  }
}

/**
 * STRICT CLOSE COM FENCING ATÔMICO (0042 + 0043 — rodada 8) da sessão
 * CAPTURADA (por id):
 *  - FENCE ATÔMICO: a verificação da geração e a escrita durável do
 *    fechamento são O MESMO statement SQL (`closeBotSessionFenced`:
 *    `UPDATE computer_sessions ... FROM agents WHERE lifecycle_generation =
 *    esperada`) — sem a janela TOCTOU da rodada 7 (consultar geração e
 *    depois fechar em statements separados). Se uma restauração comitar
 *    antes do statement, o fencing RECUSA (0 linhas → `fencing_refused`) e a
 *    operação antiga aborta SEM fechar gerações alheias; se comitar depois,
 *    a escrita aconteceu com a geração ainda válida e a transição nova é
 *    dona das sessões dela (captura pós-commit + own fenced close).
 *  - Idempotente: `already_closed` (sweep/concorrência/inexistente) é sucesso;
 *  - Falha de persistência PROPAGA (nunca é declarada como fechamento
 *    confirmado) — 3 retries com backoff.
 */
async function closeCapturedBotSessionStrict(
  userId: string,
  id: string,
  expectedGeneration: number | null,
  sessionId: string | null
): Promise<void> {
  if (sessionId === null) return; // nada vivo na captura; o gate recusa novas
  const computerSessions = await computerSessionsManager();
  let lastError: unknown;
  for (let attempt = 1; attempt <= CLOSE_RETRY_ATTEMPTS; attempt++) {
    try {
      if (expectedGeneration === null) {
        // Geração desconhecida (0042 não aplicada / caminho legado):
        // fechamento por id com ownership dupla (sem fence de geração).
        await computerSessions.closeBotSessionByRecord(userId, id, sessionId);
        return;
      }
      const outcome = await computerSessions.closeBotSessionFenced(
        userId,
        id,
        sessionId,
        expectedGeneration
      );
      if (outcome === "fencing_refused") {
        console.warn(
          "[api/bots/[id]] fencing de geração (ATÔMICO): transição concorrente venceu — a higiene é dela; nenhuma sessão de geração alheia é fechada",
          { botId: id, expectedGeneration }
        );
        return;
      }
      return; // closed | already_closed (idempotente)
    } catch (err) {
      lastError = err;
      console.error(
        `[api/bots/[id]] falha ao encerrar sessão capturada do computador (tentativa ${attempt}/${CLOSE_RETRY_ATTEMPTS})`,
        err
      );
      if (attempt < CLOSE_RETRY_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, CLOSE_RETRY_DELAY_MS * attempt));
      }
    }
  }
  throw new ComputerControlPlaneUnavailable(lastError);
}

/** Higiene do caminho IDEMPOTENTE (transição já no estado-alvo): geração atual. */
async function idempotentHygiene(userId: string, id: string, sessionId: string | null): Promise<void> {
  const computerSessions = await computerSessionsManager();
  const life = await computerSessions.botLifecycleFor(userId, id).catch(() => null);
  await closeCapturedBotSessionStrict(userId, id, life ? life.generation : null, sessionId);
}

/**
 * ARQUIVAR (0042): commit CAS → captura por id (pós-commit: completa, o gate
 * já recusa novas) → strict close com fencing → REVERT CAS em falha
 * definitiva. `extraPatch` acompanha o commit; a reversão desfaz APENAS o
 * ciclo de vida. Lança `ComputerControlPlaneUnavailable` com o bot de volta
 * ao estado de origem (ou na geração de uma transição concorrente vencedora).
 */
async function archiveBotWithDurableClose(userId: string, id: string, extraPatch: Record<string, unknown> = {}) {
  // 1. COMMIT CAS do arquivamento (+1 na geração, mesmo UPDATE): a partir
  //    daqui o gate de reserva (FOR UPDATE + EvalPlanQual) recusa novas
  //    sessões deste bot em QUALQUER instância.
  const updated = await commitLifecycleTransition(userId, id, true, extraPatch);
  if (updated.length === 0) {
    // IDEMPOTENTE: já arquivado. Aplica extraPatch (sem nova transição) e
    // faz a higiene idempotente da geração atual (órfão de transição
    // interrompida, se houver).
    let current: Awaited<ReturnType<typeof selectBotRow>> = [];
    if (Object.keys(extraPatch).length > 0) {
      current = await updateBotRow(userId, id, extraPatch);
    }
    const sessionId = await captureLiveBotSessionId(userId, id);
    await idempotentHygiene(userId, id, sessionId);
    return current.length > 0 ? current : selectBotRow(userId, id);
  }
  const generation = Number((updated[0] as { lifecycleGeneration?: number }).lifecycleGeneration ?? 0);
  // 2. CAPTURA por id DEPOIS do commit: conjunto completo e estável (o gate
  //    recusa reservas novas; a captura inclui a reserva que passou na
  //    janela ANTES do commit).
  const sessionId = await captureLiveBotSessionId(userId, id);
  try {
    // 3. STRICT CLOSE COM FENCING (geração + id).
    await closeCapturedBotSessionStrict(userId, id, generation, sessionId);
  } catch (err) {
    // 4. REVERT CAS: sem confirmação durável do encerramento, o bot volta a
    //    ativo SOMENTE se a geração capturada ainda for a atual — uma
    //    transição concorrente legítima NUNCA é sobrescrita.
    try {
      const reverted = await revertLifecycleGeneration(userId, id, generation, false);
      if (reverted.length === 0) {
        console.error(
          "[api/bots/[id]] FALHA AO REVERTER arquivamento (CAS de geração): transição concorrente venceu — estado dela preservado; recuperação: sweep por lease + próxima transição",
          { botId: id, expectedGeneration: generation, cause: err }
        );
      }
    } catch (revertErr) {
      console.error(
        "[api/bots/[id]] FALHA AO REVERTER arquivamento — recuperação: sweep por lease + próxima transição (strict close idempotente)",
        { cause: err, revertErr }
      );
    }
    throw new ComputerControlPlaneUnavailable(err);
  }
  return updated;
}

/**
 * RESTAURAR (0042): CAPTURA do órfão por id ANTES do commit (reservas
 * pós-commit são legítimas e nunca são fechadas pela restauração) → commit
 * CAS → strict close com fencing do órfão capturado → REVERT CAS (bot volta
 * a arquivado) em falha definitiva. O bot NUNCA é entregue ativo herdando
 * sessão órfã de geração antiga.
 */
async function restoreBotWithHygiene(userId: string, id: string, extraPatch: Record<string, unknown> = {}) {
  // 1. CAPTURA ANTES do commit (fail-closed: falha de consulta recusa a
  //    transição sem alterar o bot).
  const sessionId = await captureLiveBotSessionId(userId, id);
  // 2. COMMIT CAS da restauração (+1 na geração, mesmo UPDATE).
  const updated = await commitLifecycleTransition(userId, id, false, extraPatch);
  if (updated.length === 0) {
    // IDEMPOTENTE: já ativo. Higiene do órfão capturado na geração atual.
    let current: Awaited<ReturnType<typeof selectBotRow>> = [];
    if (Object.keys(extraPatch).length > 0) {
      current = await updateBotRow(userId, id, extraPatch);
    }
    await idempotentHygiene(userId, id, sessionId);
    return current.length > 0 ? current : selectBotRow(userId, id);
  }
  const generation = Number((updated[0] as { lifecycleGeneration?: number }).lifecycleGeneration ?? 0);
  try {
    // 3. STRICT CLOSE COM FENCING do órfão capturado (geração + id).
    await closeCapturedBotSessionStrict(userId, id, generation, sessionId);
  } catch (err) {
    // 4. REVERT CAS: o bot volta a ARQUIVADO (estado de origem) somente se
    //    a geração capturada ainda for a atual.
    try {
      const reverted = await revertLifecycleGeneration(userId, id, generation, true);
      if (reverted.length === 0) {
        console.error(
          "[api/bots/[id]] FALHA AO REVERTER restauração (CAS de geração): transição concorrente venceu — estado dela preservado",
          { botId: id, expectedGeneration: generation, cause: err }
        );
      }
    } catch (revertErr) {
      console.error(
        "[api/bots/[id]] FALHA AO REVERTER restauração — recuperação: sweep por lease + próxima transição",
        { cause: err, revertErr }
      );
    }
    throw new ComputerControlPlaneUnavailable(err);
  }
  return updated;
}

/** Normaliza jsonb (tools/knowledge) antes de sair para o editor. */
function serializeBot<T extends { tools: unknown; knowledge: unknown }>(bot: T) {
  // Mesma verdade de /bots: allowlist + executor real (Bot Loja não é
  // "nenhuma ferramenta" no ambiente e "3 ferramentas" na lista).
  return {
    ...bot,
    tools: serializeBotToolIds(bot.tools),
    knowledge: parseBotKnowledge(bot.knowledge),
    toolSummary: deriveBotToolSummary(bot as { name?: string | null; handle?: string | null; tools?: unknown }),
  };
}

/**
 * GET / PATCH / DELETE de um bot.
 *
 * Isolamento: toda operação passa por `loadOwnedBot`, que filtra por
 * `id + userId + kind='bot'`. Bot de outro usuário responde 404 — nunca 403 —
 * para não revelar a existência do recurso.
 */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });

  const { id } = await params;
  try {
    const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
    if (!bot) return NextResponse.json({ error: "Bot não encontrado." }, { status: 404 });
    return NextResponse.json({ bot: serializeBot(bot) });
  } catch (err) {
    console.error("[GET /api/bots/[id]]", err);
    return NextResponse.json({ error: "Erro ao carregar bot." }, { status: 500 });
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });

  const { id } = await params;
  try {
    const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
    if (!bot) return NextResponse.json({ error: "Bot não encontrado." }, { status: 404 });

    const body = await req.json().catch(() => null);
    if (body === null || typeof body !== "object") {
      return NextResponse.json({ error: "Corpo da requisição inválido." }, { status: 400 });
    }
    const record = body as Record<string, unknown>;

    // Favoritar/desfavoritar é uma ação isolada e sempre permitida.
    if (typeof record.isFavorite === "boolean" && Object.keys(record).length === 1) {
      const updated = await getDb()
        .update(agents)
        .set({ isFavorite: record.isFavorite, updatedAt: new Date() })
        .where(and(eq(agents.id, id), eq(agents.userId, user.id)))
        .returning();
      return NextResponse.json({ bot: updated[0] ? serializeBot(updated[0]) : null });
    }

    // Arquivar/restaurar também é ação isolada (soft delete). As direções
    // seguem protocolos distintos: arquivar = commit → close → reverter em
    // falha (invariante no banco); restaurar = close de higiene antes do
    // commit (nunca herdar órfã). Falha do control plane recusa (503).
    if (typeof record.isArchived === "boolean" && Object.keys(record).length === 1) {
      try {
        const updated = record.isArchived
          ? await archiveBotWithDurableClose(user.id, id)
          : await restoreBotWithHygiene(user.id, id);
        return NextResponse.json({ bot: updated[0] ? serializeBot(updated[0]) : null });
      } catch (err) {
        if (err instanceof ComputerControlPlaneUnavailable) {
          return controlPlaneUnavailableResponse(err);
        }
        throw err;
      }
    }

    const parsed = validateBotUpdate(body);
    if (!parsed.ok) {
      return NextResponse.json({ error: parsed.error, field: parsed.field }, { status: 400 });
    }

    const patch: Record<string, unknown> = { ...parsed.value, updatedAt: new Date() };
    if (parsed.value.status !== undefined) {
      // status e isArchived são a mesma decisão de ciclo de vida.
      patch.isArchived = parsed.value.status === "archived";
    }

    // Mesma política da via isArchived isolada: os dois protocolos de ciclo
    // de vida (arquivar com reverter; restaurar com higiene prévia).
    if (typeof patch.isArchived === "boolean") {
      // Campos extras do PATCH acompanham o commit do ciclo de vida; a
      // reversão (arquivar) desfaz apenas o ciclo de vida.
      const extraPatch: Record<string, unknown> = { ...patch };
      delete extraPatch.isArchived;
      try {
        const updated = patch.isArchived
          ? await archiveBotWithDurableClose(user.id, id, extraPatch)
          : await restoreBotWithHygiene(user.id, id, extraPatch);
        return NextResponse.json({ bot: updated[0] ? serializeBot(updated[0]) : null });
      } catch (err) {
        if (err instanceof ComputerControlPlaneUnavailable) {
          return controlPlaneUnavailableResponse(err);
        }
        throw err;
      }
    }

    const updated = await getDb()
      .update(agents)
      .set(patch)
      .where(and(eq(agents.id, id), eq(agents.userId, user.id)))
      .returning();
    return NextResponse.json({ bot: updated[0] ? serializeBot(updated[0]) : null });
  } catch (err) {
    console.error("[PATCH /api/bots/[id]]", err);
    return NextResponse.json({ error: "Erro ao atualizar bot." }, { status: 500 });
  }
}

/**
 * DELETE = arquivamento lógico (sem apagar histórico).
 * As conversas do bot continuam existindo; o FK `conversations.bot_id`
 * é `ON DELETE SET NULL`, então mesmo uma limpeza física não destrói chats.
 */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });

  const { id } = await params;
  try {
    const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
    if (!bot) return NextResponse.json({ error: "Bot não encontrado." }, { status: 404 });

    // Fail-closed com garantia no banco: commit do arquivamento → strict
    // close (fecha inclusive sessões criadas na janela) → reverter em falha
    // definitiva (nenhum estado inconsistente ou bloqueado).
    try {
      const updated = await archiveBotWithDurableClose(user.id, id);
      return NextResponse.json({ bot: updated[0] ? serializeBot(updated[0]) : null, archived: true });
    } catch (err) {
      if (err instanceof ComputerControlPlaneUnavailable) {
        return controlPlaneUnavailableResponse(err);
      }
      throw err;
    }
  } catch (err) {
    console.error("[DELETE /api/bots/[id]]", err);
    return NextResponse.json({ error: "Erro ao arquivar bot." }, { status: 500 });
  }
}
