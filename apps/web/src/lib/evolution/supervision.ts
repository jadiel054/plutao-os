/**
 * Supervisão do ecossistema — a Nix coordena bots/agentes/tarefas mesmo
 * sem o usuário presente.
 *
 * REAL, sobre os mecanismos existentes:
 *   - Missões delegadas são lidas de `missions` (hierarquia 0040:
 *     `parent_mission_id` + `delegation_role`) e `executions`.
 *   - Erros REAIS são lidos do journal da missão (`missions.errors`) e
 *     CLASSIFICADOS (`classifyFailureCause`) em causa provável: código,
 *     ferramenta, permissão, ambiente ou limite do agente.
 *   - Re-delega via `delegateTaskToBot` (a MESMA função da tool
 *     `bots.delegate`) passando o ERRO CONCRETO no contexto — o executor
 *     recebe o que falhou, não um "tente de novo".
 *   - Limites de tentativa por missão, backoff exponencial entre tentativas,
 *     dedup por idempotencyKey e auditoria em `supervision_actions` (0045).
 *   - Agente ALTERNATIVO quando o executor repetidamente falha por
 *     limitação própria (dep injetada; produção: diretório de bots).
 *
 * Fail-closed: sem banco disponível, supervisiona nada e informa — nunca
 * inventa estado.
 */

import { and, desc, eq, isNotNull } from "drizzle-orm";
import { missions } from "@plutao/db";
import { getDb } from "@/lib/db";
import { delegateTaskToBot } from "@/lib/bots/network";
import {
  classifyFailureCause,
  createMemorySupervisionActionStore,
  type SupervisionActionStore,
  type SupervisionCause,
} from "./supervisionStore";

export type DelegationObservation = {
  missionId: string;
  botId: string | null;
  objective: string;
  role: string | null;
  status: string;
  currentState: string;
  hasErrors: boolean;
  errorCount: number;
  /** Erros REAIS registrados na missão (base da classificação de causa). */
  errors?: string[];
  createdAt: string;
  updatedAt: string;
};

export type SupervisionDecision = {
  missionId: string;
  action: "monitor" | "redelegate" | "escalate" | "defer";
  reason: string;
  cause?: SupervisionCause;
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
  return rows.map((row) => {
    const errors = Array.isArray(row.errors) ? (row.errors as unknown[]).map((e) => String(e)) : [];
    return {
      missionId: row.id,
      botId: row.botId,
      objective: row.objective,
      role: row.role,
      status: row.status,
      currentState: row.currentState,
      hasErrors: errors.length > 0,
      errorCount: errors.length,
      errors: errors.slice(0, 5),
      createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
      updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
    };
  });
}

/**
 * Decide o que fazer com cada delegação observada. Sem contexto extra,
 * mantém a política simples por orçamento. Com `attemptsByMission`,
 * `causesByMission` e backoff, aplica limites reais:
 *   - limite de tentativas por missão → escalate (nunca repetir para sempre);
 *   - causa permission_denied → escalate (re-delegar não resolve permissão);
 *   - backoff não decorrido → defer (aguardar antes de nova tentativa).
 */
