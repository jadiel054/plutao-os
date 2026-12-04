/**
 * Supervisão do ecossistema — a Nix coordena bots/agentes/tarefas mesmo
 * sem o usuário presente.
 *
 * REAL, sobre os mecanismos existentes:
 *   - Missões delegadas são lidas de `missions` (hierarquia 0040:
 *     `parent_mission_id` + `delegation_role`) e `executions`.
 *   - Falhas são detectadas por status de missão/execução e erros registrados.
 *   - Re-delegação usa `delegateTaskToBot` (a MESMA função da tool
 *     `bots.delegate`) — nenhuma delegação paralela, nenhum atalho.
 *   - Relatório consolidado com alterações, problemas e pendências.
 *
 * Fail-closed: sem banco disponível, supervisiona nada e informa — nunca
 * inventa estado.
 */

import { and, desc, eq, isNotNull } from "drizzle-orm";
import { missions } from "@plutao/db";
import { getDb } from "@/lib/db";
import { delegateTaskToBot } from "@/lib/bots/network";

export type DelegationObservation = {
  missionId: string;
  botId: string | null;
  objective: string;
  role: string | null;
  status: string;
  currentState: string;
  hasErrors: boolean;
  errorCount: number;
  createdAt: string;
  updatedAt: string;
};

export type SupervisionDecision = {
  missionId: string;
  action: "monitor" | "redelegate" | "escalate";
  reason: string;
};

export type SupervisionReport = {
  ok: true;
  observed: number;
  decisions: SupervisionDecision[];
  redelegated: { missionId: string; botId: string; objective: string }[];
  report: string;
} | {
  ok: false;
  error: string;
};

/** Lê as missões delegadas (filhas) recentes do usuário. */
export async function observeDelegations(opts: {
  userId: string;
  limit?: number;
  listDelegations?: (userId: string, limit: number) => Promise<DelegationObservation[]>;
}): Promise<DelegationObservation[]> {
  if (opts.listDelegations) return opts.listDelegations(opts.userId, opts.limit ?? 20);
  const db = getDb();
  const rows = await db
    .select({
      id: missions.id,
      botId: missions.botId,
      objective: missions.objective,
      role: missions.delegationRole,
      status: missions.status,
      currentState: missions.currentState,
      errors: missions.errors,
      createdAt: missions.createdAt,
      updatedAt: missions.updatedAt,
    })
    .from(missions)
    .where(
      and(
        eq(missions.userId, opts.userId),
        // só missões DELEGADAS (hierarquia 0040) — a raiz do Nix é outro caso.
        isNotNull(missions.parentMissionId)
      )
    )
    .orderBy(desc(missions.createdAt))
    .limit(opts.limit ?? 20);
  return rows.map((row) => ({
    missionId: row.id,
    botId: row.botId,
    objective: row.objective,
    role: row.role,
    status: row.status,
    currentState: row.currentState,
    hasErrors: Array.isArray(row.errors) && row.errors.length > 0,
    errorCount: Array.isArray(row.errors) ? row.errors.length : 0,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
  }));
}

/** Decide o que fazer com cada delegação observada. */
export function decideSupervision(
  observations: readonly DelegationObservation[],
  opts: { redelegationBudget?: number } = {}
): SupervisionDecision[] {
  const budget = opts.redelegationBudget ?? 1;
  let usedBudget = 0;
  return observations.map((obs) => {
    if (obs.status === "COMPLETED" || obs.currentState === "COMPLETED") {
      return { missionId: obs.missionId, action: "monitor" as const, reason: "entrega concluída — sem ação" };
    }
    if (obs.status === "FAILED" && obs.hasErrors && usedBudget < budget) {
      usedBudget++;
      return {
        missionId: obs.missionId,
        action: "redelegate" as const,
        reason: `falha com ${obs.errorCount} erro(s) registrado(s) — re-delegar com contexto do erro`,
      };
    }
    if (obs.status === "FAILED") {
      return {
        missionId: obs.missionId,
        action: "escalate" as const,
        reason: "falha sem orçamento de re-delegação neste ciclo — escalada para revisão",
      };
    }
    return { missionId: obs.missionId, action: "monitor" as const, reason: "em andamento — acompanhamento contínuo" };
  });
}

/**
 * Executa as decisões de re-delegação via `delegateTaskToBot` e devolve o
 * relatório consolidado. `botId` original é reutilizado quando válido.
 */
export async function runSupervision(opts: {
  userId: string;
  limit?: number;
  redelegationBudget?: number;
  listDelegations?: (userId: string, limit: number) => Promise<DelegationObservation[]>;
  delegate?: typeof delegateTaskToBot;
  now?: () => Date;
}): Promise<SupervisionReport> {
  try {
    const observations = await observeDelegations({ userId: opts.userId, limit: opts.limit, listDelegations: opts.listDelegations });
    const decisions = decideSupervision(observations, { redelegationBudget: opts.redelegationBudget });
    const redelegated: { missionId: string; botId: string; objective: string }[] = [];

    const delegate = opts.delegate ?? delegateTaskToBot;
    for (const decision of decisions) {
      if (decision.action !== "redelegate") continue;
      const obs = observations.find((o) => o.missionId === decision.missionId);
      if (!obs?.botId) continue;
      const result = await delegate({
        userId: opts.userId,
        botId: obs.botId,
        objective: obs.objective.slice(0, 500),
        context: `Re-delegação automática da supervisão do Nix: execução anterior falhou (${decision.reason}). Missão original: ${obs.missionId}.`,
        parentMissionId: obs.missionId,
        delegationRole: (obs.role ?? "retry").slice(0, 120),
        idempotencyKey: `supervision:${obs.missionId}:${obs.updatedAt}`,
      });
      if (result.ok) {
        redelegated.push({ missionId: obs.missionId, botId: obs.botId, objective: obs.objective });
      }
    }

    const lines: string[] = [];
    lines.push(`# Relatório de supervisão — ${new Date((opts.now ?? (() => new Date()))()).toISOString()}`);
    lines.push("");
    lines.push(`- Missões delegadas observadas: ${observations.length}`);
    for (const obs of observations) {
      lines.push(`  - [${obs.status}/${obs.currentState}] ${obs.missionId}: ${obs.objective.slice(0, 100)}${obs.hasErrors ? ` — ${obs.errorCount} erro(s)` : ""}`);
    }
    lines.push(`- Decisões: ${decisions.map((d) => `${d.action}(${d.missionId.slice(0, 8)}): ${d.reason}`).join(" | ") || "nenhuma"}`);
    if (redelegated.length > 0) {
      lines.push(`- Re-delegações executadas via bots.delegate: ${redelegated.length}`);
    }
    const pending = decisions.filter((d) => d.action === "escalate").length;
    lines.push(`- Pendências escaladas: ${pending}`);

    return { ok: true, observed: observations.length, decisions, redelegated, report: lines.join("\n") };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
