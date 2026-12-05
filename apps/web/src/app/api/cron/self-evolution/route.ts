/**
 * Cron de autoevolução da Nix — aciona o ciclo de 16 passos, o walker
 * progressivo de conhecimento e a supervisão do ecossistema para usuários
 * elegíveis (autonomyMode elevated/full).
 *
 * Autorização: MESMO padrão do runtime-worker (Bearer CRON_SECRET, fail-closed).
 *
 * Distribuição JUSTA (sem starvation): `cron_cursors` (0045) rotaciona os
 * usuários — o menos recentemente processado vai primeiro, com cursor
 * PERSISTIDO (não é "primeiros N da tabela").
 *
 * Concorrência: exclusão mútua REAL por usuário via LEASE ATÔMICO em
 * `cron_cursors` (UPDATE condicional no banco — só um invocador adquire).
 * Lease expira sozinho (~10min), garantindo recuperação após crash. O guard
 * de ciclo `running` recente permanece como camada ADICIONAL, não primária.
 *
 * Sem persistência do cursor: degradação EXPLÍCITA na resposta — rotação em
 * memória best-effort, sem garantias de exclusão mútua ou fairness.
 *
 * Conhecimento: refresh incremental por HEAD SHA a cada passagem; quando a
 * migration 0045 está aplicada, o walker progressivo analisa CONTEÚDO com
 * orçamento por execução (checkpoint + retomada — cobertura completa ao
 * longo das execuções, nunca amostra como total).
 *
 * Nenhuma escrita destrutiva acontece aqui: o ciclo apenas avalia, pesquisa,
 * registra findings e DELEGA implementação real via missão durável, que é
 * executada pelo runtime-worker com gates/autonomy/CI existentes.
 */

import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { users } from "@plutao/db";
import { getDb } from "@/lib/db";
import { type AutonomyMode } from "@/lib/agente/autonomy";
import { advanceEvolutionCycle, TOTAL_STEPS } from "@/lib/evolution/cycle";
import {
  createProductionEvolutionDeps,
  progressiveAnalyzeRepo,
  refreshRepoKnowledge,
} from "@/lib/evolution/binding";
import { runSupervision } from "@/lib/evolution/supervision";
import { createDrizzleCronCursorStore, pickFallbackUsers } from "@/lib/evolution/supervisionStore";
import { selfEvolutionEnabled } from "@/lib/evolution/flags";
import { sanitizeError } from "@/lib/security/sanitize";

export const runtime = "nodejs";
export const maxDuration = 300;

const USERS_PER_RUN = 5;
const CYCLE_MAX_STEPS_PER_RUN = 4;
const REDELEGATION_BUDGET = 1;
/** Guard adicional de concorrência: ciclo running tocado há menos disso é pulado. */
const RUNNING_FRESHNESS_MS = 5 * 60_000;
/** Lease de execução por usuário: expira sozinho, permitindo recuperação pós-crash. */
const LEASE_MS = 10 * 60_000;
/** Orçamento do walker progressivo por usuário/execução. */
const WALKER_MAX_FILES_PER_RUN = 40;
const TOTAL_TIME_BUDGET_MS = 240_000;

/**
 * Comparação em tempo constante via digest SHA-256: evita tanto o vazamento
 * de informação por timing quanto por tamanho (timingSafeEqual exige buffers
 * de mesmo comprimento — o hash normaliza isso).
 */
function safeSecretEqual(received: string, expected: string): boolean {
  const a = crypto.createHash("sha256").update(received, "utf8").digest();
  const b = crypto.createHash("sha256").update(expected, "utf8").digest();
  return crypto.timingSafeEqual(a, b);
}

function authorized(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const header = req.headers.get("authorization") ?? "";
  if (!secret || !header.startsWith("Bearer ")) return false;
  return safeSecretEqual(header.slice("Bearer ".length), secret);
}

/** Usuários com autonomia elevated/full (lida do preferences jsonb; sonda tolerante). */
async function listEligibleUsers(): Promise<{ id: string; mode: AutonomyMode }[]> {
  const db = getDb();
  const rows = await db
    .select({ id: users.id, preferences: users.preferences })
    .from(users)
    .limit(2000);
  return rows
    .map((row) => {
      const prefs = (row.preferences ?? {}) as Record<string, unknown>;
      const mode = prefs.autonomyMode;
      return { id: row.id, mode: mode === "elevated" || mode === "full" ? mode : null };
    })
    .filter((r): r is { id: string; mode: AutonomyMode } => r.mode !== null);
}

type CronResult = {
  userId: string;
  skipped?: string;
  knowledge?: { refreshed: boolean; analyzed?: number; pending?: number; complete?: boolean; note?: string };
  cycle?: { cycleId: string; status: string; currentStep: number; stepsAdvanced: number; error?: string };
  supervision?: { observed: number; redelegated: number; ok: boolean; error?: string };
};