export function decideSupervision(
  observations: readonly DelegationObservation[],
  opts: {
    redelegationBudget?: number;
    maxAttemptsPerMission?: number;
    attemptsByMission?: ReadonlyMap<string, number>;
    causesByMission?: ReadonlyMap<string, SupervisionCause>;
    lastRedelegateAtByMission?: ReadonlyMap<string, number>;
    cooldownMs?: number;
    now?: () => Date;
  } = {}
): SupervisionDecision[] {
  const budget = opts.redelegationBudget ?? 1;
  const maxAttempts = opts.maxAttemptsPerMission ?? 3;
  const cooldownMs = opts.cooldownMs ?? 30 * 60_000;
  const nowMs = (opts.now ?? (() => new Date()))().getTime();
  let usedBudget = 0;
  return observations.map((obs) => {
    if (obs.status === "COMPLETED" || obs.currentState === "COMPLETED") {
      return { missionId: obs.missionId, action: "monitor" as const, reason: "entrega concluída — sem ação" };
    }
    if (obs.status !== "FAILED") {
      return { missionId: obs.missionId, action: "monitor" as const, reason: "em andamento — acompanhamento contínuo" };
    }

    const cause =
      opts.causesByMission?.get(obs.missionId) ??
      classifyFailureCause((obs.errors ?? []).join(" | "));
    const attempts = opts.attemptsByMission?.get(obs.missionId) ?? 0;

    if (attempts >= maxAttempts) {
      return {
        missionId: obs.missionId,
        action: "escalate" as const,
        cause,
        reason: `limite de ${maxAttempts} tentativa(s) de correção atingido sem sucesso — escalado para revisão de estratégia`,
      };
    }
    if (cause === "permission_denied") {
      return {
        missionId: obs.missionId,
        action: "escalate" as const,
        cause,
        reason: "falha é de PERMISSÃO/autorização — re-delegar ao mesmo executor não resolve; escalado",
      };
    }
    const lastAt = opts.lastRedelegateAtByMission?.get(obs.missionId);
    if (lastAt != null && nowMs - lastAt < cooldownMs * Math.pow(2, Math.max(0, attempts - 1))) {
      return {
        missionId: obs.missionId,
        action: "defer" as const,
        cause,
        reason: `backoff ativo após ${attempts} tentativa(s) — próxima tentativa somente após o intervalo`,
      };
    }
    if (obs.hasErrors && usedBudget < budget) {
      usedBudget++;
      return {
        missionId: obs.missionId,
        action: "redelegate" as const,
        cause,
        reason: `falha classificada como ${cause} com ${obs.errorCount} erro(s) — re-delegar com o erro concreto e instrução de mudar de estratégia`,
      };
    }
    return {
      missionId: obs.missionId,
      action: "escalate" as const,
      cause,
      reason: "falha sem orçamento de re-delegação neste ciclo — escalada para revisão",
    };
  });
}

/**
 * Executa as decisões de re-delegação via `delegateTaskToBot` e devolve o
 * relatório consolidado. Escolhe bot ALTERNATIVO quando disponível e a causa
 * indica limite do agente; transmite o ERRO CONCRETO no contexto; registra
 * cada ação em `supervision_actions` (auditoria + dedup + tentativas).
 */
/** Candidato a agente alternativo (diretório de bots do usuário). */
export type BotCompetencyCandidate = {
  id: string;
  name?: string | null;
  status: string;
  isArchived: boolean;
  /** Especialidade declarada do bot (quando existir). */
  specialty?: string | null;
  /** IDs de capacidades (quando existirem). */
  capabilities?: readonly string[];
  /** IDs de ferramentas permitidas (allowlist do bot). */
  tools?: readonly string[];
  /** Disponibilidade (default: disponível). false desqualifica o candidato. */
  available?: boolean;
};

/** Histórico de execução agregado por bot (total + tarefas COMPARÁVEIS). */
export type BotExecutionStat = {
  total: number;
  succeeded: number;
  /** Tarefas da MESMA categoria da missão atual (comparáveis). */
  comparableTotal?: number;
  comparableSucceeded?: number;
};

/** Perfil de competência exigido pela missão (quando conhecido). */
export type MissionCompetencyProfile = {
  category?: string | null;
  requiredTools?: readonly string[];
};

/**
 * Score COMPONTO de competência: especialidade compatível com a categoria da
 * missão, cobertura de ferramentas exigidas, taxa de sucesso em tarefas
 * COMPARÁVEIS (peso maior) e taxa global (peso menor). Cada componente só
 * pontua quando há DADO REAL; nada é inventado.
 */
function competencyScore(
  bot: BotCompetencyCandidate,
  stat: BotExecutionStat | undefined,
  mission: MissionCompetencyProfile | undefined
): { score: number; signals: number } {
  let score = 0;
  let signals = 0;
  if (mission?.category && bot.specialty) {
    signals += 1;
    if (bot.specialty === mission.category) score += 2;
  }
  const requiredTools = mission?.requiredTools ?? [];
  if (requiredTools.length > 0 && Array.isArray(bot.tools) && bot.tools.length > 0) {
    signals += 1;
    const present = requiredTools.filter((t) => bot.tools!.includes(t)).length;
    score += (present / requiredTools.length) * 1.5;
  }
  if (stat && (stat.comparableTotal ?? 0) > 0) {
    signals += 1;
    score += ((stat.comparableSucceeded ?? 0) / (stat.comparableTotal as number)) * 2;
  } else if (stat && stat.total > 0) {
    signals += 1;
    score += (stat.succeeded / stat.total) * 1;
  }
  return { score, signals };
}

