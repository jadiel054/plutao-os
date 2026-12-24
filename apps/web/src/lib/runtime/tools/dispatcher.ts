import { createHash, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { executions, missions } from "@plutao/db";
import { getDb } from "@/lib/db";
import { parseEvidence, type EvidenceItem } from "@/lib/missions/ownership";
import { classifyToolEvidence } from "@/lib/missions/evidenceTrust";
import { recordToolOnMissionPlan } from "@/lib/missions/planEvents";
import { getOwnedExecution } from "@/lib/runtime/service";
import { RECOVERABLE, type ExecutionStatus } from "@/lib/runtime/types";
import { runNote } from "./note";
import { runFilesystem } from "./filesystem";
import {
  runBotsSearch,
  runBotsStatus,
  runBotsMessage,
  runBotsDelegate,
  runBotsOverview,
  runBotsChildren,
  runBotsRemember,
  runBotsWorkspaceList,
  runBotsWorkspaceRead,
  runBotsWorkspaceWrite,
} from "./botsNetwork";
import { runProcess } from "./process";
import { runGithub } from "./github";
import { runVercel } from "./vercel";
import { runSupabase } from "./supabase";
import { runTelegram } from "./telegram";
import { runCloudflare } from "./cloudflare";
import { runRender } from "./render";
import { runExportTool } from "./export";
import {
  runSelfRepoRefresh,
  runSelfRepoQuery,
  runSelfRepoAsk,
  runSelfRepoRisk,
  runSelfEvolutionStatus,
  runSelfEvolutionStart,
  runSelfEvolutionTrack,
  runSelfResearchRun,
  runSelfSupervisionReport,
} from "./selfTools";
import { runArtemis } from "./artemis";
import { runAutomationExecutor } from "./automation";
import { runComputerAgentStep } from "@/lib/chat/computerAgentTool";
import { isToolName, KNOWN_TOOLS, type ToolName, type ToolResult } from "./types";
import { evaluateInternalTool, getEnabledCapabilities, isInternalTool } from "@/lib/capabilities/registry";
import {
  alternativesForTool,
  classifyObstacle,
  DEFAULT_RECOVERY_POLICY,
  planRecovery,
  type RecoveryPlan,
} from "@/lib/agentic/obstacle-recovery";
import {
  findApplicableExperiences,
  recordExperience,
} from "@/lib/agentic/experience-store";
import {
  rankForRecovery,
  retryDecision,
  successExperienceFor,
  summarizeKnownIssues,
} from "@/lib/agentic/dispatch-recovery";
import type { OperationalKnowledge } from "@/lib/agentic/operational-knowledge";
import { isToolAllowedBySpecialist } from "@/lib/missions/specialistProfiles";
import { emitAction, emitObservation } from "@/lib/events/appendConversationEvent";
import { sanitizeText } from "@/lib/security/sanitize";

function inputHash(name: string, input: string): string {
  return createHash("sha256").update(`${name}\0${input}`).digest("hex").slice(0, 16);
}

/** Experiência mínima (local) para resumir a falha corrente nos knownIssues. */
function failedKnowledge(tool: string, error?: string): OperationalKnowledge {
  return {
    id: "local-" + inputHash(tool, error ?? ""),
    subject: tool,
    kind: "failed_method",
    method: "dispatchTool(" + tool + ")",
    observedAt: new Date().toISOString(),
    requirements: {},
    limitations: [],
    usefulFor: [],
    evidence: [],
    cause: error,
  };
}

async function dispatchLocal(
  name: ToolName,
  input: string,
  opts: { executionId?: string; userId: string; conversationId?: string | null; missionId?: string | null }
): Promise<ToolResult> {
  switch (name) {
    case "note":
      return runNote(input);
    case "filesystem":
      // O write de uma missão é persistido em `artifacts` na mesma invocação
      // (download/preview no Cockpit) — mesmo contrato do export.
      return await runFilesystem(input, opts.executionId, opts.userId, opts.missionId ?? undefined);
    case "bots.search":
      return await runBotsSearch(input, opts);
    case "bots.status":
      return await runBotsStatus(input, opts);
    case "bots.message":
      return await runBotsMessage(input, opts);
    case "bots.delegate":
      return await runBotsDelegate(input, opts);
    case "bots.overview":
      return await runBotsOverview(input, opts);
    case "bots.children":
      return await runBotsChildren(input, opts);
    case "bots.remember":
      return await runBotsRemember(input, opts);
    case "bots.workspace.list":
      return await runBotsWorkspaceList(input, opts);
    case "bots.workspace.read":
      return await runBotsWorkspaceRead(input, opts);
    case "bots.workspace.write":
      return await runBotsWorkspaceWrite(input, opts);
    case "process":
      return await runProcess(input, opts.executionId, opts.userId);
    case "github":
      return await runGithub(input, opts.userId, opts.executionId);
    case "vercel":
      return await runVercel(input, opts.userId, opts.executionId);
    case "supabase":
      return await runSupabase(input, opts.userId, opts.executionId);
    case "telegram":
      return await runTelegram(input, opts.userId, opts.executionId);
    case "cloudflare":
      return await runCloudflare(input, opts.userId, opts.executionId);
    case "render":
      return await runRender(input, opts.userId, opts.executionId);
    case "artemis":
      return await runArtemis(input, opts.userId, opts.executionId);
    case "maestro":
      return await runAutomationExecutor("maestro", input, opts.userId, opts.executionId);
    case "appium":
      return await runAutomationExecutor("appium", input, opts.userId, opts.executionId);
    case "playwright":
      return await runAutomationExecutor("playwright", input, opts.userId, opts.executionId);
    case "androidworld":
      return await runAutomationExecutor("androidworld", input, opts.userId, opts.executionId);
    case "computer":
      return await runComputerAgentStep({
        userId: opts.userId,
        conversationId: opts.conversationId ?? null,
        input,
        tool: name,
      });
    case "self.repo.refresh":
      return await runSelfRepoRefresh(input, opts.userId);
    case "self.repo.query":
      return await runSelfRepoQuery(input, opts.userId);
    case "self.repo.ask":
      return await runSelfRepoAsk(input, opts.userId);
    case "self.repo.risk":
      return await runSelfRepoRisk(input);
    case "self.evolution.status":
      return await runSelfEvolutionStatus(input, opts.userId);
    case "self.evolution.start":
      return await runSelfEvolutionStart(input, opts.userId);
    case "self.evolution.track":
      return await runSelfEvolutionTrack(input, opts.userId);
    case "self.research.run":
      return await runSelfResearchRun(input, opts.userId);
    case "self.supervision.report":
      return await runSelfSupervisionReport(input, opts.userId);
    case "files.export_pdf":
    case "files.export_xlsx":
    case "files.export_markdown":
    case "files.export_html":
      // Front 2 — a missão é dona do artefato: o export é persistido em
      // `artifacts` na mesma invocação (download/preview no Cockpit).
      return await runExportTool(name, input, opts.executionId, opts.userId, opts.missionId ?? undefined);
    default: {
      const _exhaustive: never = name;
      return {
        ok: false,
        tool: String(_exhaustive),
        input,
        error: "tool não implementada",
        durationMs: 0,
      };
    }
  }
}

type CheckpointShape = {
  step?: string;
  stepIndex?: number;
  taskId?: string | null;
  note?: string;
  evidenceId?: string;
  completedTaskIds?: string[];
  toolCalls?: string[];
  lastTool?: { name: string; hash: string; evidenceId: string };
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  /** G3: conversa que originou a missão — alimenta o Computador. */
  conversationId?: string | null;
  missionGraphRuntime?: { activeNodeId?: string | null; [key: string]: unknown };
};

function asCp(raw: unknown): CheckpointShape {
  if (raw && typeof raw === "object") return raw as CheckpointShape;
  return {};
}

/**
 * Tool Dispatcher: run one tool against a RUNNING execution,
 * persist evidence + checkpoint. Idempotent on (tool, input hash).
 */
export async function dispatchTool(opts: {
  executionId: string;
  userId: string;
  name: string;
  input: string;
  taskId?: string | null;
}) {
  if (!isToolName(opts.name)) {
    return {
      error: "UNKNOWN_TOOL" as const,
      known: KNOWN_TOOLS,
    };
  }

  const execution = await getOwnedExecution(opts.executionId, opts.userId);
  if (!execution) return { error: "NOT_FOUND" as const };

  const status = execution.status as ExecutionStatus;
  if (status === "PAUSED" || status === "INTERRUPTED") {
    return { error: "NOT_RUNNING" as const, hint: "resume before tool" };
  }
  if (!RECOVERABLE.has(status)) {
    return { error: "TERMINAL" as const };
  }

  const hash = inputHash(opts.name, String(opts.input ?? ""));
  const cp = asCp(execution.checkpoint);
  const activeNodeId = cp.missionGraphRuntime?.activeNodeId;
  const db = getDb();
  const graphMissionRows = await db
    .select({ missionGraph: missions.missionGraph })
    .from(missions)
    .where(and(eq(missions.id, execution.missionId), eq(missions.userId, opts.userId)))
    .limit(1);
  if (!graphMissionRows[0]) return { error: "NOT_FOUND" as const };
  const rawGraph = graphMissionRows[0]?.missionGraph;
  const hasPersistedGraph = rawGraph !== null && rawGraph !== undefined;
  if (typeof activeNodeId === "string" || hasPersistedGraph || activeNodeId != null) {
    if (typeof activeNodeId !== "string") {
      return { error: "MISSION_GRAPH_SPECIALIST_POLICY_INVALID" as const };
    }
    if (!rawGraph || typeof rawGraph !== "object" || Array.isArray(rawGraph)) {
      return { error: "MISSION_GRAPH_SPECIALIST_POLICY_INVALID" as const };
    }
    const graph = rawGraph as { version?: unknown; nodes?: unknown };
    if (graph.version !== 2 || !Array.isArray(graph.nodes)) {
      return { error: "MISSION_GRAPH_SPECIALIST_POLICY_INVALID" as const };
    }
    const node = graph.nodes.find(
      (candidate): candidate is Record<string, unknown> =>
        typeof candidate === "object" &&
        candidate !== null &&
        !Array.isArray(candidate) &&
        candidate.id === activeNodeId
    );
    if (!node || !Object.prototype.hasOwnProperty.call(node, "specialistProfileId")) {
      return { error: "MISSION_GRAPH_SPECIALIST_POLICY_INVALID" as const };
    }
    const profileId =
      node.specialistProfileId === null || typeof node.specialistProfileId === "string"
        ? node.specialistProfileId
        : "__invalid_profile__";
    if (
      !Array.isArray(node.requiredCapabilities) ||
      !node.requiredCapabilities.every((capability) => typeof capability === "string")
    ) {
      return { error: "MISSION_GRAPH_SPECIALIST_POLICY_INVALID" as const };
    }
    if (!isToolAllowedBySpecialist(profileId, node.requiredCapabilities as string[], opts.name)) {
      return {
        error: "SPECIALIST_TOOL_NOT_ALLOWED" as const,
        message: "A ferramenta solicitada está fora do perfil especialista deste nó.",
      };
    }
  }
  const calls = new Set(cp.toolCalls ?? []);
  const callKey = `${opts.name}:${hash}`;

  // H6 — a deduplicação cobre todo o histórico da execution. Exigir apenas
  // lastTool permitia A → B → A em uma retomada e reexecutava A.
  if (calls.has(callKey)) {
    return {
      applied: false as const,
      idempotent: true as const,
      execution,
      message: "tool call already recorded",
      evidenceId:
        cp.lastTool?.name === opts.name && cp.lastTool.hash === hash
          ? cp.lastTool.evidenceId
          : undefined,
    };
  }

  // H6 — claim atômico por compare-and-swap do checkpoint. Sem isso, duas
  // requests simultâneas podem ler o mesmo histórico vazio e executar a tool
  // duas vezes antes que qualquer uma grave o novo checkpoint.
  const claimedCheckpoint = {
    ...cp,
    toolCalls: [...calls, callKey],
  };
  const claimed = await db
    .update(executions)
    .set({ checkpoint: claimedCheckpoint, checkpointAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(executions.id, opts.executionId),
        eq(executions.userId, opts.userId),
        eq(executions.checkpoint, execution.checkpoint)
      )
    )
    .returning({ id: executions.id });
  if (!claimed[0]) {
    const current = await getOwnedExecution(opts.executionId, opts.userId);
    const currentCp = asCp(current?.checkpoint);
    if ((currentCp.toolCalls ?? []).includes(callKey)) {
      return {
        applied: false as const,
        idempotent: true as const,
        execution: current,
        message: "tool call claimed by another request",
      };
    }
    return { error: "CONCURRENT_TOOL_CLAIM" as const };
  }

  // H9 — registro de capacidades para tools INTERNAS (fail-closed).
  // Tools de conector validam a própria capability no executor/registry.
  if (isInternalTool(opts.name)) {
    const toolDecision = evaluateInternalTool(opts.name);
    if (!toolDecision.allowed) {
      return { error: "CAPABILITY_BLOCKED" as const, message: toolDecision.message };
    }
  }

  let result = await dispatchLocal(opts.name, String(opts.input ?? ""), {
    executionId: opts.executionId,
    userId: opts.userId,
    conversationId: cp.conversationId ?? null,
    missionId: execution.missionId,
  });


  let gateId: string | null = null;
  let idempotencyKey: string | null = null;
  try {
    const parsedInput = JSON.parse(String(opts.input ?? "")) as Record<string, unknown>;
    gateId = typeof parsedInput._gateId === "string" ? parsedInput._gateId : null;
    idempotencyKey = typeof parsedInput._idempotencyKey === "string" ? parsedInput._idempotencyKey : null;
  } catch {
    /* tool inputs are validated by their executor */
  }
  // Núcleo agêntico — recuperação transversal de obstáculos guiada por
  // experiências: em falha de tool, consulta experiências aplicáveis do
  // usuário, classifica o obstáculo, reordena alternativas AUTORIZADAS pela
  // experiência real e tenta UM retry automático apenas para obstáculos
  // transitórios (TIMEOUT/TRANSIENT). Registra a experiência (best-effort;
  // nunca bloqueia o dispatch). Aprendizado NÃO concede autorização: as
  // alternativas continuam vindo do registro de capacidades (fail-closed).
  let recovery: RecoveryPlan | null = null;
  let knownIssues: string[] = [];
  if (!result.ok) {
    try {
      const obstacle = classifyObstacle(result.error ?? "");
      const priorExperiences = await findApplicableExperiences(opts.userId, opts.name);
      recovery = planRecovery({
        goal: "concluir a etapa da missão com a tool " + opts.name,
        failedMethod: opts.name,
        obstacle,
        alternatives: rankForRecovery(
          alternativesForTool({
            tool: opts.name,
            error: result.error ?? "",
            goal: "concluir a etapa da missão",
            enabledCapabilityIds: getEnabledCapabilities().map((c) => c.id),
          }),
          priorExperiences
        ),
        policy: DEFAULT_RECOVERY_POLICY,
      });
      void recordExperience(opts.userId, {
        subject: opts.name,
        kind: "failed_method",
        method: "dispatchTool(" + opts.name + ")",
        cause: sanitizeText(result.error ?? "erro"),
        obstacleKind: obstacle.kind,
        usefulFor: ["recuperação de obstáculos em missões"],
      });
      const retryDecisionResult = retryDecision(obstacle, opts.name, {
        hasIdempotencyKey: idempotencyKey !== null,
      });
      if (retryDecisionResult.outcome === "safe_retry") {
        const retry = await dispatchLocal(opts.name, String(opts.input ?? ""), {
          executionId: opts.executionId,
          userId: opts.userId,
          conversationId: cp.conversationId ?? null,
          missionId: execution.missionId,
        });
        if (retry.ok) {
          result = retry;
          recovery = null;
          void recordExperience(
            opts.userId,
            successExperienceFor(opts.name, "retry automático resolveu obstáculo transitório")
          );
        } else {
          result = retry;
        }
      } else if (retryDecisionResult.outcome === "uncertain") {
        // Segurança de retry: TIMEOUT ou falha de conexão podem ocorrer DEPOIS
        // de a operação remota produzir efeito. Em tools mutáveis sem
        // idempotency key, NÃO repetir automaticamente; feedback explícito de
        // resultado incerto ao usuário (verificar antes de repetir).
        knownIssues = knownIssues.concat([retryDecisionResult.reason]);
      } else {
        knownIssues = knownIssues.concat([retryDecisionResult.reason]);
      }
      if (!result.ok) {
        knownIssues = summarizeKnownIssues(
          priorExperiences.concat([failedKnowledge(opts.name, result.error ?? "erro")])
        );
      }
    } catch (e) {
      console.error("[dispatchTool recovery]", e);
    }
  } else if (cp.before?.tool === opts.name && cp.after && cp.after.ok === false) {
    // Fecha o ciclo: a tool que falhou em chamada anterior agora teve sucesso.
    try {
      void recordExperience(
        opts.userId,
        successExperienceFor(opts.name, "sucesso após falha registrada anteriormente")
      );
    } catch (e) {
      console.error("[dispatchTool recovery]", e);
    }
  }

  const now = new Date();
  const evidenceId = randomUUID();
  const taskId = opts.taskId ?? execution.currentTaskId ?? null;
  const stepIndex = (cp.stepIndex ?? 0) + 1;

  const evidenceMetadata = cp.missionGraphRuntime?.activeNodeId || gateId
    ? {
        ...(cp.missionGraphRuntime?.activeNodeId
          ? { missionNodeId: cp.missionGraphRuntime.activeNodeId, graphVersion: 2 }
          : {}),
        ...(gateId ? { writeGateId: gateId } : {}),
      }
    : undefined;

  const evidenceItem: EvidenceItem = {
    id: evidenceId,
    type: classifyToolEvidence(result.ok, result.ok ? result.output : result.error),
    content: sanitizeText(
      result.ok
        ? `tool:${result.tool} → ${result.output}`
        : `tool:${result.tool} error: ${result.error}`
    ),
    source: "tool_dispatcher",
    producer: "runtime_executor",
    toolName: result.tool,
    taskId,
    missionId: execution.missionId,
    executionId: opts.executionId,
    ...(evidenceMetadata ? { metadata: evidenceMetadata } : {}),
    createdAt: now.toISOString(),
  };

  const missionRows = await db
    .select({ evidence: missions.evidence })
    .from(missions)
    .where(and(eq(missions.id, execution.missionId), eq(missions.userId, opts.userId)))
    .limit(1);
  if (!missionRows[0]) return { error: "NOT_FOUND" as const };

  const prevEv = parseEvidence(missionRows[0].evidence);
  const already = prevEv.some(
    (e) =>
      e.source === "tool_dispatcher" &&
      e.content.includes(`tool:${opts.name}`) &&
      (cp.toolCalls ?? []).includes(callKey)
  );
  if (already) {
    return {
      applied: false as const,
      idempotent: true as const,
      execution,
      message: "tool evidence already present",
    };
  }

  await db
    .update(missions)
    .set({ evidence: [...prevEv, evidenceItem], updatedAt: now })
    .where(and(eq(missions.id, execution.missionId), eq(missions.userId, opts.userId)));

  calls.add(callKey);
  const nextCp: CheckpointShape = {
    ...cp,
    step: `tool:${opts.name}`,
    stepIndex,
    taskId,
    note: result.ok ? `tool ${opts.name} ok` : `tool ${opts.name} failed`,
    evidenceId,
    toolCalls: [...calls],
    lastTool: { name: opts.name, hash, evidenceId },
    before: { tool: opts.name, inputHash: hash },
    after: result.ok
      ? { ok: true, outputLen: result.output.length }
      : { ok: false, error: result.error },
  };

  const updated = await db
    .update(executions)
    .set({
      checkpoint: nextCp,
      checkpointAt: now,
      updatedAt: now,
      currentTaskId: taskId,
      status: "RUNNING",
    })
    .where(eq(executions.id, opts.executionId))
    .returning();

  await recordToolOnMissionPlan({
    missionId: execution.missionId,
    userId: opts.userId,
    toolName: opts.name,
    ok: result.ok,
    outputOrError: sanitizeText(result.ok ? result.output : (result.error ?? "erro")),
    evidenceId,
  });

  const conversationId =
    (typeof cp.conversationId === "string" && cp.conversationId.trim()) ||
    (typeof nextCp.conversationId === "string" && nextCp.conversationId.trim()) ||
    null;
  if (conversationId) {
    const inputSummary = String(opts.input ?? "").slice(0, 240);
    try {
      await emitAction({
        conversationId,
        tool: opts.name,
        inputSummary: inputSummary || opts.name,
        source: "mission_runtime",
      });
      await emitObservation({
        conversationId,
        tool: opts.name,
        ok: result.ok,
        outputOrError: sanitizeText(result.ok ? result.output : (result.error ?? "erro")),
        source: "mission_runtime",
      });
    } catch (e) {
      console.error("[dispatchTool conversation events]", e);
    }
  }

  return {
    applied: true as const,
    idempotent: false as const,
    execution: updated[0],
    result,
    evidence: evidenceItem,
    message: result.ok ? "tool applied" : "tool failed (recorded)",
    ...(recovery ? { recovery, knownIssues } : {}),
  };
}