export async function POST(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  // Flag mestra (item 5): autoevolução periódica é OPT-IN — default OFF.
  if (!selfEvolutionEnabled()) {
    return NextResponse.json({
      ok: false,
      disabled: true,
      reason: "autoevolução desabilitada — defina NIX_SELF_EVOLUTION_ENABLED=1 para ativar (default OFF)",
    });
  }

  const startedAt = Date.now();
  const results: CronResult[] = [];

  try {
    const eligible = await listEligibleUsers();
    if (eligible.length === 0) {
      return NextResponse.json({ ok: true, processed: 0, detail: "nenhum usuário com autonomia elevated/full" });
    }

    const cursors = createDrizzleCronCursorStore();
    const cursorsAvailable = await cursors.available();
    const guarantees = cursorsAvailable
      ? { concurrency: true, fairness: true, note: null as string | null }
      : {
          concurrency: false,
          fairness: false,
          note: "cursor persistido indisponível — rotação em memória best-effort; garantias de exclusão mútua e fairness NÃO mantidas nesta execução",
        };
    const eligibleIds = eligible.map((u) => u.id);
    const candidates = cursorsAvailable
      ? await cursors.pickDueUsers(eligibleIds, USERS_PER_RUN)
      : pickFallbackUsers(eligibleIds, USERS_PER_RUN);
    const leaseOwner = `cron-${process.pid}-${crypto.randomUUID()}`;

    for (const userId of candidates) {
      if (results.length > 0 && Date.now() - startedAt > TOTAL_TIME_BUDGET_MS) break;

      if (cursorsAvailable && !(await cursors.tryAcquire(userId, LEASE_MS, leaseOwner))) {
        results.push({ userId, skipped: "lease ativo — usuário em processamento por outra execução" });
        continue;
      }

      try {
        const production = createProductionEvolutionDeps(userId);

        // Guard ADICIONAL: ciclo running tocado recentemente → pular usuário
        // (o lease atômico é o mecanismo primário de exclusão mútua).
        if (await production.cycles.available()) {
          const running = await production.cycles.latestRunning(userId);
          if (running && Date.now() - new Date(running.updatedAt).getTime() < RUNNING_FRESHNESS_MS) {
            results.push({ userId, skipped: "ciclo running atualizado há menos de 5min — evitando execução concorrente" });
            continue;
          }
        }

        // Conhecimento: refresh incremental por HEAD + walker progressivo de conteúdo.
        let knowledge: CronResult["knowledge"];
        try {
          const scan = await refreshRepoKnowledge(userId);
          if (scan.ok && !scan.skipped) {
            const walk = await progressiveAnalyzeRepo(userId, {
              maxFiles: WALKER_MAX_FILES_PER_RUN,
            });
            knowledge = walk.ok
              ? { refreshed: true, analyzed: walk.analyzed, pending: walk.coverage.pending, complete: walk.complete }
              : { refreshed: true, note: `walker indisponível: ${walk.error}` };
          } else if (scan.ok) {
            knowledge = { refreshed: false, note: `autoconhecimento em dia (HEAD ${scan.headSha.slice(0, 7)})` };
          } else {
            knowledge = { refreshed: false, note: `scan indisponível: ${scan.code}` };
          }
        } catch (err) {
          knowledge = { refreshed: false, note: sanitizeError(err instanceof Error ? err.message : String(err)) };
        }

        const cycleOutcome = await advanceEvolutionCycle(userId, {
          deps: {
            cycles: production.cycles,
            repo: production.repo,
            assessCapabilities: production.assessCapabilities,
            identifyGaps: production.identifyGaps,
            research: production.research,
            delegateImplementation: production.delegateImplementation,
            getMissionStatus: production.getMissionStatus,
            chooseAlternativeBot: production.chooseAlternativeBot,
            maxStepsPerRun: CYCLE_MAX_STEPS_PER_RUN,
            maxDelegationsPerCycle: 1,
            maxCorrectionsPerCycle: 1,
            maxAlternativeAttemptsPerCycle: 1,
          },
          trigger: "cron",
        });

        const supervision = await runSupervision({
          userId,
          redelegationBudget: REDELEGATION_BUDGET,
          supervisionActions: production.supervisionActions,
          chooseAlternativeBot: async (_uid, failed) =>
            (await production.chooseAlternativeBot(_uid, failed))?.botId ?? null,
        });

        results.push({
          userId,
          knowledge,
          cycle: cycleOutcome.ok
            ? {
                cycleId: cycleOutcome.cycleId,
                status: cycleOutcome.status,
                currentStep: cycleOutcome.currentStep,
                stepsAdvanced: cycleOutcome.stepsAdvanced,
              }
            : { cycleId: "", status: "error", currentStep: 0, stepsAdvanced: 0, error: sanitizeError(cycleOutcome.error) },
          supervision: supervision.ok
            ? { observed: supervision.observed, redelegated: supervision.redelegated.length, ok: true }
            : { observed: 0, redelegated: 0, ok: false, error: sanitizeError(supervision.error) },
        });

        const cycleIdForCursor = cycleOutcome.ok ? cycleOutcome.cycleId : null;
        if (cursorsAvailable) {
          await cursors.touch(userId, cycleIdForCursor);
        }
      } finally {
        if (cursorsAvailable) await cursors.release(userId, leaseOwner);
      }
    }

    return NextResponse.json({ ok: true, processed: results.length, results, totalSteps: TOTAL_STEPS, guarantees });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: sanitizeError(err instanceof Error ? err.message : String(err)) },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  return NextResponse.json({
    ok: true,
    health: "self-evolution cron operacional",
    enabled: selfEvolutionEnabled(),
  });
}