/**
 * Ranking por COMPETÊNCIA: ativo, não arquivado, disponível, ≠ bot que
 * falhou; score composto (especialidade + ferramentas + histórico comparável
 * + histórico global), desempate por nome. Sem NENHUM dado de competência
 * para NENHUM candidato: NÃO inventa pontuação — fallback seguro com
 * limitação explícita registrada.
 */
export function rankAlternativeBots(
  directory: readonly BotCompetencyCandidate[],
  stats: ReadonlyMap<string, BotExecutionStat>,
  failedBotId: string | null,
  mission?: MissionCompetencyProfile
): { botId: string; basis: "competence" | "fallback"; limitation?: string } | null {
  const eligible = directory
    .filter((b) => b.id !== failedBotId && !b.isArchived && b.status === "active" && b.available !== false)
    .sort((a, b) => (a.name ?? a.id).localeCompare(b.name ?? b.id));
  if (eligible.length === 0) return null;

  const scored = eligible
    .map((bot) => ({ bot, stat: stats.get(bot.id), ...competencyScore(bot, stats.get(bot.id), mission) }))
    .filter((s) => s.signals > 0)
    .sort((a, b) => b.score - a.score || (a.bot.name ?? a.bot.id).localeCompare(b.bot.name ?? b.bot.id));

  const best = scored[0];
  if (best) {
    const notes: string[] = [];
    if (best.stat && best.stat.total < 3 && !((best.stat.comparableTotal ?? 0) > 0)) {
      notes.push(`amostra pequena (${best.stat.total} execução(ões))`);
    }
    if (best.stat && best.stat.total > 0 && best.stat.succeeded / best.stat.total < 0.5) {
      notes.push(`histórico de sucesso baixo (${best.stat.succeeded}/${best.stat.total})`);
    }
    return { botId: best.bot.id, basis: "competence", limitation: notes.length > 0 ? notes.join("; ") : undefined };
  }

  return {
    botId: eligible[0].id,
    basis: "fallback",
    limitation:
      "sem dados suficientes de competência (especialidade, ferramentas exigidas, histórico comparável) — alternativa segura em ordem de nome",
  };
}

