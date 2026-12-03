/**
 * Relatório final operacional de missão de bot — garantido pelo WORKER, não
 * pelo modelo "seguir um prompt". Executado após a resolução do outcome da
 * missão (sucesso OU falha) no runtime worker, com base no ESTADO REAL
 * persistido (missions.evidence/errors/decisions, execution, workspace).
 *
 * - Persistido na rede interna como kind "report" (tabela bot_messages);
 * - Idempotente: uma missão gera no máximo um relatório;
 * - Destinatário resolvido da origem real: delegação de Nix/bot → remetente
 *   da delegação; mensagem de inbox → remetente da mensagem; fallback usuário;
 * - Falha ao persistir o relatório NUNCA derruba o worker (chamador envolve
 *   em try/catch) e nunca substitui o estado real — apenas o relata.
 */

import { and, desc, eq } from "drizzle-orm";
import { agents, botMessages, botWorkspaceFiles, executions, missions } from "@plutao/db";
import { getDb } from "@/lib/db";
import { isMissionStatus, TERMINAL_STATUSES } from "@/lib/missions/lifecycle";
import { NETWORK_LIMITS, sendNetworkMessage } from "./network";
import { settleInboxForMission } from "./network";

export type BotMissionReportOutcome =
  | { ok: true; messageId: string; skipped: false; recipientKind: string }
  | {
      ok: true;
      messageId: null;
      skipped: true;
      reason:
        | "MISSION_NOT_FOUND"
        | "NOT_A_BOT_MISSION"
        | "MISSION_NOT_TERMINAL"
        | "ALREADY_REPORTED";
    }
  | { ok: false; code: "PERSIST_FAILED" };

/**
 * Teto do corpo do relatório: nunca acima do limite de corpo aceito pela rede
 * (NETWORK_LIMITS.maxBody). O relatório é isento do LIMITE DE QUANTIDADE de
 * mensagens por missão (skipMissionLimit), mas o corpo continua uma mensagem
 * válida da rede — um relatório maior que maxBody seria recusado (INVALID_BODY)
 * e nunca persistiria.
 */
const MAX_REPORT_CHARS = Math.min(6000, NETWORK_LIMITS.maxBody);
const MAX_ARTIFACTS = 12;
const MAX_ACTIONS = 10;
const MAX_ERRORS = 6;

function jsonLines(value: unknown, max: number, formatter: (item: unknown) => string): string[] {
  if (!Array.isArray(value) || value.length === 0) return [];
  return value.slice(0, max).map((item) => formatter(item));
}

function summarizeEvidence(item: unknown): string {
  if (item && typeof item === "object") {
    const record = item as Record<string, unknown>;
    // Truncamento POR CAMPO: evidência gigante não pode consumir o orçamento
    // do corpo inteiro e engolir as seções seguintes (erros/próximo passo).
    const label = typeof record.label === "string" ? record.label.slice(0, 120) : typeof record.type === "string" ? String(record.type).slice(0, 120) : "";
    const detail = typeof record.detail === "string" ? record.detail.slice(0, 160) : typeof record.value === "string" ? String(record.value).slice(0, 160) : "";
    return [label, detail].filter(Boolean).join(": ").slice(0, 300) || JSON.stringify(record).slice(0, 160);
  }
  return String(item).slice(0, 160);
}

function summarizeError(item: unknown): string {
  if (item && typeof item === "object") {
    const record = item as Record<string, unknown>;
    // Passo truncado antes da mensagem: o erro real nunca é engolido por um
    // nome de passo gigante.
    const step = typeof record.step === "string" ? `${record.step.slice(0, 80)}: ` : "";
    const message = typeof record.error === "string" ? record.error : typeof record.message === "string" ? record.message : "";
    return `${step}${String(message).slice(0, 200 - step.length)}`.slice(0, 200) || JSON.stringify(record).slice(0, 200);
  }
  return String(item).slice(0, 200);
}

function summarizeDecision(item: unknown): string {
  if (item && typeof item === "object") {
    const record = item as Record<string, unknown>;
    const title = typeof record.title === "string" ? record.title.slice(0, 120) : typeof record.decision === "string" ? String(record.decision).slice(0, 120) : "";
    const rationale = typeof record.rationale === "string" ? ` — ${record.rationale.slice(0, 120)}` : "";
    return `${title}${rationale}`.slice(0, 200) || JSON.stringify(record).slice(0, 200);
  }
  return String(item).slice(0, 200);
}

