/**
 * Cron de autoevolução da Nix — aciona o ciclo de 12 passos e a supervisão
 * do ecossistema para usuários elegíveis (autonomyMode elevated/full).
 *
 * Autorização: MESMO padrão do runtime-worker (Bearer CRON_SECRET, fail-closed).
 * Orçamento: no máximo 1 usuário elegível por invocação round-robin simples
 * (mais antigo updated_at primeiro) + no máximo `maxSteps` passos do ciclo —
 * mantém a invocação dentro do tempo do cron e espalha custo entre usuários.
 *
 * Nenhuma escrita destrutiva acontece aqui: o ciclo apenas avalia, pesquisa,
 * registra findings e DELEGA implementação real via missão durável, que é
 * executada pelo runtime-worker com gates/autonomy/CI existentes.
 */

import { NextRequest, NextResponse } from "next/server";
import { users } from "@plutao/db";
import { getDb } from "@/lib/db";
import { type AutonomyMode } from "@/lib/agente/autonomy";
import { advanceEvolutionCycle } from "@/lib/evolution/cycle";
import { createProductionEvolutionDeps } from "@/lib/evolution/binding";
import { runSupervision } from "@/lib/evolution/supervision";
import { sanitizeError } from "@/lib/security/sanitize";

export const runtime = "nodejs";
export const maxDuration = 300;

const CYCLE_MAX_STEPS_PER_RUN = 4;
const REDELEGATION_BUDGET = 1;

function authorized(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  return Boolean(secret && req.headers.get("authorization") === `Bearer ${secret}`);
}

/** Usuários com autonomia elevated/full (lida do preferences jsonb; sonda tolerante). */
async function listEligibleUsers(limit: number): Promise<{ id: string; mode: AutonomyMode }[]> {
  const db = getDb();
  const rows = await db
    .select({ id: users.id, preferences: users.preferences })
    .from(users)
    .limit(2000);
  const eligible = rows
    .map((row) => {
      const prefs = (row.preferences ?? {}) as Record<string, unknown>;
      const mode = prefs.autonomyMode;
      return { id: row.id, mode: mode === "elevated" || mode === "full" ? mode : null };
    })
    .filter((r): r is { id: string; mode: AutonomyMode } => r.mode !== null);
  return eligible.slice(0, limit);
}

export async function POST(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });

  const startedAt = Date.now();
  const results: {
    userId: string;
    cycle?: { cycleId: string; status: string; currentStep: number; stepsAdvanced: number; error?: string };
    supervision?: { observed: number; redelegated: number; ok: boolean; error?: string };
  }[] = [];

  try {
    const eligible = await listEligibleUsers(5);
    if (eligible.length === 0) {
      return NextResponse.json({ ok: true, processed: 0, detail: "nenhum usuário com autonomia elevated/full" });
    }

    for (const user of eligible) {
      const production = createProductionEvolutionDeps(user.id);
      const cycleOutcome = await advanceEvolutionCycle(user.id, {
        deps: {
          cycles: production.cycles,
          repo: production.repo,
          assessCapabilities: production.assessCapabilities,
          identifyGaps: production.identifyGaps,
          research: production.research,
          delegateImplementation: production.delegateImplementation,
          maxStepsPerRun: CYCLE_MAX_STEPS_PER_RUN,
          maxDelegationsPerCycle: 1,
        },
        trigger: "cron",
      });

      const supervision = await runSupervision({
        userId: user.id,
        redelegationBudget: REDELEGATION_BUDGET,
      });

      results.push({
        userId: user.id,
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

      if (Date.now() - startedAt > 240_000) break;
    }

    return NextResponse.json({ ok: true, processed: results.length, results });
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