export async function runSupervision(opts: {
  userId: string;
  limit?: number;
  redelegationBudget?: number;
  maxAttemptsPerMission?: number;
  cooldownMs?: number;
  listDelegations?: (userId: string, limit: number) => Promise<DelegationObservation[]>;
  delegate?: typeof delegateTaskToBot;
  /** Auditoria/persistência das ações (produção: drizzle; default: memória). */
  supervisionActions?: SupervisionActionStore;
  /** Bot alternativo (produção: ranking por competência, ≠ bot que falhou). */
  chooseAlternativeBot?: (
    userId: string,
    failed: { missionId: string; botId: string | null; cause: SupervisionCause; errors: readonly string[] }
  ) => Promise<string | { botId: string; basis?: string; limitation?: string } | null>;
  now?: () => Date;
}): Promise<SupervisionReport> {
  try {
    const now = opts.now ?? (() => new Date());
    const actions = opts.supervisionActions ?? createMemorySupervisionActionStore();
    const observations = await observeDelegations({ userId: opts.userId, limit: opts.limit, listDelegations: opts.listDelegations });

    const attemptsByMission = new Map<string, number>();
    const lastRedelegateAtByMission = new Map<string, number>();
    const causesByMission = new Map<string, SupervisionCause>();
    if (await actions.available()) {
      for (const obs of observations) {
        const history = await actions.listByMission(opts.userId, obs.missionId);
        attemptsByMission.set(obs.missionId, history.length);
        const lastRedelegate = [...history].reverse().find((h) => h.decision === "redelegate");
        if (lastRedelegate) lastRedelegateAtByMission.set(obs.missionId, new Date(lastRedelegate.createdAt).getTime());
        causesByMission.set(obs.missionId, classifyFailureCause((obs.errors ?? []).join(" | ")));
      }
    }

    const decisions = decideSupervision(observations, {
      redelegationBudget: opts.redelegationBudget,
      maxAttemptsPerMission: opts.maxAttemptsPerMission,
      attemptsByMission,
      causesByMission,
      lastRedelegateAtByMission,
      cooldownMs: opts.cooldownMs,
      now,
    });
    const redelegated: { missionId: string; botId: string; objective: string }[] = [];

    const delegate = opts.delegate ?? delegateTaskToBot;
    for (const decision of decisions) {
      const obs = observations.find((o) => o.missionId === decision.missionId);
      if (!obs) continue;
      if (decision.action === "redelegate") {
        const cause = decision.cause ?? "unknown";
        const errors = obs.errors ?? [];
        const alternative =
          (cause === "agent_limitation" || cause === "code_error") && opts.chooseAlternativeBot
            ? await opts.chooseAlternativeBot(opts.userId, {
                missionId: obs.missionId,
                botId: obs.botId,
                cause,
                errors,
              })
            : null;
        const chosenAlternative =
          typeof alternative === "string" ? { botId: alternative } : alternative;
        const targetBotId = chosenAlternative?.botId ?? obs.botId;
        if (!targetBotId) continue;
        const errorContext = errors.slice(0, 3).join(" | ") || "sem detalhes registrados";
        const result = await delegate({
          userId: opts.userId,
          botId: targetBotId,
          objective: obs.objective.slice(0, 500),
          context: [
            `Re-delegação da supervisão da Nix (tentativa ${(attemptsByMission.get(obs.missionId) ?? 0) + 1}).`,
            `Missão original: ${obs.missionId}. Causa classificada: ${cause}.`,
            `ERROS REAIS observados: ${errorContext}.`,
            chosenAlternative
              ? `Executor anterior (${obs.botId ?? "n/d"}) falhou repetidamente — estratégia DEVE mudar, não repetir a mesma abordagem.${chosenAlternative.basis ? ` Escolha do agente por: ${chosenAlternative.basis}.` : ""}${chosenAlternative.limitation ? ` LIMITAÇÃO: ${chosenAlternative.limitation}.` : ""}`
              : "A estratégia anterior falhou: mude a abordagem com base no erro acima.",
          ].join(" "),
          parentMissionId: obs.missionId,
          delegationRole: (obs.role ?? "retry").slice(0, 120),
          idempotencyKey: `supervision:${obs.missionId}:${attemptsByMission.get(obs.missionId) ?? 0}`,
        });
        if (result.ok) {
          redelegated.push({ missionId: obs.missionId, botId: targetBotId, objective: obs.objective });
        }
        if (await actions.available()) {
          await actions.record(opts.userId, {
            missionId: obs.missionId,
            attempt: (attemptsByMission.get(obs.missionId) ?? 0) + 1,
            decision: "redelegate",
            cause,
            errorSummary: errorContext.slice(0, 500),
            targetBotId,
            reason: decision.reason,
          });
        }
      } else if (decision.action !== "monitor" && (await actions.available())) {
        await actions.record(opts.userId, {
          missionId: obs.missionId,
          attempt: (attemptsByMission.get(obs.missionId) ?? 0) + 1,
          decision: decision.action === "escalate" ? "escalate" : "defer",
          cause: decision.cause ?? classifyFailureCause((obs.errors ?? []).join(" | ")),
          errorSummary: (obs.errors ?? []).slice(0, 3).join(" | ").slice(0, 500) || null,
          targetBotId: obs.botId,
          reason: decision.reason,
        });
      }
    }

    const lines: string[] = [];
    lines.push(`# Relatório de supervisão — ${now().toISOString()}`);
    lines.push("");
    lines.push(`- Missões delegadas observadas: ${observations.length}`);
    for (const obs of observations) {
      lines.push(`  - [${obs.status}/${obs.currentState}] ${obs.missionId}: ${obs.objective.slice(0, 100)}${obs.hasErrors ? ` — ${obs.errorCount} erro(s)` : ""}`);
    }
    lines.push(`- Decisões: ${decisions.map((d) => `${d.action}${d.cause ? `(${d.cause})` : ""}(${d.missionId.slice(0, 8)}): ${d.reason}`).join(" | ") || "nenhuma"}`);
    if (redelegated.length > 0) {
      lines.push(`- Re-delegações executadas via bots.delegate (com erro concreto no contexto): ${redelegated.length}`);
    }
    const pending = decisions.filter((d) => d.action === "escalate").length;
    lines.push(`- Pendências escaladas: ${pending}`);

    return { ok: true, observed: observations.length, decisions, redelegated, report: lines.join("\n") };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
