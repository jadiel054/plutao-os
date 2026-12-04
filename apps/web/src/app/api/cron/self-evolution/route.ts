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
 * Concorrência: um usuário com ciclo `running` ATUALIZADO RECENTEMENTE é
 * pulado (evita duas invocações avançando o mesmo ciclo em paralelo); ciclo
 * running antigo é retomado de onde parou (checkpoint por `step`).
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
import { createDrizzleCronCursorStore } from "@/lib/evolution/supervisionStore";
import { sanitizeError } from "@/lib/security/sanitize";

export const runtime = "nodejs";
export const maxDuration = 300;

const USERS_PER_RUN = 5;
const CYCLE_MAX_STEPS_PER_RUN = 4;
const REDELEGATION_BUDGET = 1;
/** Guard de concorrência: ciclo running tocado há menos disso é pulado. */
const RUNNING_FRESHNESS_MS = 5 * 60_000;
/** Orçamento do walker progressivo por usuário/execução. */
const WALKER_MAX_FILES_PER_RUN = 40;
const TOTAL_TIME_BUDGET_MS = 240_000;

function authorized(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  return Boolean(secret && req.headers.get("authorization") === `Bearer ${secret}`);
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

export async function POST(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });

  const startedAt = Date.now();
  const results: {
    userId: string;
    skipped?: string;
    knowledge?: { refreshed: boolean; analyzed?: number; pending?: number; complete?: boolean; note?: string };
    cycle?: { cycleId: string; status: string; currentStep: number; stepsAdvanced: number; error?: string };
    supervision?: { observed: number; redelegated: number; ok: boolean; error?: string };
  }[] = [];

  try {
    const eligible = await listEligibleUsers();
    if (eligible.length === 0) {
      return NextResponse.json({ ok: true, processed: 0, detail: "nenhum usuário com autonomia elevated/full" });
    }

    // Rotação justa e PERSISTIDA — usuários menos recentemente processados primeiro.
    const cursors = createDrizzleCronCursorStore();
    const picked = (await cursors.available())
      ? await cursors.pickDueUsers(eligible.map((u) => u.id), USERS_PER_RUN)
      : eligible.slice(0, USERS_PER_RUN).map((u) => u.id);

    for (const userId of picked) {
      if (results.length > 0 && Date.now() - startedAt > TOTAL_TIME_BUDGET_MS) break;
      const production = createProductionEvolutionDeps(userId);

      // Guard de concorrência: ciclo running tocado recentemente → pular usuário.
      if (await production.cycles.available()) {
        const running = await production.cycles.latestRunning(userId);
        if (running && Date.now() - new Date(running.updatedAt).getTime() < RUNNING_FRESHNESS_MS) {
          results.push({ userId, skipped: "ciclo running atualizado há menos de 5min — evitando execução concorrente" });
          continue;
        }
      }

      // Conhecimento: refresh incremental por HEAD + walker progressivo de conteúdo.
      let knowledge: (typeof results)[number]["knowledge"];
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
      if (await cursors.available()) {
        await cursors.touch(userId, cycleIdForCursor);
      }
    }

    return NextResponse.json({ ok: true, processed: results.length, results, totalSteps: TOTAL_STEPS });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: sanitizeError(err instanceof Error ? err.message : String(err)) },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  return NextResponse.json({ ok: true, health: "self-evolution cron operacional" });
}