/** Destinatário do relatório: origem real da missão (delegação/inbox/usuário). */
async function resolveReportRecipient(
  userId: string,
  missionId: string,
  botId: string
): Promise<{ kind: "nix" | "bot" | "user"; id?: string | null; label?: string | null }> {
  try {
    // 1) Delegação que originou esta missão (Nix → bot ou bot → bot).
    const delegationRows = await getDb()
      .select()
      .from(botMessages)
      .where(
        and(
          eq(botMessages.userId, userId),
          eq(botMessages.missionId, missionId),
          eq(botMessages.recipientId, botId),
          eq(botMessages.kind, "delegation")
        )
      )
      .orderBy(desc(botMessages.createdAt))
      .limit(1);
    const delegation = delegationRows[0];
    if (delegation) {
      if (delegation.senderKind === "bot" && delegation.senderId) {
        return { kind: "bot", id: delegation.senderId, label: delegation.senderLabel };
      }
      if (delegation.senderKind === "nix") return { kind: "nix", label: delegation.senderLabel ?? "Nix" };
    }
    // 2) Mensagem de inbox que originou esta missão (usuário/bot → bot).
    const inboxRows = await getDb()
      .select()
      .from(botMessages)
      .where(and(eq(botMessages.userId, userId), eq(botMessages.processingMissionId, missionId)))
      .orderBy(desc(botMessages.createdAt))
      .limit(1);
    const inbox = inboxRows[0];
    if (inbox) {
      if (inbox.senderKind === "bot" && inbox.senderId) {
        return { kind: "bot", id: inbox.senderId, label: inbox.senderLabel };
      }
      if (inbox.senderKind === "nix") return { kind: "nix", label: inbox.senderLabel ?? "Nix" };
      if (inbox.senderKind === "user") return { kind: "user", label: inbox.senderLabel ?? "Você" };
    }
  } catch (err) {
    console.error("[bots/report] resolve recipient falhou", err);
  }
  return { kind: "user", label: "Você" };
}

/**
 * Persiste o relatório final da missão de bot (worker-side, idempotente).
 * `missionOk` define o fechamento do ciclo do inbox (processed/failed).
 */
export async function persistBotMissionReport(input: {
  userId: string;
  missionId: string;
  executionId?: string | null;
  note?: string | null;
}): Promise<BotMissionReportOutcome> {
  try {
    const missionRows = await getDb()
      .select()
      .from(missions)
      .where(and(eq(missions.id, input.missionId), eq(missions.userId, input.userId)))
      .limit(1);
    const mission = missionRows[0] as Record<string, unknown> | undefined;
    if (!mission) {
      return { ok: true, messageId: null, skipped: true, reason: "MISSION_NOT_FOUND" };
    }
    const botId = typeof mission.botId === "string" ? mission.botId : null;
    if (!botId) {
      // Missões do Nix não emitem relatório de bot (ciclo já coberto pela UI).
      return { ok: true, messageId: null, skipped: true, reason: "NOT_A_BOT_MISSION" };
    }
    const missionStatus = String(mission.status ?? "CREATED");
    if (!isMissionStatus(missionStatus) || !TERMINAL_STATUSES.has(missionStatus)) {
      return { ok: true, messageId: null, skipped: true, reason: "MISSION_NOT_TERMINAL" };
    }

    // Idempotência: um relatório por missão.
    const existing = await getDb()
      .select({ id: botMessages.id })
      .from(botMessages)
      .where(
        and(
          eq(botMessages.userId, input.userId),
          eq(botMessages.missionId, input.missionId),
          eq(botMessages.kind, "report")
        )
      )
      .limit(1);
    if (existing.length > 0) {
      return { ok: true, messageId: null, skipped: true, reason: "ALREADY_REPORTED" };
    }

    const botRows = await getDb()
      .select({ id: agents.id, name: agents.name })
      .from(agents)
      .where(and(eq(agents.id, botId), eq(agents.userId, input.userId)))
      .limit(1);
    const bot = botRows[0];
    if (!bot) {
      return { ok: true, messageId: null, skipped: true, reason: "NOT_A_BOT_MISSION" };
    }

    // Estado real da execução (quando conhecida).
    let executionStatus: string | null = null;
    if (input.executionId) {
      try {
        const execRows = await getDb()
          .select({ status: executions.status })
          .from(executions)
          .where(and(eq(executions.id, input.executionId), eq(executions.userId, input.userId)))
          .limit(1);
        executionStatus = execRows[0]?.status ?? null;
      } catch {
        executionStatus = null;
      }
    }

    // Artefatos reais produzidos nesta missão (workspace do bot).
    const artifactRows = await getDb()
      .select({ path: botWorkspaceFiles.path, size: botWorkspaceFiles.size, source: botWorkspaceFiles.source })
      .from(botWorkspaceFiles)
      .where(
        and(
          eq(botWorkspaceFiles.botId, botId),
          eq(botWorkspaceFiles.userId, input.userId),
          eq(botWorkspaceFiles.missionId, input.missionId)
        )
      )
      .limit(MAX_ARTIFACTS);

    const missionOk = missionStatus === "COMPLETED";
    const evidenceLines = jsonLines(mission.evidence, MAX_ACTIONS, summarizeEvidence);
    const errorLines = jsonLines(mission.errors, MAX_ERRORS, summarizeError);
    const decisionLines = jsonLines(mission.decisions, MAX_ACTIONS, summarizeDecision);
    const completedSteps = Array.isArray(mission.completedSteps) ? (mission.completedSteps as unknown[]) : [];
    const pendingSteps = Array.isArray(mission.pendingSteps) ? (mission.pendingSteps as unknown[]) : [];

    const parentMissionId =
      typeof mission.parentMissionId === "string" && mission.parentMissionId
        ? mission.parentMissionId
        : null;
    const sections: string[] = [
      "[RELATÓRIO FINAL DA MISSÃO]",
      `Missão: ${String(mission.objective ?? "").slice(0, 200)}`,
      `Estado final: ${missionStatus}${executionStatus ? ` (execução: ${executionStatus})` : ""}`,
      // 0040 — rastreabilidade da árvore de delegação: o coordenador recebe o
      // relatório sabendo a qual missão principal esta filha pertencia.
      ...(parentMissionId
        ? [
            `Missão-filha de: ${parentMissionId}${
              typeof mission.delegationRole === "string" && mission.delegationRole
                ? ` (papel: ${mission.delegationRole.slice(0, 120)})`
                : ""
            }`,
          ]
        : []),
      "",
      "RESULTADO:",
      missionOk
        ? "Missão concluída com estado persistido."
        : "Missão encerrada sem sucesso; ver erros/bloqueios abaixo.",
      "",
    ];
    if (evidenceLines.length) {
      sections.push("EVIDÊNCIAS:", ...evidenceLines.map((line) => `- ${line}`), "");
    }
    if (artifactRows.length) {
      sections.push(
        "ARTEFATOS (workspace):",
        ...artifactRows.map((file) => `- ${file.path} (${file.size}B, origem ${file.source})`),
        ""
      );
    }
    if (decisionLines.length || completedSteps.length) {
      sections.push("AÇÕES REALIZADAS:");
      for (const line of decisionLines) sections.push(`- ${line}`);
      for (const step of completedSteps.slice(0, MAX_ACTIONS)) {
        sections.push(`- passo concluído: ${String(step).slice(0, 160)}`);
      }
      sections.push("");
    }
    if (errorLines.length) {
      sections.push("ERROS/BLOQUEIOS:", ...errorLines.map((line) => `- ${line}`), "");
    }
    if (pendingSteps.length) {
      sections.push(
        "PRÓXIMO PASSO SEGURO:",
        `Passos pendentes registrados no estado da missão: ${pendingSteps
          .slice(0, 3)
          .map((step) => String(step).slice(0, 120))
          .join("; ")}.`,
        ""
      );
    }
    if (input.note) {
      sections.push(`NOTA DO WORKER: ${input.note.slice(0, 300)}`, "");
    }

    const body = sections.join("\n").slice(0, MAX_REPORT_CHARS);

    const recipient = await resolveReportRecipient(input.userId, input.missionId, botId);
    // O relatório é política própria do worker: isento do limite de
    // mensagens de comunicação por missão (skipMissionLimit).
    const result = await sendNetworkMessage({
      userId: input.userId,
      sender: { kind: "bot", id: botId, label: bot.name },
      recipient,
      kind: "report",
      subject: `Relatório — ${missionStatus}`,
      body,
      missionId: input.missionId,
      skipMissionLimit: true,
    });
    if (!result.ok) {
      // Deduplicação forte: sob concorrência, o índice único parcial
      // (0039) rejeita o segundo insert. Reconsultar: se o relatório
      // vencedor já existe, é um sucesso idempotente (ALREADY_REPORTED).
      try {
        const winner = await getDb()
          .select({ id: botMessages.id })
          .from(botMessages)
          .where(
            and(
              eq(botMessages.userId, input.userId),
              eq(botMessages.missionId, input.missionId),
              eq(botMessages.kind, "report")
            )
          )
          .limit(1);
        if (winner.length > 0) {
          await settleInboxForMission(input.userId, input.missionId, missionOk);
          return { ok: true, messageId: null, skipped: true, reason: "ALREADY_REPORTED" };
        }
      } catch (recheckErr) {
        console.error("[bots/report] re-checagem pós-conflito falhou", recheckErr);
      }
      console.error("[bots/report] persist falhou", result.code);
      return { ok: false, code: "PERSIST_FAILED" };
    }

    // Fecha o ciclo do inbox da mensagem que originou a missão, se houver.
    await settleInboxForMission(input.userId, input.missionId, missionOk);

    return { ok: true, messageId: result.message.id, skipped: false, recipientKind: recipient.kind };
  } catch (err) {
    console.error("[bots/report] falhou", err);
    return { ok: false, code: "PERSIST_FAILED" };
  }
}
