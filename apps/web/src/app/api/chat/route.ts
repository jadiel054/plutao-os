import { NextRequest, NextResponse } from "next/server";
import { eq, inArray, and, isNull } from "drizzle-orm";
import { artifacts as artifactsTable, users, usageCounters, conversations, projects } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getPlanDefinition, PRESET_MODELS } from "@plutao/domain";
import { formatFileSize } from "@/lib/artifacts";
import { getAuthOrGuestUser } from "@/lib/auth/session";
import { incrementGuestMessageCount, GuestRateLimitError } from "@/lib/auth/guest";
import { loadConnectorRuntime, runConnectedConnectorTools, type ConnectorRuntimeSnapshot } from "@/lib/chat/connectorRuntime";
import { buildConnectedConnectorSummary } from "@/lib/chat/connectorSummary";
import { detectSuggestedConnectors } from "@/lib/chat/suggestConnectors";
import { buildFollowUps } from "@/lib/chat/buildFollowUps";
import {
  pickFallbackConfigs,
  shouldAttemptModelFallback,
} from "@/lib/runtime/model/resolveConfig";
import { chatCompletion, streamChatCompletion } from "@/lib/runtime/model/client";
import {
  callModelWithContingency,
  resolvePrimaryModelConfig,
} from "@/lib/runtime/model/path";
import {
  buildDailyLimitNotice,
  buildPremiumLimitNotice,
  isModelLimitError,
  providerLimitChatMessage,
} from "@/lib/chat/modelLimitMessage";
import type { ModelConfig, ModelMessage, MultimodalContentPart } from "@/lib/runtime/model/types";
import { VISION_CAPABLE_PROVIDERS, buildImageParts } from "@/lib/runtime/model/imageParts";
import { extractSuggestedPlan } from "@/lib/missions/extractPlan";
import { maybeCreateAutoMission } from "@/lib/missions/autoMissionFromChat";
import {
  detectAffirmativeConfirmation,
  hasNumberedPlan,
} from "@/lib/missions/autoMissionRules";
import { classifyChatIntent } from "@/lib/chat/intent";
import { runChatBuildFlow, type ChatBuildResult } from "@/lib/chat/buildRunner";
import {
  detectChatBrowserRequest,
  detectContinueRequest,
  detectCurrentPageRequest,
} from "@/lib/chat/browserRequest";
import { getLatestCheckpoint } from "@/lib/chat/computerFlow";
import { resumeAfterHumanReturn } from "@/lib/chat/computerResume";
import { computerSessions } from "@/lib/computer/sessionManager";
import { buildLiveStateBlock } from "@/lib/agente/nixPrompt";
import { handleChatBuildRequest } from "@/lib/chat/buildJobs";
import { emitObservation } from "@/lib/events/appendConversationEvent";
import { recordModelError } from "@/lib/missions/recordModelError";
import { buildReasoningSteps } from "@/lib/chat/buildReasoningSteps";
import {
  buildEffortSystemBlock,
  buildPreAnalysisPrompt,
  effortActivityStep,
  resolveEffort,
} from "@/lib/chat/effort";
import { findChatCloudModel } from "@/lib/chat/modelOptions";
import { redactSecrets, secretExposureNotice } from "@/lib/security/credentials";
import { persistMessagePair as persistMessagePairLib } from "@/lib/chat/persistChatMessages";
import { claimChatTurn, finishChatTurn, parseTurnClientId } from "@/lib/chat/turnClaim";
import { isRunStale, reapStaleRun } from "@/lib/runs/runOwner";
import { resolvePendingGate } from "@/lib/runs/gateView";
import { emitConnectorToolEvents } from "./emitConnectorToolEvents";
import {
  buildEvidenceSystemBlock,
  decideEvidence,
  inventoryActivityStep,
  type ExecutedTool,
} from "@/lib/chat/evidenceGuard";
import {
  buildCapabilitiesReply,
  buildManifestSystemBlock,
  diffManifest,
  getCapabilityManifest,
  manifestSeenRecord,
  readManifestSeen,
} from "@/lib/capabilities/manifest";
import { readAgentMemory, runInternalToolTurn } from "@/lib/agent/tools/internalTools";
import { mergePreferencePatch } from "@/lib/preferences/personalization";
import {
  buildAvatarOptionsReply,
  detectAvatarRequestWithoutChoice,
} from "@/lib/chat/avatarCommand";
import {
  attemptWithModelFallback,
  EMPTY_ANSWER_NAMED_FAILURE,
  EMPTY_ANSWER_RETRY_INSTRUCTION,
  MODEL_FAILURE_NAMED_MESSAGE,
  resolveEmptyAnswer,
  stripReasoningTags,
} from "@/lib/chat/emptyAnswer";
import {
  applyStoppedRunContextCut,
  STOPPED_RUN_BOUNDARY_NOTE,
} from "@/lib/chat/turnContext";
import { getRunStore } from "@/lib/runs/runStore";
import {
  botCreateDuplicateReply,
  botCreateMissingNameReply,
  botCreatePendingReply,
  parseBotCreateRequest,
} from "@/lib/chat/botCreateRequest";
import { requestBotCreationGate } from "@/lib/chat/botCreateGate";
import { describeWriteGate } from "@/lib/connectors/gateDetailView";
import {
  buildTurnTrace,
  decideSimulation,
  simulationBlockedStep,
} from "@/lib/chat/simulationGuard";
import {
  buildIdentityBlock,
  loadEffectiveAgentIdentity,
} from "@/lib/agente/identity";
import { buildNixCorePrompt, buildNixTimeContext } from "@/lib/agente/nixPrompt";
import {
  botAllowsBuildFlow,
  buildBotConnectorBlock,
  buildBotContextBlock,
  loadOwnedBot,
  parseBotTools,
  resolveConversationBot,
  toBotSummary,
  type BotRecord,
} from "@/lib/bots/context";
import { loadBotPromptExtras } from "@/lib/bots/botExtrasStore";
import {
  sanitizeTitle,
  sanitizeText,
  sanitizeValue,
  sanitizeError,
  sanitizeErrorForClient,
  stripInventedToolCalls,
} from "@/lib/security/sanitize";

export const runtime = "nodejs";
/**
 * O fluxo de criação no Chat (buildRunner) roda dentro deste request ANTES do
 * stream — o limite aqui precisa cobrir CHAT_BUILD_MAX_DURATION_MS + streaming.
 * Em planos Vercel com teto menor, o runtime clampa e os limites do build
 * (env CHAT_BUILD_MAX_*) devem ser reduzidos em conformidade.
 */
export const maxDuration = 300;

type ChatInputMessage = {
  role: "user" | "assistant";
  content: string;
};

type AttachedArtifactMeta = {
  id: string;
  name: string;
  type: string;
  size: number;
  content: string;
  metadata: Record<string, unknown>;
};

const MAX_MESSAGE_LENGTH = 4000;
// O cliente manda o histórico recente; o teto real enviado ao modelo é
// o recorte por esforço (historyMessages, máx. 32). 48k só barra abuso
// de payload — sem isso, conversa longa quebrava antes do recorte.
const MAX_TOTAL_HISTORY_LENGTH = 48000;
const TRACE_EXTRA_SENSITIVE_KEYS = ["value", "fullInput", "fullOutput"] as const;

function safeTraceInput(input: unknown): unknown {
  return sanitizeValue(input, { extraSensitiveKeys: TRACE_EXTRA_SENSITIVE_KEYS });
}

function safeTraceOutput(output: string): string {
  return sanitizeText(output);
}

/** Rótulos do que realmente executou no turno (evidência p/ anti-simulação). */
function executedEvidenceLabels(opts: {
  github: { executed: boolean; capability?: string };
  vercel: { executed: boolean; capability?: string };
  generic?: { executed: boolean; provider?: string; capability?: string } | null;
  buildExecuted?: boolean;
  autoMission?: boolean;
}): string[] {
  const labels: string[] = [];
  if (opts.github.executed) labels.push(`github:${opts.github.capability ?? "tool"}`);
  if (opts.vercel.executed) labels.push(`vercel:${opts.vercel.capability ?? "tool"}`);
  if (opts.generic?.executed) {
    labels.push(`${opts.generic.provider ?? "conector"}:${opts.generic.capability ?? "tool"}`);
  }
  if (opts.buildExecuted) labels.push("chat_build");
  if (opts.autoMission) labels.push("missao_criada_runtime");
  return labels;
}

/**
 * Resolve (ou cria) a conversa ativa e devolve o bot persistido nela.
 * `botId` só é gravado na CRIAÇÃO; conversas existentes mantêm o bot que
 * já conduz o histórico (a conversa é a fonte de verdade do bot).
 */
export async function getOrCreateConversation(
  db: ReturnType<typeof getDb>,
  userId: string,
  providedConversationId?: string | null,
  initialText?: string,
  botId?: string | null
): Promise<{ id: string; botId: string | null } | null> {
  try {
    if (providedConversationId) {
      const existing = await db
        .select({
          id: conversations.id,
          userId: conversations.userId,
          botId: conversations.botId,
        })
        .from(conversations)
        .where(eq(conversations.id, providedConversationId))
        .limit(1);

      if (existing[0] && existing[0].userId === userId) {
        return { id: existing[0].id, botId: existing[0].botId ?? null };
      }
    }

    // H3 — título é exposto via MCP (plutao_list_conversations): sanitizado.
    const title =
      initialText && initialText.trim()
        ? sanitizeTitle(initialText.trim().slice(0, 40)) || "Nova conversa"
        : "Nova conversa";
    const now = new Date();
    const created = await db
      .insert(conversations)
      .values({
        userId,
        title,
        botId: botId ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: conversations.id, botId: conversations.botId });

    const row = created[0];
    return row ? { id: row.id, botId: row.botId ?? botId ?? null } : null;
  } catch (err) {
    console.error("[getOrCreateConversation error]", err);
    return null;
  }
}

export function isExplicitMissionRequest(userText: string): boolean {
  if (!userText) return false;
  const t = userText.toLowerCase();
  return /\b(miss[aã]o|execut[aa]|implement[aa]|cockpit)\b/i.test(t);
}

async function persistMessagePair(
  db: ReturnType<typeof getDb>,
  conversationId: string | null,
  userText: string,
  assistantText: string,
  metadata?: Record<string, unknown>,
  clientId?: string | null
) {
  return persistMessagePairLib(db, conversationId, userText, assistantText, metadata, {
    clientId,
  });
}

async function incrementUsageCounter(db: ReturnType<typeof getDb>, userId: string, isPremium: boolean) {
  const todayStr = new Date().toISOString().split("T")[0];
  try {
    const existing = await db
      .select()
      .from(usageCounters)
      .where(and(eq(usageCounters.userId, userId), eq(usageCounters.day, todayStr)))
      .limit(1);

    if (existing.length > 0) {
      await db
        .update(usageCounters)
        .set({
          messages: existing[0].messages + 1,
          premiumMessages: isPremium ? existing[0].premiumMessages + 1 : existing[0].premiumMessages,
        })
        .where(and(eq(usageCounters.userId, userId), eq(usageCounters.day, todayStr)));
    } else {
      await db.insert(usageCounters).values({
        userId,
        day: todayStr,
        messages: 1,
        premiumMessages: isPremium ? 1 : 0,
      });
    }
  } catch (err) {
    console.error("[incrementUsageCounter error]", err);
  }
}

export async function POST(req: NextRequest) {
  let user;
  try {
    user = await getAuthOrGuestUser();
  } catch (err) {
    if (err instanceof GuestRateLimitError) {
      return NextResponse.json(
        { error: sanitizeErrorForClient(err, { fallback: "Limite de uso atingido." }).error },
        { status: 429 }
      );
    }
    console.error("[POST /api/chat auth error]", err);
    return NextResponse.json({ error: "Erro de autenticação no servidor" }, { status: 500 });
  }

  if (!user) {
    return NextResponse.json(
      { error: "Sessão não encontrada ou expirada. Recarregue a página." },
      { status: 401 }
    );
  }

  // Se for convidado e tiver atingido o limite (10 msgs ou 15 min), bloqueia o chat
  if (user.isGuest && user.guestSession) {
    if (user.guestSession.isLimitReached) {
      return NextResponse.json(
        {
          guestLimitReached: true,
          limitReason: user.guestSession.limitReason,
          messageCount: user.guestSession.messageCount,
          secondsRemaining: user.guestSession.secondsRemaining,
          error: "Você atingiu o limite de uso como Convidado (10 mensagens ou 15 minutos). Faça login para continuar.",
        },
        { status: 403 }
      );
    }
  }

  try {
    // Convidados não possuem conectores ativos (modo leitura/básico apenas)
    const connectorSnap: ConnectorRuntimeSnapshot = user.isGuest
      ? {
          connectors: [],
          systemBlock: "\nCONECTORES ATIVOS:\nNenhum conector ativo (modo Convidado).",
          githubConnected: false,
          githubLogin: null,
          vercelConnected: false,
          vercelLogin: null,
          vercelToken: null,
          supabaseConnected: false,
          telegramConnected: false,
          cloudflareConnected: false,
          renderConnected: false,
        }
      : await loadConnectorRuntime(user.id);

    const body = await req.json().catch(() => ({}));
    let history: ChatInputMessage[] = [];

    if (Array.isArray(body.messages)) {
      const rawList = body.messages.filter(
        (m: unknown): m is Record<string, unknown> => typeof m === "object" && m !== null
      );
      history = rawList
        .map((m: Record<string, unknown>): ChatInputMessage | null => {
          if (m.role !== "user" && m.role !== "assistant") return null;
          const content = String(m.content ?? "").trim();
          if (!content) return null;
          return { role: m.role, content };
        })
        .filter((m: ChatInputMessage | null): m is ChatInputMessage => m !== null);
    } else if (typeof body.message === "string" && body.message.trim().length > 0) {
      history = [{ role: "user", content: body.message.trim() }];
    }

    if (history.length === 0) {
      return NextResponse.json({ error: "Mensagem inválida ou vazia" }, { status: 400 });
    }

    let secretsExposed = false;
    history = history.map((msg) => {
      const r = redactSecrets(msg.content);
      if (r.hadSecrets) secretsExposed = true;
      return { ...msg, content: r.text };
    });

    // Texto grande vira anexo (método do Jadiel): o teto de 4000 vale
    // só para a ÚLTIMA mensagem do usuário. Histórico antigo longo
    // (resposta do assistente, turno anterior) é truncado com marcador
    // — antes ele envenenava todo envio seguinte com o mesmo 400.
    const lastUserIndex = history.map((m) => m.role).lastIndexOf("user");
    if (
      lastUserIndex >= 0 &&
      history[lastUserIndex].content.length > MAX_MESSAGE_LENGTH &&
      !(Array.isArray(body.artifactIds) && body.artifactIds.length > 0)
    ) {
      return NextResponse.json(
        {
          error:
            "Texto grande vira anexo: transforme em arquivo pelo botão de texto longo e envie com uma instrução curta.",
        },
        { status: 400 }
      );
    }
    history = history.map((msg, i) =>
      i !== lastUserIndex && msg.content.length > MAX_MESSAGE_LENGTH
        ? {
            ...msg,
            content:
              msg.content.slice(0, MAX_MESSAGE_LENGTH) +
              "\n[...trecho longo cortado do histórico; o texto completo ficou na conversa...]",
          }
        : msg
    );

    const totalHistoryLength = history.reduce((sum, m) => sum + m.content.length, 0);
    if (totalHistoryLength > MAX_TOTAL_HISTORY_LENGTH) {
      return NextResponse.json(
        { error: "Histórico excede o limite total permitido" },
        { status: 400 }
      );
    }

    const missionId =
      typeof body.missionId === "string" && body.missionId.trim()
        ? body.missionId.trim()
        : null;

    const providedConversationId =
      typeof body.conversationId === "string" && body.conversationId.trim()
        ? body.conversationId.trim()
        : null;

    const lastUserMsg = [...history].reverse().find((m) => m.role === "user");
    const lastUserText = lastUserMsg?.content || "";
    const lastAssistantMsg = [...history].reverse().find((m) => m.role === "assistant");

    // Bot personalizado: valida a propriedade ANTES de qualquer trabalho.
    // Um botId de outro usuário responde 404 — nunca cai no bot alheio.
    const requestedBotId =
      typeof body.botId === "string" && body.botId.trim() ? body.botId.trim() : null;
    let requestedBot: BotRecord | null = null;
    if (requestedBotId) {
      requestedBot = await loadOwnedBot(requestedBotId, user.id);
      if (!requestedBot) {
        return NextResponse.json({ error: "Bot não encontrado." }, { status: 404 });
      }
    }

    const db = getDb();
    const conversationRef = await getOrCreateConversation(
      db,
      user.id,
      providedConversationId,
      lastUserText,
      requestedBot?.id ?? null
    );
    const activeConversationId = conversationRef?.id ?? null;

    // A conversa é a fonte de verdade do bot: se ela já tem botId, ele conduz.
    const botResolution = await resolveConversationBot({
      requestedBotId: requestedBot?.id ?? null,
      conversationBotId: conversationRef?.botId ?? null,
      userId: user.id,
      loadBot: async (botId, userId) =>
        requestedBot && requestedBot.id === botId ? requestedBot : loadOwnedBot(botId, userId),
    });
    if (botResolution.status === "not_found") {
      return NextResponse.json({ error: "Bot não encontrado." }, { status: 404 });
    }
    const activeBot = botResolution.bot;

    // TURNO IDEMPOTENTE (PR-2): clientId é o mesmo da pré-gravação.
    // Claim atômico na linha pré-persistida ANTES de executar qualquer
    // coisa: duplicado concorrente = 409 nomeado; já pareado = 200
    // duplicate sem reexecutar. Sem clientId/convidado/sem linha,
    // compatível com o fluxo anterior. paired/executing já no início
    // também impede turno longo de voltar para a fila e redrenar.
    const turnClientId = parseTurnClientId(body.clientId);
    if (turnClientId && activeConversationId && !user.isGuest) {
      let turnClaim: Awaited<ReturnType<typeof claimChatTurn>>;
      try {
        turnClaim = await claimChatTurn({
          conversationId: activeConversationId,
          clientId: turnClientId,
        });
      } catch (err) {
        console.error("[chat turn claim]", err);
        return NextResponse.json(
          {
            error:
              "Não consegui confirmar se esta mensagem já está em execução — nada foi executado de novo; tente de novo em instantes.",
            code: "turno_estado_indisponivel",
          },
          { status: 503 }
        );
      }
      if (turnClaim.kind === "executing") {
        return NextResponse.json(
          {
            error:
              "Esta mensagem já está em execução em outra aba ou aparelho — não vou executar duplicada. Aguarde a resposta dela na conversa.",
            code: "turno_ja_em_execucao",
            duplicate: true,
            conversationId: activeConversationId,
          },
          { status: 409 }
        );
      }
      if (turnClaim.kind === "paired") {
        return NextResponse.json({
          duplicate: true,
          code: "turno_ja_concluido",
          message: {
            role: "assistant",
            content:
              "Esta mensagem já foi respondida — não executei de novo. A resposta dela está na conversa.",
          },
          conversationId: activeConversationId,
          missionId,
          bot: activeBot ? { id: activeBot.id, name: activeBot.name } : null,
        });
      }
    }
    // Fecha o claim em retorno que não passa pelo par: released =
    // falhou antes de executar (retry do mesmo clientId pode tentar),
    // paired = concluiu fora do par (retomada). Best-effort: executing
    // velho é reivindicável depois do teto, nunca trava para sempre.
    const finishTurnClaim = async (outcome: "paired" | "released") => {
      if (!turnClientId || !activeConversationId || user.isGuest) return;
      await finishChatTurn({
        conversationId: activeConversationId,
        clientId: turnClientId,
        outcome,
      }).catch(() => undefined);
    };
    if (activeBot && botResolution.persist && activeConversationId) {
      // Primeira mensagem de uma conversa antiga sem bot: persiste o vínculo.
      try {
        await db
          .update(conversations)
          .set({ botId: activeBot.id, updatedAt: new Date() })
          .where(and(eq(conversations.id, activeConversationId), isNull(conversations.botId)));
      } catch (err) {
        console.error("[chat bot persist]", err);
      }
    }
    const activeBotTools = activeBot ? parseBotTools(activeBot.tools) : null;

    // Fronteira de turno (restos pós-Fatia E): run parado/substituído
    // não contamina o pedido novo — o turno do objetivo dele sai do
    // contexto do modelo e a página viva dele não entra no prompt.
    // Retomada explícita (continue/página atual) preserva tudo.
    const explicitResume =
      detectContinueRequest(lastUserText) || detectCurrentPageRequest(lastUserText);
    let latestRun =
      activeConversationId && !user.isGuest
        ? await getRunStore()
            .findLatestRunForConversation(activeConversationId)
            .catch(() => null)
        : null;
    // Reaper na leitura do turno (PR-2): run `running` órfão fecha
    // como worker_lost antes de dirigir contexto/execução, em vez de
    // bloquear o pedido novo. Waiting/takeover nunca são stale; gate
    // pendente protege a espera vigente.
    if (latestRun && isRunStale(latestRun, new Date())) {
      const store = getRunStore();
      const pendingGate = await store.getPendingGate(latestRun.id).catch(() => null);
      if (!pendingGate) {
        const reaped = await reapStaleRun(store, latestRun, new Date()).catch(
          () => null
        );
        if (reaped?.run) latestRun = reaped.run;
      }
    }
    const turnCut = applyStoppedRunContextCut(history, latestRun, {
      explicitResume,
      currentText: lastUserText,
    });
    const modelContextHistory = turnCut.history;

    // Ação rápida de projeto: valida a propriedade do projeto e executa a
    // interação DENTRO desse contexto (não é apenas menção ao nome no prompt):
    // vincula a conversa ao projeto (sem sobrescrever vínculo existente) e
    // injeta um bloco de contexto explícito no system prompt.
    let activeProject: { id: string; name: string } | null = null;
    const providedProjectId =
      typeof body.projectId === "string" && body.projectId.trim()
        ? body.projectId.trim()
        : null;
    if (providedProjectId) {
      try {
        const projectRows = await db
          .select({ id: projects.id, name: projects.name })
          .from(projects)
          .where(and(eq(projects.id, providedProjectId), eq(projects.userId, user.id)))
          .limit(1);
        if (projectRows[0]) {
          activeProject = projectRows[0];
          if (activeConversationId) {
            await db
              .update(conversations)
              .set({ projectId: activeProject.id, updatedAt: new Date() })
              .where(and(eq(conversations.id, activeConversationId), isNull(conversations.projectId)));
          }
        } else {
          console.warn("[chat] projectId ignorado: inexistente ou de outro usuário");
        }
      } catch (err) {
        console.error("[chat project context]", err);
      }
    }
    const projectNotice = activeProject
      ? "\n\nCONTEXTO DE PROJETO ATIVO: a mensagem foi enviada dentro do projeto \"" +
        activeProject.name +
        "\" (id " +
        activeProject.id +
        "). Trate a solicitação nesse contexto e considere os dados, artefatos e o histórico do projeto quando forem relevantes para a resposta."
      : "";

    // 1. Fetch user record for plan & preferred_model
    const userRows = await db
      .select({
        id: users.id,
        plan: users.plan,
        preferredModel: users.preferredModel,
        preferences: users.preferences,
      })
      .from(users)
      .where(eq(users.id, user.id))
      .limit(1);

    const userRecord = userRows[0];
    const planDef = getPlanDefinition(userRecord?.plan);
    // Preferência do usuário: fallback automático de modelo (default ON).
    const autoFallbackEnabled =
      (userRecord?.preferences as { model?: { autoFallback?: boolean } } | null)?.model?.autoFallback !== false;

    // PR-3 um caminho de modelo: a primária resolve UMA vez aqui —
    // seletor > bot > preferência > global — e vale igual para texto,
    // navegador e criação. Antes o navegador ignorava seletor/bot e
    // usava só a config global (auditoria B, divergência comprovada).
    const primaryCandidates = (() => {
      const requested = findChatCloudModel(
        typeof body.modelId === "string" ? body.modelId : null
      );
      const botModel = activeBot?.model
        ? PRESET_MODELS.find((m) => m.id === activeBot.model)
        : undefined;
      const preferred = userRecord?.preferredModel
        ? findChatCloudModel(userRecord.preferredModel)
        : null;
      const allowed = (tier: string | undefined) =>
        planDef.models.includes(tier === "premium" ? "premium" : "economy");
      return [
        { modelId: requested?.id ?? null, source: "selector" as const, allowed: allowed(requested?.tier), tier: requested?.tier },
        { modelId: botModel?.id ?? null, source: "bot" as const, allowed: allowed(botModel?.tier), tier: botModel?.tier },
        { modelId: preferred?.id ?? null, source: "preference" as const, allowed: allowed(preferred?.tier), tier: preferred?.tier },
      ];
    })();
    const primaryResolution = resolvePrimaryModelConfig({
      candidates: primaryCandidates,
    });
    for (const warning of primaryResolution.warnings) {
      console.warn("[chat] primária de modelo:", warning);
    }
    const primaryModelConfig = primaryResolution.config;
    const isTargetModelPremium =
      primaryCandidates.find((c) => c.source === primaryResolution.source)?.tier ===
      "premium";

    // Manifesto de capacidades gerado do código (Fatia 1): a cada conversa,
    // compara com a última versão que o agente viu para este usuário;
    // mudou, sincroniza a memória na hora (sem agendamento) e injeta as
    // novidades no contexto desta resposta.
    const storedPrefs = (userRecord?.preferences ?? {}) as Record<string, unknown>;
    // Esforço de raciocínio: corpo da requisição > preferência salva > médio.
    const effortConfig = resolveEffort(body.effort, storedPrefs.effort);
    const capabilityManifest = getCapabilityManifest();
    const manifestDiff = diffManifest(
      capabilityManifest,
      readManifestSeen(storedPrefs.capabilityManifestSeen)
    );
    if (!user.isGuest && manifestDiff.changed) {
      try {
        await db
          .update(users)
          .set({
            preferences: {
              ...storedPrefs,
              capabilityManifestSeen: manifestSeenRecord(capabilityManifest),
            },
            updatedAt: new Date(),
          })
          .where(eq(users.id, user.id));
      } catch (err) {
        console.error("[chat manifest memory sync]", err);
      }
    }

    // Criação de bot pelo chat (F3 do teste de fogo): "crie um bot
    // chamado X para Y" abre o card de aprovação e nada nasce sem o sim
    // dele — a criação real acontece na aprovação do gate. Vem antes do
    // turno interno para o propósito ("para trocar avatar...") não ser
    // confundido com outro comando. Mesmas guardas do turno interno.
    if (!user.isGuest && !activeBot && !missionId) {
      const botRequest = parseBotCreateRequest(lastUserText);
      if (botRequest) {
        let replyContent: string;
        let evidence: string[] = [];
        let narration: string;
        let pendingGate: Record<string, unknown> | null = null;

        if (botRequest.kind === "missing-name") {
          replyContent = botCreateMissingNameReply(botRequest.purpose);
          narration = "Você quer um bot novo, mas não disse o nome — vou perguntar antes de preparar qualquer coisa.";
        } else {
          const requested = await requestBotCreationGate({
            userId: user.id,
            conversationId: activeConversationId,
            name: botRequest.name,
            purpose: botRequest.purpose,
          }).catch((err) => {
            console.error("[chat bot create gate]", err);
            return {
              ok: false as const,
              error: "o card de aprovação não abriu agora (falha ao registrar o pedido).",
            };
          });
          if (!requested.ok) {
            replyContent = `Não consegui preparar a criação desse bot: ${requested.error} Me diz o nome de outro jeito que eu tento de novo — nenhum card foi aberto.`;
            narration = "O pedido de bot não passou na validação — vou explicar o que ajustar, sem abrir card.";
          } else {
            const gate = requested.gate;
            evidence = [
              requested.duplicate
                ? "system.bots.create:gate_ja_pendente"
                : "system.bots.create:gate_pendente",
            ];
            replyContent = requested.duplicate
              ? botCreateDuplicateReply(requested.request)
              : botCreatePendingReply(requested.request);
            narration = requested.duplicate
              ? "Já havia um card igual aguardando sua decisão — não dupliquei."
              : "Preparei o bot e abri o card de aprovação; ele só nasce com o seu sim.";
            pendingGate = {
              id: gate.id,
              provider: gate.provider,
              capability: gate.capability,
              target: gate.target,
              summary: gate.summary,
              contentPreview: gate.contentPreview,
              status: gate.status,
              missionId: gate.missionId,
              createdAt: gate.createdAt ? new Date(gate.createdAt).toISOString() : undefined,
              expiresAt: gate.expiresAt ? new Date(gate.expiresAt).toISOString() : null,
              detail: describeWriteGate({
                provider: gate.provider,
                capability: gate.capability,
                target: gate.target,
                summary: gate.summary,
                payload: (gate.payload ?? {}) as Record<string, unknown>,
                missionId: gate.missionId,
              }),
            };
          }
        }

        const decision = decideSimulation({
          assistantText: replyContent,
          executedEvidence: evidence,
        });
        const finalReply = decision.blocked ? decision.correction : replyContent;
        const trace = buildTurnTrace({
          manifestVersion: capabilityManifest.version,
          executedEvidence: evidence,
          decision,
        });
        await persistMessagePairLib(
          db,
          activeConversationId,
          lastUserText,
          finalReply,
          { internalTool: "system.bots.create", trace },
          { clientId: turnClientId }
        );
        return NextResponse.json({
          message: { role: "assistant", content: finalReply },
          internalTool: {
            name: "system.bots.create",
            evidence: evidence[0] ?? "system.bots.create:sem_nome",
            uiEffect: null,
          },
          pendingGate,
          steps: [narration],
          trace,
          conversationId: activeConversationId,
          missionId,
          bot: null,
        });
      }
    }

    // Ferramentas internas do sistema (Fatia 1 do estudo de ferramentas):
    // pedido determinístico ("troque para o serafim", "quais avatares
    // tem?", "abre o cockpit") executa de verdade no servidor, com
    // evidência, sem gastar modelo — e a confirmação só sai depois da
    // execução, sob a trava anti-simulação (#289).
    // Pedido de navegador externo ("abra a Wikipedia no navegador")
    // nunca é sequestrado pela ferramenta interna de navegação de
    // telas ("Abrindo Navegador para você") — executa no computador.
    if (!user.isGuest && !activeBot && !missionId && !detectChatBrowserRequest(lastUserText)) {
      const internalTool = await runInternalToolTurn(lastUserText, {
        preferences: storedPrefs,
        patchPreferences: async (patch) => {
          try {
            const merged = mergePreferencePatch(storedPrefs, patch);
            await db
              .update(users)
              .set({ preferences: merged, updatedAt: new Date() })
              .where(eq(users.id, user.id));
            return { ok: true as const };
          } catch (err) {
            return {
              ok: false as const,
              error: sanitizeError(err, "erro ao salvar preferências"),
            };
          }
        },
        profile: {
          name: user.name ?? null,
          email: user.email,
          hasPhoto: Boolean(user.avatarUrl),
        },
        agentName: "Nix",
        manifestSummary: buildCapabilitiesReply(),
      });
      if (internalTool) {
        const decision = decideSimulation({
          assistantText: internalTool.reply,
          executedEvidence: [internalTool.evidence],
        });
        const replyContent = decision.blocked ? decision.correction : internalTool.reply;
        const trace = buildTurnTrace({
          manifestVersion: capabilityManifest.version,
          executedEvidence: [internalTool.evidence],
          decision,
        });
        await persistMessagePairLib(
          db,
          activeConversationId,
          lastUserText,
          replyContent,
          { internalTool: internalTool.tool, trace },
          { clientId: turnClientId }
        );
        return NextResponse.json({
          message: { role: "assistant", content: replyContent },
          internalTool: {
            name: internalTool.tool,
            evidence: internalTool.evidence,
            uiEffect: internalTool.uiEffect ?? null,
          },
          steps: [internalTool.narration ?? "Entendi seu pedido e tratei pelo caminho do próprio sistema."],
          trace,
          conversationId: activeConversationId,
          missionId,
          bot: null,
        });
      }
    }

    // Pedido claro de navegador no chat ("Abra https://… e me diga o
    // título"): liga o computador e executa pela mesma rota
    // determinística do balão — antes caía em conversa comum, o
    // computador ficava desligado e o modelo dizia que não acessa links.
    // Pedido sobre a página já aberta ("me diga o título desta
    // página") com sessão viva: mesma rota determinística (inspect
    // lê URL/título atuais) — antes caía no modelo comum, que pedia
    // a URL de uma página já aberta na tela.
    // "Continue/prossiga" no chat principal com tarefa em andamento
    // (ex.: acabou de fazer login ou devolver o controle): retoma do
    // checkpoint lendo a tela viva, sem repetir o pedido. Antes só o
    // chat do Bot Loja tinha essa rota.
    if (
      !user.isGuest &&
      !missionId &&
      activeConversationId &&
      detectContinueRequest(lastUserText)
    ) {
      const checkpoint = await getLatestCheckpoint(activeConversationId).catch(() => null);
      if (checkpoint?.objective?.trim()) {
        // Identidade da retomada (PR-2): run/gate vigentes atravessam
        // para o claim resume:<gateId> ser estável. Leitura falhou =
        // sem ids; a retomada lê de novo e falha fechada se precisar.
        const gateResolution = await resolvePendingGate({
          conversationId: activeConversationId,
          botId: activeBot?.id ?? null,
          userId: user.id,
        }).catch(() => null);
        const resumed = await resumeAfterHumanReturn({
          userId: user.id,
          conversationId: activeConversationId,
          context: "Login feito / controle devolvido. Continue a tarefa original até concluir.",
          botId: activeBot?.id ?? null,
          runId: gateResolution?.run?.id ?? null,
          gateId: gateResolution?.gate?.id ?? null,
        }).catch(() => null);
        if (resumed?.resumed) {
          await finishTurnClaim("paired");
          return NextResponse.json({
            message: {
              role: "assistant",
              content: "Retomei a tarefa do ponto onde parou — o resultado está na conversa.",
            },
            conversationId: activeConversationId,
            missionId,
            bot: activeBot ? { id: activeBot.id, name: activeBot.name } : null,
          });
        }
      }
    }

    const currentPageRequest =
      !user.isGuest &&
      !missionId &&
      activeConversationId &&
      detectCurrentPageRequest(lastUserText)
        ? await (activeBot
            ? computerSessions.durableViewForBot(user.id, activeBot.id)
            : computerSessions.durableView(activeConversationId, user.id))
            .then((view) => Boolean(view.sessionId) && view.status !== "offline")
            .catch(() => false)
        : false;
    if (
      !user.isGuest &&
      !missionId &&
      activeConversationId &&
      (detectChatBrowserRequest(lastUserText) || currentPageRequest)
    ) {
      const executeBrowserFlow = async (
        onStep?: (step: { tool: string; ok: boolean; detail: string }) => void
      ) => {
        // Resumo compacto de conectores conectados (incl. MCP/Kiwify)
        // para a narrativa do navegador não agir como se não existissem.
        const connectorSummary = buildConnectedConnectorSummary(connectorSnap.connectors);
        let flow = await runChatBuildFlow({
          userId: user.id,
          conversationId: activeConversationId,
          userText: lastUserText,
          targetUrl: detectChatBrowserRequest(lastUserText)?.url ?? null,
          history: modelContextHistory.slice(-6),
          modelConfig: primaryModelConfig,
          mode: "browser",
          connectorBlock: connectorSummary,
          botId: activeBot?.id ?? null,
          autoModelFallback: autoFallbackEnabled,
          onStep,
        });
        // Continuação automática em fatias no mesmo pedido: orçamento
        // esgotado com progresso retoma do checkpoint/tela viva sem
        // exigir "continue" do usuário.
        while (flow.executed && flow.status === "continuing" && flow.continuationState) {
          flow = await runChatBuildFlow({
            userId: user.id,
            conversationId: activeConversationId,
            userText: lastUserText,
            history: [],
            modelConfig: primaryModelConfig,
            mode: "browser",
            connectorBlock: connectorSummary,
            botId: activeBot?.id ?? null,
            autoModelFallback: autoFallbackEnabled,
            onStep,
            initialState: flow.continuationState,
            resumeLivePage: true,
          });
        }
        const replyContent = flow.executed
          ? flow.finalText?.trim()
            ? flow.finalText
            : "Executei no navegador, mas a execução terminou sem devolver resposta — não vou fingir que concluiu. Seu pedido ficou na conversa; peça para continuar que eu retomo daqui."
          : // Motivo real nomeado (build em andamento, estado ilegível,
            // modelo) — nunca rotular tudo como "modelo não respondeu".
            "notice" in flow
              ? flow.notice
              : "Não consegui executar esse pedido no navegador agora — tente de novo em instantes, que eu retomo daqui.";
        const executedEvidence = flow.executed && flow.steps.some((st) => st.ok) ? ["computer"] : [];
        const decision = decideSimulation({ assistantText: replyContent, executedEvidence });
        const finalReply = decision.blocked ? decision.correction : replyContent;
        const trace = buildTurnTrace({
          manifestVersion: capabilityManifest.version,
          executedEvidence,
          decision,
        });
        await persistMessagePairLib(db, activeConversationId, lastUserText, finalReply, { trace }, { clientId: turnClientId });
        return { flow, finalReply, trace };
      };

      // Raciocínio vivo (padrão Kimi): com stream pedido, cada passo do
      // loop vira evento legível em pt-BR enquanto executa — timeline de
      // ferramentas de verdade, nunca JSON cru nem "trabalhando…" genérico.
      const wantsStream =
        Boolean(body.stream) || req.headers.get("accept")?.includes("text/event-stream");
      if (wantsStream) {
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          async start(controller) {
            // Terminal único: done XOR error, nunca os dois (toast
            // duplicado + bolha vazia era o resto reportado).
            let terminalEmitted = false;
            const emit = (event: string, data: Record<string, unknown>) => {
              if (event === "done" || event === "error") {
                if (terminalEmitted) return;
                terminalEmitted = true;
              }
              try {
                controller.enqueue(
                  encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
                );
              } catch {
                /* cliente fechou */
              }
            };
            let stepIndex = 0;
            // Heartbeat SSE: passo longo do navegador sem evento não
            // pode virar EOF de proxy ("streaming interrompida" após
            // resposta boa — bateria C). Comentário SSE é ignorado
            // pelo cliente.
            const heartbeat = setInterval(() => {
              try {
                controller.enqueue(encoder.encode(": ping\n\n"));
              } catch {
                /* cliente fechou */
              }
            }, 15_000);
            emit("reasoning_step", {
              id: `browser-${stepIndex}`,
              index: stepIndex++,
              text: currentPageRequest
                ? "Lendo a página aberta no navegador e executando seu pedido…"
                : "Abrindo o site no navegador, lendo a tela e executando seu pedido…",
            });
            try {
              const { flow, finalReply, trace } = await executeBrowserFlow((step) => {
                emit("tool_result", {
                  id: `browser-step-${stepIndex}`,
                  provider: "computer",
                  capability: step.tool,
                  status: step.ok ? "success" : "error",
                  summaryOutput: step.detail,
                });
                emit("reasoning_step", {
                  id: `browser-${stepIndex}`,
                  index: stepIndex++,
                  text: step.detail,
                });
              });
              emit("done", {
                full: finalReply,
                conversationId: activeConversationId,
                missionId,
                bot: activeBot ? { id: activeBot.id, name: activeBot.name } : null,
                loopState: flow.executed ? flow.loopState : undefined,
                loopStatus: flow.executed ? flow.status : undefined,
                steps: flow.executed ? flow.steps.map((st) => st.detail) : undefined,
                trace,
              });
            } catch (err) {
              console.error("[api/chat] browser stream error", err);
              // Falha nomeada ÚNICA na conversa (done), sem error+toast
              // por cima de bolha vazia.
              emit("done", {
                full: "Não consegui executar no navegador agora — seu pedido ficou na conversa; me peça para continuar que eu retomo daqui.",
                conversationId: activeConversationId,
                missionId,
                bot: activeBot ? { id: activeBot.id, name: activeBot.name } : null,
              });
            } finally {
              clearInterval(heartbeat);
              controller.close();
            }
          },
        });
        return new Response(stream, {
          headers: {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            Connection: "keep-alive",
          },
        });
      }

      const { flow, finalReply, trace } = await executeBrowserFlow();
      return NextResponse.json({
        message: { role: "assistant", content: finalReply },
        steps: flow.executed
          ? flow.steps.map((st) => st.detail)
          : ["Tentei usar o navegador do bot, mas a execução não concluiu."],
        loopState: flow.executed ? flow.loopState : undefined,
        loopStatus: flow.executed ? flow.status : undefined,
        trace,
        conversationId: activeConversationId,
        missionId,
        bot: activeBot ? { id: activeBot.id, name: activeBot.name } : null,
      });
    }

    // 2. Query today's usage_counters
    const todayStr = new Date().toISOString().split("T")[0];
    const usageRows = await db
      .select()
      .from(usageCounters)
      .where(and(eq(usageCounters.userId, user.id), eq(usageCounters.day, todayStr)))
      .limit(1);

    const currentUsage = usageRows[0] ?? { messages: 0, premiumMessages: 0 };

    // 3. Primária já resolvida acima (PR-3), uma para todos os caminhos.

    // 4. Rate limits check
    if (planDef.cloudMessagesPerDay !== null && currentUsage.messages >= planDef.cloudMessagesPerDay) {
      const notice = buildDailyLimitNotice({
        planLabel: planDef.label,
        maxPerDay: planDef.cloudMessagesPerDay,
      });
      const limitMsg = notice.message;
      await finishTurnClaim("released");
      return NextResponse.json(
        {
          limit: true,
          plan: planDef.id,
          used: currentUsage.messages,
          max: planDef.cloudMessagesPerDay,
          renews: "amanhã",
          title: notice.title,
          action: notice.action,
          error: limitMsg,
          message: limitMsg,
        },
        { status: 429 }
      );
    }

    if (isTargetModelPremium && planDef.premiumPerDay !== null && currentUsage.premiumMessages >= planDef.premiumPerDay) {
      const notice = buildPremiumLimitNotice({
        planLabel: planDef.label,
        maxPerDay: planDef.premiumPerDay,
      });
      const limitMsg = notice.message;
      await finishTurnClaim("released");
      return NextResponse.json(
        {
          limit: true,
          plan: planDef.id,
          used: currentUsage.premiumMessages,
          max: planDef.premiumPerDay,
          renews: "amanhã",
          title: notice.title,
          action: notice.action,
          error: limitMsg,
          message: limitMsg,
        },
        { status: 429 }
      );
    }

    let rawArtifactIds: string[] = [];
    if (Array.isArray(body.artifactIds)) {
      rawArtifactIds = body.artifactIds.filter(
        (id: unknown): id is string => typeof id === "string" && id.trim().length > 0
      );
    }

    let validatedArtifacts: AttachedArtifactMeta[] = [];

    if (rawArtifactIds.length > 0) {
      try {
        const found = await db
          .select({
            id: artifactsTable.id,
            name: artifactsTable.name,
            type: artifactsTable.type,
            size: artifactsTable.size,
            content: artifactsTable.content,
            metadata: artifactsTable.metadata,
          })
          .from(artifactsTable)
          .where(
            and(eq(artifactsTable.userId, user.id), inArray(artifactsTable.id, rawArtifactIds))
          );
        validatedArtifacts = found.map((r) => ({
          id: r.id,
          name: r.name,
          type: r.type,
          size: r.size,
          content: r.content,
          metadata: (r.metadata as Record<string, unknown>) || {},
        }));
      } catch {
        /* ignore */
      }
    }


    // SEPARAÇÃO CHAT × COCKPIT — a origem determina o fluxo:
    //  - "Crie um sistema/site/app" (intenção build) → o Chat executa a criação
    //    direto na conversa (buildRunner, Software Factory sandboxada). NÃO cria
    //    missão, NÃO enfileira job, NÃO exige Cockpit.
    //  - "Crie uma missão para..." (pedido EXPLICITO) → missão durável criada
    //    aqui (source "chat") e executada pelo runtime do Cockpit; aprovações
    //    dessa missão aparecem no Cockpit, não no Chat.
    // Confirmações curtas ("sim, pode seguir") retomam o fluxo de criação da
    // conversa — nunca uma missão.
    let autoMissionNotice = "";
    let buildResult: ChatBuildResult | null = null;
    const chatIntent = user.isGuest ? "conversation" : classifyChatIntent(lastUserText);
    const buildConfirmation =
      !chatIntent || chatIntent === "conversation"
        ? detectAffirmativeConfirmation(lastUserText) &&
          hasNumberedPlan(lastAssistantMsg?.content ?? "") &&
          !missionId
        : false;
    if (!user.isGuest && chatIntent === "mission") {
      try {
        const auto = await maybeCreateAutoMission({
          userId: user.id,
          conversationId: activeConversationId,
          userText: lastUserText,
          history: modelContextHistory.slice(-10),
          lastAssistantText: lastAssistantMsg?.content ?? "",
        });
        if (auto) {
          autoMissionNotice =
            "\nAVISO DO SISTEMA: Uma missão durável foi " +
            (auto.created ? "criada e enfileirada" : "já existente (deduplicada)") +
            " automaticamente pelo sistema (id " + auto.missionId + ", objetivo: " + JSON.stringify(auto.objective) + ")." +
            " A missão é operacional: acompanhamento, tasks, evidências, DoD e aprovações acontecem NO COCKPIT." +
            " Informe ao usuário que a missão foi criada e está ENFILEIRADA (na fila, aguardando o worker reivindicar o job) — NÃO diga que está em execução: a execução só começa após o claim do worker; acompanhe o estado real no Cockpit, sem apagar esta conversa; NUNCA peça para o usuário criar/executar a missão; NUNCA prometa aprovação ou cards de gate aqui no chat para esta missão.";
        }
      } catch (e) {
        console.error("[chat auto mission]", e);
      }
    }

    // FLUXO DE CRIAÇÃO NO CHAT — intent build (só o nome aparecia na
    // mensagem de fallback sem chave de API), então personalizar identidade ou
    // personalidade não tinha efeito algum no comportamento do agente.
    // FLUXO DE CRIAÇÃO NO CHAT — intent build ou confirmação de plano: executa
    // agora, na conversa, via buildRunner (sandbox por conversationId). Nada de
    // missão, job durável ou Cockpit. Progresso real é injetado no contexto.
    let buildNotice = "";
    // Estado determinístico do job durável (não depende do modelo): usado na
    // resposta mesmo quando o modelo falha e retorna vazio.
    let queuedBuildStateMessage = "";
    if (
      !user.isGuest &&
      botAllowsBuildFlow(activeBot) &&
      (chatIntent === "build" || (buildConfirmation && !autoMissionNotice))
    ) {
      const buildModelConfig = primaryModelConfig;
      if (buildModelConfig) {
        try {
          // Ciclo de vida da criação no Chat: plano → aprovação inicial única
          // (Write Gate chat_build/build_plan, card no próprio Chat) →
          // execução durável (job kind "chat_build" com checkpoint e retomada
          // automática). Nenhuma tool de escrita/execução roda antes da
          // aprovação; a criação continua separada de missões do Cockpit.
          const outcome = await handleChatBuildRequest({
            userId: user.id,
            conversationId: activeConversationId,
            userText: lastUserText,
            history: modelContextHistory.slice(-6),
            modelConfig: buildModelConfig,
            connectorBlock: connectorSnap.systemBlock,
          });
          if (outcome.mode === "queued") {
            buildResult = {
              executed: true,
              iterations: 0,
              steps: [],
              files: [],
              finalText: "",
              notice:
                "\n\nAVISO DO SISTEMA (CRIAÇÃO NO CHAT): o plano foi APROVADO e a execução durável está enfileirada/em andamento (job " +
                outcome.jobId +
                "). O progresso aparece nos eventos desta conversa e os arquivos são entregues como artifacts acessíveis ao usuário. Informe que a criação está rodando em segundo plano com pontos de retomada e retomada automática; NÃO invente arquivos ou resultados que ainda não chegaram como eventos/artifacts.",
            };
            // Estado real e durável no evento da conversa (não depende do
            // texto do modelo): o painel de eventos mostra a fila real.
            queuedBuildStateMessage =
              "Plano aprovado: a execução durável foi enfileirada (job " + outcome.jobId + ") e roda em segundo plano com pontos de retomada e retomada automática. O progresso real aparece nos eventos desta conversa e os arquivos são entregues como artifacts ao concluir.";
            try {
              await emitObservation({
                conversationId: activeConversationId as string,
                tool: "runtime_jobs",
                ok: true,
                outputOrError:
                  "Execução durável enfileirada (job " + outcome.jobId + "). Estado persistido: PENDING.",
                source: "chat_build",
              });
            } catch {
              /* eventos são best-effort */
            }
          } else if (outcome.mode === "plan_created") {
            buildResult = {
              executed: true,
              iterations: 0,
              steps: [],
              files: [],
              finalText: "",
              notice:
                "\n\nAVISO DO SISTEMA (CRIAÇÃO NO CHAT): NENHUMA ferramenta de escrita/execução foi executada ainda. Apresente AO USUÁRIO, de forma fiel e completa, o plano aprovável abaixo. Um card de aprovação foi gerado nesta conversa; AGUARDE a aprovação dele antes de qualquer execução e NÃO prometa execução antecipada. Nenhuma missão foi criada; não cite missões nem o Cockpit.\n\nPLANO:\n" +
                outcome.planText,
            };
          } else if (outcome.mode === "awaiting_approval") {
            buildResult = {
              executed: true,
              iterations: 0,
              steps: [],
              files: [],
              finalText: "",
              notice:
                "\nAVISO DO SISTEMA (CRIAÇÃO NO CHAT): já existe um plano de criação aguardando aprovação (gate " +
                outcome.gateId +
                "). Nada foi executado. Oriente o usuário a aprovar ou recusar o card desta conversa.",
            };
          } else if (outcome.notice) {
            buildNotice = "\n" + outcome.notice;
          }
        } catch (e) {
          console.error("[chat build flow]", e);
        }
      }
    }

    // Identidade EFETIVA do agente — perfil base (Configurações > Agente)
    // com a persona ativa aplicada (Personalização > Personas).
    const agentProfile = await loadEffectiveAgentIdentity(user.id);
    // Com bot ativo, o nome exibido e a identidade são do BOT (não do Nix).
    const agentName = activeBot?.name ?? agentProfile.name;
    // Arquivos + skills do bot (0055): sem a migration ou sem nada ligado,
    // extras vem vazio e o bloco fica idêntico ao de antes da Fatia C.
    const botExtras = activeBot
      ? await loadBotPromptExtras(activeBot.id, user.id)
      : { files: [], skills: [] };
    const botBlock = activeBot ? buildBotContextBlock(activeBot, botExtras) : "";
    // P2: estado vivo lido da fonte real NESTE turno (sessão durável do
    // navegador + hora local) — o modelo sabe onde está sem pedir URL nem
    // dizer que não acessa links. Falha ao verificar vira "não consegui
    // verificar", nunca chute; convidado/sem conversa = desligado honesto.
    const liveBrowserState =
      user.isGuest || (!activeBot && !activeConversationId)
        ? { status: "offline", sessionId: null, controller: "agent" as const }
        : await (activeBot
            ? computerSessions.durableViewForBot(user.id, activeBot.id)
            : computerSessions.durableView(activeConversationId!, user.id)
          ).catch((err) => {
            console.error("[chat] estado vivo do navegador não verificado:", err);
            return null;
          });
    const liveStateBlock = buildLiveStateBlock(
      turnCut.cut && liveBrowserState
        ? { ...liveBrowserState, pageUrl: null, pageTitle: null }
        : liveBrowserState
    );
    const connectorBlock = activeBot
      ? buildBotConnectorBlock(activeBot.name, activeBotTools ?? [], connectorSnap)
      : connectorSnap.systemBlock;
    // Memória de conversa: desativada no bot = só a mensagem atual vai ao modelo.
    const modelHistory =
      activeBot && !activeBot.memoryEnabled
        ? modelContextHistory.slice(-1)
        : modelContextHistory.slice(-effortConfig.historyMessages);

    // Memória gravada pelo chat (memory.save): entra no contexto para o
    // agente lembrar de verdade nas próximas conversas.
    const savedMemory = user.isGuest ? [] : readAgentMemory(storedPrefs);
    const memoryBlock = savedMemory.length
      ? `\n\nMEMÓRIA GRAVADA PELO USUÁRIO (registros reais da conta; leve em conta, sem recitar sem necessidade):\n${savedMemory
          .slice(-20)
          .map((e) => `- ${e.text} (${e.savedAt.slice(0, 10)})`)
          .join("\n")}`
      : "";

    const MAX_INJECT_CHARS = 12000;
    let artifactBlocks = "";
    if (validatedArtifacts.length > 0) {
      const parts: string[] = [];
      let used = 0;
      for (const a of validatedArtifacts) {
        const header = `--- Arquivo: ${a.name} (${formatFileSize(a.size)}, ${a.type}) ---\n`;
        const budget = MAX_INJECT_CHARS - used - header.length;
        if (budget <= 0) break;
        const bodyText =
          a.content.length > budget
            ? a.content.slice(0, budget) + "\n[...conteúdo truncado...]"
            : a.content;
        parts.push(header + bodyText);
        used += header.length + bodyText.length;
      }
      artifactBlocks = parts.join("\n\n");
    }

    // P1+P3: prompt central único (identidade, caráter, voz, autonomia,
    // verdade) + hora local real (sem ela o modelo saudava "Bom dia!" de
    // madrugada) + inventário real (conectores/manifesto) +
    // memória/esforço/avisos. Sem blocos repetidos nem regras opostas —
    // ver lib/agente/nixPrompt.ts.
    const corePrompt = activeBot
      ? buildNixCorePrompt({
          name: activeBot.name,
          identity: "um bot personalizado do Plutão OS, independente do agente principal Nix",
        })
      : buildIdentityBlock(agentProfile);
    const systemPrompt = `${botBlock}${corePrompt}\n\n${buildNixTimeContext()}\n\nINVENTÁRIO REAL DESTA CONTA (fonte da verdade do que está ligado):
${connectorBlock}

${buildEvidenceSystemBlock(connectorSnap.connectors)}

${liveStateBlock}

${buildManifestSystemBlock(capabilityManifest, manifestDiff)}${memoryBlock}

${buildEffortSystemBlock(effortConfig)}${autoMissionNotice}${buildNotice}${
      artifactBlocks
        ? `\n\nO usuário pode anexar arquivos. Texto e planilhas chegam como conteúdo textual no contexto; imagens chegam como partes visuais quando processadas por um modelo multimodal. Se um anexo estiver visível no contexto, analise-o normalmente. Se por alguma falha técnica o conteúdo de um anexo não tiver chegado, seja honesto, diga que não recebeu o conteúdo e peça para tentar novamente — não finja ter visto.\n\nConteúdo dos anexos em texto:\n${artifactBlocks}`
        : ""
    }`;

    const systemPromptFinal =
      (turnCut.cut ? STOPPED_RUN_BOUNDARY_NOTE + "\n\n" : "") +
      (secretsExposed
        ? systemPrompt +
          "\n\nAVISO DO SISTEMA: " +
          secretExposureNotice([{ kind: "exposta_no_chat", masked: "****", start: 0, end: 0 }])
        : systemPrompt) + projectNotice;

    const hasImageOrBinary = validatedArtifacts.some((a) => {
      const meta = a.metadata || {};
      return (
        Boolean(meta.isImage) ||
        Boolean(meta.isBinary) ||
        a.type.startsWith("image/") ||
        a.type === "application/pdf" ||
        a.type.includes("excel") ||
        a.type.includes("spreadsheet")
      );
    });

    const effectiveModelConfig: ModelConfig | null = hasImageOrBinary
      ? resolvePrimaryModelConfig({ candidates: primaryCandidates, hasImageOrBinary: true })
          .config
      : primaryModelConfig;

    if (!effectiveModelConfig) {
      const artNotice =
        validatedArtifacts.length > 0
          ? ` (com ${validatedArtifacts.length} arquivo(s) anexado(s))`
          : "";
      const replyContent = `[${agentName}] Recebi sua mensagem: "${lastUserText}"${artNotice}. O ambiente atual não possui MODEL_API_KEY / GEMINI_API_KEY configurada. Configure a chave de API nas variáveis de ambiente do Vercel.`;

      const suggestedConnectors = detectSuggestedConnectors({
        lastUserText,
        assistantText: replyContent,
        githubConnected: connectorSnap.githubConnected,
        vercelConnected: connectorSnap.vercelConnected,
      });

      await finishTurnClaim("released");
      return NextResponse.json({
        message: { role: "assistant", content: replyContent },
        readArtifacts: [],
        modelConfigured: false,
        suggestedPlan: null,
        suggestedConnectors,
        missionId,
        bot: activeBot ? toBotSummary(activeBot) : null,
        connectors: {
          github: connectorSnap.githubConnected,
          vercel: connectorSnap.vercelConnected,
        },
      });
    }

    // Análise prévia REAL (esforço alto/máx): chamada separada antes da
    // resposta, cujo resultado entra no contexto. Falhou, segue sem ela
    // e o passo exibido diz isso — nada de profundidade fingida.
    let preAnalysisStatus: "ran" | "failed" | "skipped" = "skipped";
    let systemPromptWithAnalysis = systemPromptFinal;
    if (effortConfig.preAnalysis && lastUserText.trim().length >= 12) {
      try {
        const { result: analysis } = await callModelWithContingency({
          primary: effectiveModelConfig,
          pathLabel: "chat-pre-analise",
          autoFallback: autoFallbackEnabled,
          messages: [
            {
              role: "system",
              content:
                "Etapa interna de análise do Plutão. Responda só a análise pedida, em português, sem falar com o usuário.",
            },
            { role: "user", content: buildPreAnalysisPrompt(effortConfig, lastUserText) },
          ],
          options: {
            maxCompletionTokens: effortConfig.preAnalysisTokens,
            reasoningEffort: effortConfig.reasoningEffort,
          },
        });
        const analysisText = analysis.content?.trim();
        if (analysisText) {
          preAnalysisStatus = "ran";
          systemPromptWithAnalysis =
            systemPromptFinal +
            "\n\nANÁLISE PRÉVIA EXECUTADA (esforço " +
            effortConfig.label +
            ", uso interno — não copie como resposta, use para decidir):\n" +
            analysisText.slice(0, 4000);
        } else {
          preAnalysisStatus = "failed";
        }
      } catch (err) {
        console.error("[chat pre-analysis]", err);
        preAnalysisStatus = "failed";
      }
    }
    const completionOptions = {
      maxCompletionTokens: effortConfig.maxCompletionTokens,
      reasoningEffort: effortConfig.reasoningEffort,
    };

    const reasoningSteps = buildReasoningSteps({
      userMessage: lastUserText,
      snapshot: connectorSnap,
      artifactsCount: validatedArtifacts.length,
      hasActiveMission: Boolean(missionId),
      effortStep: effortActivityStep(effortConfig, {
        historyUsed: modelHistory.length,
        preAnalysis: preAnalysisStatus,
      }),
      manifestVersion: capabilityManifest.version,
      manifestNovelties: manifestDiff.added.length + manifestDiff.removedIds.length,
    });

    const isStreamRequested =
      Boolean(body.stream) ||
      req.headers.get("accept")?.includes("text/event-stream");

    if (isStreamRequested) {
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        async start(controller) {
          let terminalEmitted = false;
          function emit(event: string, data: Record<string, unknown>) {
            if (event === "done" || event === "error") {
              if (terminalEmitted) return;
              terminalEmitted = true;
            }
            try {
              controller.enqueue(
                encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
              );
            } catch {
              /* ignore controller closed */
            }
          }
          // Stop/abort do cliente (Fatia E): checado entre as fases do
          // stream genérico; abortado, para sem persistir resposta e
          // sem emitir done — o cliente já nomeou o cancelamento.
          // Heartbeat e decideStreamEnd seguem como estavam.
          const requestAborted = () => req.signal?.aborted === true;
          const heartbeat = setInterval(() => {
            try {
              controller.enqueue(encoder.encode(": ping\n\n"));
            } catch {
              /* cliente fechou */
            }
          }, 15_000);

          try {
            // Build base payload for the model
            const payloadMessages: ModelMessage[] = [
              { role: "system", content: systemPromptWithAnalysis },
              ...modelHistory.map((m) => ({
                role: m.role,
                content: m.content,
              })),
            ];

            if (
              VISION_CAPABLE_PROVIDERS.includes(effectiveModelConfig!.provider) &&
              validatedArtifacts.length > 0
            ) {
              const imageParts = await buildImageParts(validatedArtifacts);
              if (imageParts.length > 0 && payloadMessages.length > 0) {
                const lastIdx = payloadMessages.length - 1;
                const existingContent =
                  typeof payloadMessages[lastIdx].content === "string"
                    ? (payloadMessages[lastIdx].content as string)
                    : "";
                payloadMessages[lastIdx] = {
                  role: payloadMessages[lastIdx].role,
                  content: [{ type: "text", text: existingContent }, ...imageParts],
                };
              }
            }

            // Atividade visível real: inventário de ferramentas antes de responder.
            emit("reasoning_step", {
              id: "step-inventory",
              index: 0,
              text: sanitizeText(inventoryActivityStep(connectorSnap.connectors)),
            });
            // Esforço/contexto/análise prévia: trabalho real deste turno.
            emit("reasoning_step", {
              id: "step-effort",
              index: 0,
              text: sanitizeText(
                effortActivityStep(effortConfig, {
                  historyUsed: modelHistory.length,
                  preAnalysis: preAnalysisStatus,
                })
              ),
            });

            // Progresso do fluxo de criação (CHAT) — etapas reais executadas
            // na conversa, exibidas como cards de ação na própria tela.
            if (buildResult) {
              for (const [idx, stepResult] of buildResult.steps.entries()) {
                const toolId = `build-${idx}-${stepResult.tool}`;
                const provider = stepResult.tool.startsWith("files.")
                  ? "files"
                  : stepResult.tool;
                emit("tool_start", {
                  id: toolId,
                  provider,
                  capability: "chat_build",
                  summaryInput: stepResult.tool,
                });
                emit("tool_result", {
                  id: toolId,
                  provider,
                  status: stepResult.ok ? "ok" : "error",
                  summaryOutput: stepResult.detail.slice(0, 300),
                  durationMs: 0,
                });
              }
            }

            // ==========================================
            // FASE 1 — RACIOCÍNIO (token a token via LLM stream)
            // ==========================================
            const dynamicReasoningSteps: Array<{ id: string; index: number; text: string }> = [];
            let inReasoningBlock = false;
            let inAnswerBlock = false;
            let reasoningBuffer = "";
            let rawFullOutput = "";
            let streamModelConfig = effectiveModelConfig!;
            // modelFallback só nasce com o SUCESSO da contingência (o
            // toast do cliente promete "respondendo com contingência"):
            // tentativa que falhou não liga a flag. A guarda de "cadeia
            // já gasta neste turno" é separada.
            let modelFallback = false;
            let modelFallbackChainSpent = false;
            let streamModelFailureMessage = "";

            // Consome UM stream de modelo reinicializando todo o estado
            // do parser: raciocínio parcial da primária nunca se mistura
            // à contingência. Abort vira exceção AbortError para a
            // tentativa distinguir stop de falha de modelo.
            const consumeModelStream = async (config: ModelConfig) => {
              rawFullOutput = "";
              reasoningBuffer = "";
              inReasoningBlock = false;
              inAnswerBlock = false;
              dynamicReasoningSteps.length = 0;
              const pushReasoningLines = (lines: string[]) => {
                for (const rawLine of lines) {
                  const line = rawLine.trim();
                  if (line && !dynamicReasoningSteps.some((st) => st.text === line)) {
                    const stepIndex = dynamicReasoningSteps.length + 1;
                    const stepItem = {
                      id: `step-${stepIndex}`,
                      index: stepIndex,
                      text: sanitizeText(line),
                    };
                    dynamicReasoningSteps.push(stepItem);
                    emit("reasoning_step", stepItem);
                  }
                }
              };
              const generator = streamChatCompletion(config, payloadMessages, completionOptions);
              for await (const chunk of generator) {
                if (requestAborted()) {
                  const abortErr = new Error("aborted");
                  abortErr.name = "AbortError";
                  throw abortErr;
                }
                rawFullOutput += chunk;
                if (!inReasoningBlock && !inAnswerBlock) {
                  if (rawFullOutput.includes("<raciocinio>")) {
                    inReasoningBlock = true;
                    const idx = rawFullOutput.indexOf("<raciocinio>");
                    reasoningBuffer = rawFullOutput.slice(idx + "<raciocinio>".length);
                  } else if (rawFullOutput.includes("<resposta>")) {
                    inAnswerBlock = true;
                  }
                } else if (inReasoningBlock) {
                  reasoningBuffer += chunk;
                  if (reasoningBuffer.includes("</raciocinio>")) {
                    const [reasoningPart] = reasoningBuffer.split("</raciocinio>");
                    pushReasoningLines(reasoningPart.split("\n"));
                    reasoningBuffer = "";
                    inReasoningBlock = false;
                    inAnswerBlock = true;
                  } else {
                    const lines = reasoningBuffer.split("\n");
                    reasoningBuffer = lines.pop() ?? "";
                    pushReasoningLines(lines);
                  }
                }
              }
            };

            // Primária -> cadeia de contingência (até 3 candidatos,
            // candidato morto avança para o próximo) -> falha nomeada
            // única. Antes: tiro único gasto no candidato morto e o
            // erro propagava como toast genérico a cada envio/retry.
            const streamFallbackConfigs = autoFallbackEnabled
              ? pickFallbackConfigs(streamModelConfig)
              : [];
            const streamAttempt = await attemptWithModelFallback({
              primary: () => consumeModelStream(streamModelConfig),
              primaryConfig: streamModelConfig,
              fallbacks: streamFallbackConfigs.map((config) => ({
                config,
                run: () => consumeModelStream(config),
              })),
              shouldFallback: shouldAttemptModelFallback,
              isAbort: () => requestAborted(),
              onFallback: (err, index) => {
                console.warn(
                  "[chat stream] fallback para",
                  streamFallbackConfigs[index]?.model,
                  "-",
                  sanitizeError(err)
                );
              },
            });
            if (!streamAttempt.ok || streamAttempt.usedFallback) {
              modelFallbackChainSpent = true;
            }
            if (
              streamAttempt.ok &&
              streamAttempt.usedFallback &&
              streamAttempt.fallbackIndex !== null
            ) {
              streamModelConfig = streamFallbackConfigs[streamAttempt.fallbackIndex];
              modelFallback = true;
            }
            if (!streamAttempt.ok) {
              streamModelFailureMessage = isModelLimitError(streamAttempt.error)
                ? providerLimitChatMessage(streamAttempt.error)
                : MODEL_FAILURE_NAMED_MESSAGE;
              rawFullOutput = "";
              reasoningBuffer = "";
              console.error(
                "[chat stream] modelo esgotou primária/contingência:",
                sanitizeError(streamAttempt.error)
              );
              if (missionId) {
                await recordModelError({
                  missionId,
                  userId: user.id,
                  error: sanitizeError(streamAttempt.error, "erro no modelo"),
                }).catch(() => undefined);
              }
            }

            // Flush remaining reasoning lines if present
            if (reasoningBuffer.trim()) {
              const lines = reasoningBuffer.replace("</raciocinio>", "").split("\n");
              for (const rawLine of lines) {
                const line = rawLine.trim();
                if (line && !dynamicReasoningSteps.some((s) => s.text === line)) {
                  const stepIndex = dynamicReasoningSteps.length + 1;
                  const stepItem = { id: `step-${stepIndex}`, index: stepIndex, text: sanitizeText(line) };
                  dynamicReasoningSteps.push(stepItem);
                  emit("reasoning_step", stepItem);
                }
              }
            }

            // Fallback reasoning steps if LLM did not generate <raciocinio> tags
            const finalReasoningSteps = (
              dynamicReasoningSteps.length > 0 ? dynamicReasoningSteps : reasoningSteps
            ).map((step) => ({ ...step, text: sanitizeText(step.text) }));

            if (requestAborted()) return;

            // ==========================================
            // FASE 2 — EXECUÇÃO (Tools de conectores - APÓS RACIOCÍNIO)
            // ==========================================
            const toolRunRes = streamModelFailureMessage
              ? ({
                  contextBlocks: [],
                  github: { executed: false },
                  vercel: { executed: false },
                  suggestedFollowUps: [],
                } as Awaited<ReturnType<typeof runConnectedConnectorTools>>)
              : await runConnectedConnectorTools({
                  userId: user.id,
                  userText: lastUserText,
                  missionId,
                  conversationId: activeConversationId,
                  snapshot: connectorSnap,
                  // Bot só executa as ferramentas que ele permite (allowlist).
                  allowedTools: activeBotTools,
                });

            if (toolRunRes.github.executed && toolRunRes.github.capability) {
              const toolId = crypto.randomUUID();
              emit("tool_start", {
                id: toolId,
                provider: "github",
                capability: toolRunRes.github.capability,
                summaryInput: safeTraceInput(toolRunRes.github.trace?.input),
              });

              if (toolRunRes.github.trace) {
                emit("tool_result", {
                  id: toolId,
                  provider: "github",
                  status: toolRunRes.github.trace.status,
                  summaryOutput: safeTraceOutput(toolRunRes.github.trace.output).slice(0, 300),
                  fullInput: safeTraceInput(toolRunRes.github.trace.input),
                  fullOutput: safeTraceOutput(toolRunRes.github.trace.output),
                  durationMs: toolRunRes.github.trace.durationMs,
                });
              }
            }

            if (toolRunRes.vercel.executed && toolRunRes.vercel.capability) {
              const toolId = crypto.randomUUID();
              emit("tool_start", {
                id: toolId,
                provider: "vercel",
                capability: toolRunRes.vercel.capability,
                summaryInput: safeTraceInput(toolRunRes.vercel.trace?.input),
              });

              if (toolRunRes.vercel.trace) {
                emit("tool_result", {
                  id: toolId,
                  provider: "vercel",
                  status: toolRunRes.vercel.trace.status,
                  summaryOutput: safeTraceOutput(toolRunRes.vercel.trace.output).slice(0, 300),
                  fullInput: safeTraceInput(toolRunRes.vercel.trace.input),
                  fullOutput: safeTraceOutput(toolRunRes.vercel.trace.output),
                  durationMs: toolRunRes.vercel.trace.durationMs,
                });
              }
            }

            if (requestAborted()) return;

            // ==========================================
            // FASE 3 — RESPOSTA (Content Delta & Done)
            // ==========================================
            let assistantContent = streamModelFailureMessage;

            // Anti-simulação: pedido de avatar sem escolha nunca vira
            // "avatar atualizado" do modelo — catálogo real + pergunta.
            if (detectAvatarRequestWithoutChoice(lastUserText)) {
              assistantContent = buildAvatarOptionsReply();
            }

            // Trava anti-invenção: auditoria sem leitura real executada
            // vira recusa honesta determinística, nunca texto do modelo.
            const evidenceDecision = decideEvidence({
              userText: lastUserText,
              connectors: connectorSnap.connectors,
              executedTools: [
                { provider: "github", capability: toolRunRes.github.capability, executed: toolRunRes.github.executed },
                { provider: "vercel", capability: toolRunRes.vercel.capability, executed: toolRunRes.vercel.executed },
                ...(toolRunRes.generic
                  ? [{ provider: toolRunRes.generic.provider ?? "generic", capability: toolRunRes.generic.capability, executed: toolRunRes.generic.executed } as ExecutedTool]
                  : []),
              ],
              artifactsCount: validatedArtifacts.length,
              githubConnected: connectorSnap.githubConnected,
            });
            if (!assistantContent && !evidenceDecision.allowed) {
              assistantContent = evidenceDecision.refusal;
            }

            if (!assistantContent && toolRunRes.contextBlocks.length > 0) {
              // Re-run LLM streaming with tool context blocks included so final answer uses real tool results
              const responsePayloadMessages: ModelMessage[] = [
                ...payloadMessages,
                ...toolRunRes.contextBlocks.map((cb) => ({
                  role: "system" as const,
                  content: cb,
                })),
                {
                  role: "user" as const,
                  content: "Gere agora a resposta final para o usuário com base nos resultados obtidos das ferramentas e no raciocínio prévio.",
                },
              ];

              let rawStreamOutput = "";
              let fase3Failed = false;

              // Fase 3 com a mesma política da Fase 1: contingência
              // real uma vez; esgotou, falha nomeada única — antes o
              // erro cru do provedor virava a "resposta" do turno.
              const consumeAnswerStream = async (config: ModelConfig) => {
                let out = "";
                const answerGenerator = streamChatCompletion(
                  config,
                  responsePayloadMessages,
                  completionOptions
                );
                for await (const chunk of answerGenerator) {
                  if (requestAborted()) {
                    const abortErr = new Error("aborted");
                    abortErr.name = "AbortError";
                    throw abortErr;
                  }
                  out += chunk;
                }
                return out;
              };
              const fase3FallbackConfigs =
                autoFallbackEnabled && !modelFallbackChainSpent
                  ? pickFallbackConfigs(streamModelConfig)
                  : [];
              const fase3Attempt = await attemptWithModelFallback({
                primary: () => consumeAnswerStream(streamModelConfig),
                primaryConfig: streamModelConfig,
                fallbacks: fase3FallbackConfigs.map((config) => ({
                  config,
                  run: () => consumeAnswerStream(config),
                })),
                shouldFallback: shouldAttemptModelFallback,
                isAbort: () => requestAborted(),
                onFallback: (err, index) => {
                  console.warn(
                    "[chat streaming FASE 3] fallback para",
                    fase3FallbackConfigs[index]?.model,
                    "-",
                    sanitizeError(err)
                  );
                },
              });
              if (!fase3Attempt.ok || fase3Attempt.usedFallback) {
                modelFallbackChainSpent = true;
              }
              if (
                fase3Attempt.ok &&
                fase3Attempt.usedFallback &&
                fase3Attempt.fallbackIndex !== null
              ) {
                streamModelConfig = fase3FallbackConfigs[fase3Attempt.fallbackIndex];
                modelFallback = true;
              }
              if (fase3Attempt.ok) {
                rawStreamOutput = fase3Attempt.value;
              } else {
                fase3Failed = true;
                console.error(
                  "[chat streaming FASE 3 error]",
                  sanitizeError(fase3Attempt.error)
                );
                if (missionId) {
                  await recordModelError({
                    missionId,
                    userId: user.id,
                    error: sanitizeError(fase3Attempt.error, "erro no modelo"),
                  }).catch(() => undefined);
                }
                rawStreamOutput = isModelLimitError(fase3Attempt.error)
                  ? providerLimitChatMessage(fase3Attempt.error)
                  : MODEL_FAILURE_NAMED_MESSAGE;
              }

              let cleaned = rawStreamOutput;
              if (cleaned.includes("<resposta>")) {
                cleaned = cleaned.split("<resposta>")[1] || "";
              }
              assistantContent = sanitizeText(
                stripInventedToolCalls(cleaned.replace(/<\/?resposta>/g, "").trim())
              );
              if (!fase3Failed && !stripReasoningTags(assistantContent)) {
                // FASE 3 vazia (Fatia E): mesmo tratamento do vazio
                // genérico — retry no mesmo modelo, cadeia de
                // contingência, só então a falha nomeada. Sem isto a FASE 3
                // vazia caía no retry da FASE 1 e perdia o contexto
                // das ferramentas já executadas.
                const emptyFallbackConfigs =
                  autoFallbackEnabled && !modelFallbackChainSpent
                    ? pickFallbackConfigs(streamModelConfig)
                    : [];
                const resolved = await resolveEmptyAnswer({
                  initial: "",
                  retrySameModel: async () => {
                    const retry = await chatCompletion(
                      streamModelConfig,
                      [
                        ...responsePayloadMessages,
                        { role: "user" as const, content: EMPTY_ANSWER_RETRY_INSTRUCTION },
                      ],
                      completionOptions
                    );
                    return stripInventedToolCalls(stripReasoningTags(retry.content || ""));
                  },
                  primaryConfig: streamModelConfig,
                  isAbort: () => requestAborted(),
                  fallbackModels: emptyFallbackConfigs.map((config) => ({
                    config,
                    run: async () => {
                      const fallback = await chatCompletion(
                        config,
                        [
                          ...responsePayloadMessages,
                          { role: "user" as const, content: EMPTY_ANSWER_RETRY_INSTRUCTION },
                        ],
                        completionOptions
                      );
                      return stripInventedToolCalls(
                        stripReasoningTags(fallback.content || "")
                      );
                    },
                  })),
                  onStageError: (stage, err) =>
                    console.error(`[chat streaming FASE 3 empty-answer ${stage}]`, err),
                });
                if (resolved.fallbackAttempted) modelFallbackChainSpent = true;
                if (resolved.usedFallback && resolved.fallbackIndex !== null) {
                  streamModelConfig = emptyFallbackConfigs[resolved.fallbackIndex];
                  modelFallback = true;
                }
                assistantContent = sanitizeText(
                  resolved.answer || queuedBuildStateMessage || EMPTY_ANSWER_NAMED_FAILURE
                );
              }
            }

            if (!assistantContent) {
              let cleanedAnswer = stripReasoningTags(rawFullOutput);
              if (!cleanedAnswer && !queuedBuildStateMessage) {
                // Saída vazia não é resposta (fila processava e recebia
                // frase genérica): retry no mesmo modelo, um fallback
                // de modelo (Fatia E), só então a falha nomeada com
                // recuperação — nunca fingir o turno.
                const emptyFallbackConfigs =
                  autoFallbackEnabled && !modelFallbackChainSpent
                    ? pickFallbackConfigs(streamModelConfig)
                    : [];
                const resolved = await resolveEmptyAnswer({
                  initial: cleanedAnswer,
                  retrySameModel: async () => {
                    const retry = await chatCompletion(
                      streamModelConfig,
                      [
                        ...payloadMessages,
                        { role: "user" as const, content: EMPTY_ANSWER_RETRY_INSTRUCTION },
                      ],
                      completionOptions
                    );
                    return stripInventedToolCalls(stripReasoningTags(retry.content || ""));
                  },
                  primaryConfig: streamModelConfig,
                  isAbort: () => requestAborted(),
                  fallbackModels: emptyFallbackConfigs.map((config) => ({
                    config,
                    run: async () => {
                      const fallback = await chatCompletion(
                        config,
                        [
                          ...payloadMessages,
                          { role: "user" as const, content: EMPTY_ANSWER_RETRY_INSTRUCTION },
                        ],
                        completionOptions
                      );
                      return stripInventedToolCalls(
                        stripReasoningTags(fallback.content || "")
                      );
                    },
                  })),
                  onStageError: (stage, err) =>
                    console.error(`[chat streaming empty-answer ${stage}]`, err),
                });
                if (resolved.fallbackAttempted) modelFallbackChainSpent = true;
                if (resolved.usedFallback && resolved.fallbackIndex !== null) {
                  streamModelConfig = emptyFallbackConfigs[resolved.fallbackIndex];
                  modelFallback = true;
                }
                cleanedAnswer = resolved.answer || EMPTY_ANSWER_NAMED_FAILURE;
              }
              assistantContent = sanitizeText(cleanedAnswer || queuedBuildStateMessage || EMPTY_ANSWER_NAMED_FAILURE);
            }

            assistantContent = sanitizeText(assistantContent);

            // Trava de evidência de execução (Fatia 2): afirmar ação sem
            // ferramenta executada neste turno é simulação — bloqueia
            // ANTES de emitir e registra no trace do turno.
            const executedEvidence = executedEvidenceLabels({
              github: toolRunRes.github,
              vercel: toolRunRes.vercel,
              generic: toolRunRes.generic,
              buildExecuted: Boolean(buildResult?.executed || queuedBuildStateMessage),
              autoMission: Boolean(autoMissionNotice),
            });
            const simulationDecision = decideSimulation({
              assistantText: assistantContent,
              executedEvidence,
            });
            if (simulationDecision.blocked) {
              assistantContent = simulationDecision.correction;
              emit("reasoning_step", {
                id: "step-simulation-guard",
                index: 99,
                text: sanitizeText(simulationBlockedStep(simulationDecision.claims)),
              });
              if (activeConversationId) {
                try {
                  await emitObservation({
                    conversationId: activeConversationId,
                    tool: "simulation_guard",
                    ok: false,
                    outputOrError: `Afirmação bloqueada (${simulationDecision.claims.join(", ")}) sem ferramenta executada no turno.`,
                    source: "chat_guardrail",
                  });
                } catch {
                  /* eventos são best-effort */
                }
              }
            }
            const turnTrace = buildTurnTrace({
              manifestVersion: capabilityManifest.version,
              executedEvidence,
              decision: simulationDecision,
              // Quem respondeu de fato (contingência inclusive) fica
              // gravado no trace — fallback visível também no reload.
              modelIdentity: {
                provider: streamModelConfig.provider,
                answeredModel: streamModelConfig.model,
                usedFallback: modelFallback,
                primaryProvider: effectiveModelConfig!.provider,
                primaryModel: effectiveModelConfig!.model,
              },
            });

            if (requestAborted()) return;

            // Emissão única, depois das travas: o que sai é o que vale.
            {
              const words = assistantContent.split(" ");
              let chunk = "";
              for (let i = 0; i < words.length; i++) {
                chunk += (i === 0 ? "" : " ") + words[i];
                if (chunk.length >= 20 || i === words.length - 1) {
                  emit("content_delta", { text: chunk });
                  chunk = "";
                }
              }
            }

            const suggestedPlan = isExplicitMissionRequest(lastUserText)
              ? extractSuggestedPlan(assistantContent)
              : null;
            const suggestedConnectors = detectSuggestedConnectors({
              lastUserText,
              assistantText: assistantContent,
              githubConnected: connectorSnap.githubConnected,
              vercelConnected: connectorSnap.vercelConnected,
            });

            const baseFollowUps = buildFollowUps({
              lastUserText,
              assistantText: assistantContent,
              tools: [
                toolRunRes.github.executed && toolRunRes.github.trace
                  ? {
                      provider: "github",
                      capability: toolRunRes.github.capability,
                      status: toolRunRes.github.trace.status,
                      outputSnippet: safeTraceOutput(toolRunRes.github.trace.output),
                    }
                  : null,
                toolRunRes.vercel.executed && toolRunRes.vercel.trace
                  ? {
                      provider: "vercel",
                      capability: toolRunRes.vercel.capability,
                      status: toolRunRes.vercel.trace.status,
                      outputSnippet: safeTraceOutput(toolRunRes.vercel.trace.output),
                    }
                  : null,
              ].filter(Boolean) as Array<{
                provider: string;
                capability?: string;
                status?: string;
                outputSnippet?: string;
              }>,
            });

            const suggestedFollowUps = [
              ...(toolRunRes.suggestedFollowUps || []),
              ...baseFollowUps,
            ].filter((f, idx, self) => idx === self.findIndex((x) => x.prompt === f.prompt));

            const toolTraces = [];
            if (toolRunRes.github.trace) toolTraces.push(toolRunRes.github.trace);
            if (toolRunRes.vercel.trace) toolTraces.push(toolRunRes.vercel.trace);

            // H3 — sanitização central do trace antes de sair no SSE.
            const trace = {
              ...(toolTraces.length > 0
                ? {
                    toolCalls: sanitizeValue(toolTraces, {
                      extraSensitiveKeys: ["value"],
                    }),
                  }
                : {}),
              turn: turnTrace,
            };

            const steps: Array<
              | { type: "reasoning"; reasoning: { id: string; index: number; text: string } }
              | { type: "tool_call"; toolCall: Record<string, unknown> }
            > = finalReasoningSteps.map((step) => ({
              type: "reasoning" as const,
              reasoning: step,
            }));

            if (toolRunRes.github.executed && toolRunRes.github.trace) {
              steps.push({
                type: "tool_call" as const,
                toolCall: {
                  id: toolRunRes.github.trace.id,
                  provider: "github",
                  capability: toolRunRes.github.trace.capability,
                  status: toolRunRes.github.trace.status,
                  summaryInput:
                    typeof toolRunRes.github.trace.input === "string"
                      ? safeTraceOutput(toolRunRes.github.trace.input)
                      : JSON.stringify(safeTraceInput(toolRunRes.github.trace.input)),
                  summaryOutput: safeTraceOutput(toolRunRes.github.trace.output).slice(0, 300),
                  fullInput: safeTraceInput(toolRunRes.github.trace.input),
                  fullOutput: safeTraceOutput(toolRunRes.github.trace.output),
                  durationMs: toolRunRes.github.trace.durationMs,
                },
              });
            }

            if (toolRunRes.vercel.executed && toolRunRes.vercel.trace) {
              steps.push({
                type: "tool_call" as const,
                toolCall: {
                  id: toolRunRes.vercel.trace.id,
                  provider: "vercel",
                  capability: toolRunRes.vercel.trace.capability,
                  status: toolRunRes.vercel.trace.status,
                  summaryInput:
                    typeof toolRunRes.vercel.trace.input === "string"
                      ? safeTraceOutput(toolRunRes.vercel.trace.input)
                      : JSON.stringify(safeTraceInput(toolRunRes.vercel.trace.input)),
                  summaryOutput: safeTraceOutput(toolRunRes.vercel.trace.output).slice(0, 300),
                  fullInput: safeTraceInput(toolRunRes.vercel.trace.input),
                  fullOutput: safeTraceOutput(toolRunRes.vercel.trace.output),
                  durationMs: toolRunRes.vercel.trace.durationMs,
                },
              });
            }

            let updatedGuestSession = user.guestSession;
            if (user.isGuest && user.guestSession) {
              const updated = await incrementGuestMessageCount(user.guestSession.id);
              if (updated) {
                updatedGuestSession = updated;
              }
            } else {
              await incrementUsageCounter(db, user.id, isTargetModelPremium);
            }

            // Stop durante a contagem de uso: não persiste resposta
            // depois do abort quando ele é detectável.
            if (requestAborted()) return;
            await persistMessagePair(
              db,
              activeConversationId,
              lastUserText,
              assistantContent,
              { steps: steps.length > 0 ? steps : undefined, trace },
              turnClientId
            );
            await emitConnectorToolEvents(activeConversationId, toolRunRes);

            emit("done", {
              full: assistantContent,
              provider: streamModelConfig.provider,
              model: streamModelConfig.model,
              modelFallback,
              primaryProvider: effectiveModelConfig!.provider,
              primaryModel: effectiveModelConfig!.model,
              guestSession: updatedGuestSession,
              conversationId: activeConversationId,
              bot: activeBot ? toBotSummary(activeBot) : null,
              suggestedPlan: suggestedPlan
                ? { stepTitles: suggestedPlan.stepTitles }
                : null,
              suggestedConnectors,
              suggestedFollowUps,
              missionId,
              connectors: {
                github: connectorSnap.githubConnected,
                vercel: connectorSnap.vercelConnected,
              },
              steps: steps.length > 0 ? steps : undefined,
              trace,
            });
          } catch (err) {
            if (requestAborted()) return;
            // H3 — erro para o cliente sem stack/segredo, com ref de correlação.
            const safeError = sanitizeErrorForClient(err, {
              fallback: "Erro no streaming de resposta",
            });
            console.error("[api/chat] stream error", { ref: safeError.ref, error: sanitizeError(err) });
            emit("error", { error: safeError.error, ref: safeError.ref });
          } finally {
            clearInterval(heartbeat);
            controller.close();
          }
        },
      });

      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        },
      });
    }

    // Non-streamed JSON handling
    const toolRunRes = await runConnectedConnectorTools({
      userId: user.id,
      userText: lastUserText,
      missionId,
      conversationId: activeConversationId,
      snapshot: connectorSnap,
      allowedTools: activeBotTools,
    });

    const payloadMessages: ModelMessage[] = [
      { role: "system", content: systemPromptWithAnalysis },
      ...modelHistory.map((m) => ({
        role: m.role,
        content: m.content,
      })),
    ];

    for (const contextBlock of toolRunRes.contextBlocks) {
      payloadMessages.push({
        role: "system",
        content: contextBlock,
      });
    }

    if (VISION_CAPABLE_PROVIDERS.includes(effectiveModelConfig.provider) && validatedArtifacts.length > 0) {
      const imageParts = await buildImageParts(validatedArtifacts);

      if (imageParts.length > 0 && payloadMessages.length > 0) {
        const lastIdx = payloadMessages.length - 1;
        const existingContent =
          typeof payloadMessages[lastIdx].content === "string"
            ? (payloadMessages[lastIdx].content as string)
            : "";
        payloadMessages[lastIdx] = {
          role: payloadMessages[lastIdx].role,
          content: [{ type: "text", text: existingContent }, ...imageParts],
        };
      }
    }

    let result;
    // Como no stream: flag só com sucesso da contingência; guarda da
    // cadeia gasta no turno é separada.
    let modelFallback = false;
    let modelFallbackChainSpent = false;
    // Config que de fato produziu `result` (retry de vazio é no MESMO
    // modelo que devolveu vazio, inclusive se ele já era o fallback).
    let resultModelConfig = effectiveModelConfig;

    // Mesma política do stream: cadeia de contingência (até 3
    // candidatos; transitório OU rota primária mal configurada);
    // esgotou, falha nomeada única como resposta do turno — nunca
    // 500 genérico repetido.
    const nonStreamFallbackConfigs = autoFallbackEnabled
      ? pickFallbackConfigs(effectiveModelConfig)
      : [];
    const nonStreamAttempt = await attemptWithModelFallback({
      primary: () => chatCompletion(effectiveModelConfig, payloadMessages, completionOptions),
      primaryConfig: effectiveModelConfig,
      fallbacks: nonStreamFallbackConfigs.map((config) => ({
        config,
        run: async () => {
          if (
            VISION_CAPABLE_PROVIDERS.includes(config.provider) &&
            validatedArtifacts.length > 0
          ) {
            const imageParts = await buildImageParts(validatedArtifacts);
            if (imageParts.length > 0 && payloadMessages.length > 0) {
              const lastIdx = payloadMessages.length - 1;
              const existingContent =
                typeof payloadMessages[lastIdx].content === "string"
                  ? (payloadMessages[lastIdx].content as string)
                  : Array.isArray(payloadMessages[lastIdx].content)
                    ? (payloadMessages[lastIdx].content as MultimodalContentPart[]).find(
                        (part) => part.type === "text"
                      )?.text || ""
                    : "";
              payloadMessages[lastIdx] = {
                role: payloadMessages[lastIdx].role,
                content: [{ type: "text", text: existingContent }, ...imageParts],
              };
            }
          }
          return chatCompletion(config, payloadMessages, completionOptions);
        },
      })),
      shouldFallback: shouldAttemptModelFallback,
      isAbort: () => req.signal?.aborted === true,
      onFallback: (err, index) => {
        console.warn(
          "[chat] Provedor primário indisponível, fallback para",
          nonStreamFallbackConfigs[index]?.model,
          "-",
          sanitizeError(err)
        );
      },
    });
    if (!nonStreamAttempt.ok || nonStreamAttempt.usedFallback) {
      modelFallbackChainSpent = true;
    }
    if (
      nonStreamAttempt.ok &&
      nonStreamAttempt.usedFallback &&
      nonStreamAttempt.fallbackIndex !== null
    ) {
      resultModelConfig = nonStreamFallbackConfigs[nonStreamAttempt.fallbackIndex];
      modelFallback = true;
    }
    if (nonStreamAttempt.ok) {
      result = nonStreamAttempt.value;
    } else {
      console.error(
        "[chat] modelo esgotou primária/contingência:",
        sanitizeError(nonStreamAttempt.error)
      );
      if (missionId) {
        await recordModelError({
          missionId,
          userId: user.id,
          error: sanitizeError(nonStreamAttempt.error, "erro no modelo"),
        }).catch(() => undefined);
      }
      result = {
        provider: resultModelConfig.provider,
        model: resultModelConfig.model,
        content: isModelLimitError(nonStreamAttempt.error)
          ? providerLimitChatMessage(nonStreamAttempt.error)
          : MODEL_FAILURE_NAMED_MESSAGE,
        toolProposal: null,
        latencyMs: 0,
      };
    }

    const readArtifactIds = validatedArtifacts.map((a) => a.id);

    const rawOutput = result.content || "";
    let extractedReasoningSteps: Array<{ id: string; index: number; text: string }> = [];

    if (rawOutput.includes("<raciocinio>")) {
      const match = rawOutput.match(/<raciocinio>([\s\S]*?)<\/raciocinio>/);
      if (match && match[1]) {
        const lines = match[1].split("\n").map((l) => l.trim()).filter(Boolean);
        extractedReasoningSteps = lines.map((l, idx) => ({
          id: `step-${idx + 1}`,
          index: idx + 1,
          text: l,
        }));
      }
    }

    let cleanedNonStreamAnswer = stripReasoningTags(rawOutput);
    if (!cleanedNonStreamAnswer && !queuedBuildStateMessage && validatedArtifacts.length === 0) {
      // Vazio não-stream (Fatia E): retry no mesmo modelo, cadeia de
      // contingência, só então a falha nomeada abaixo.
      const emptyFallbackConfigs =
        autoFallbackEnabled && !modelFallbackChainSpent
          ? pickFallbackConfigs(resultModelConfig)
          : [];
      const resolved = await resolveEmptyAnswer({
        initial: cleanedNonStreamAnswer,
        retrySameModel: async () => {
          const retry = await chatCompletion(
            resultModelConfig,
            [
              ...payloadMessages,
              { role: "user" as const, content: EMPTY_ANSWER_RETRY_INSTRUCTION },
            ],
            completionOptions
          );
          return stripReasoningTags(retry.content || "");
        },
        primaryConfig: resultModelConfig,
        isAbort: () => req.signal?.aborted === true,
        fallbackModels: emptyFallbackConfigs.map((config) => ({
          config,
          run: async () => {
            const fallback = await chatCompletion(
              config,
              [
                ...payloadMessages,
                { role: "user" as const, content: EMPTY_ANSWER_RETRY_INSTRUCTION },
              ],
              completionOptions
            );
            return stripReasoningTags(fallback.content || "");
          },
        })),
        onStageError: (stage, err) =>
          console.error(`[chat empty-answer ${stage}]`, err),
      });
      if (resolved.fallbackAttempted) modelFallbackChainSpent = true;
      if (resolved.usedFallback && resolved.fallbackIndex !== null) {
        modelFallback = true;
        resultModelConfig = emptyFallbackConfigs[resolved.fallbackIndex];
      }
      cleanedNonStreamAnswer = resolved.answer;
    }

    let assistantContent = sanitizeText(
      stripInventedToolCalls(cleanedNonStreamAnswer) ||
        (validatedArtifacts.length > 0
          ? `Recebi o arquivo anexado (${validatedArtifacts.map((a) => a.name).join(", ")}). Não consegui gerar um resumo completo agora — tente de novo em instantes.`
          : queuedBuildStateMessage || EMPTY_ANSWER_NAMED_FAILURE)
    );

    // Trava anti-invenção (mesma guarda do caminho stream).
    const evidenceDecision = decideEvidence({
      userText: lastUserText,
      connectors: connectorSnap.connectors,
      executedTools: [
        { provider: "github", capability: toolRunRes.github.capability, executed: toolRunRes.github.executed },
        { provider: "vercel", capability: toolRunRes.vercel.capability, executed: toolRunRes.vercel.executed },
        ...(toolRunRes.generic
          ? [{ provider: toolRunRes.generic.provider ?? "generic", capability: toolRunRes.generic.capability, executed: toolRunRes.generic.executed } as ExecutedTool]
          : []),
      ],
      artifactsCount: validatedArtifacts.length,
      githubConnected: connectorSnap.githubConnected,
    });
    if (!evidenceDecision.allowed) assistantContent = evidenceDecision.refusal;
    // Anti-simulação (mesma guarda do caminho stream).
    if (detectAvatarRequestWithoutChoice(lastUserText)) {
      assistantContent = buildAvatarOptionsReply();
    }
    const executedEvidence = executedEvidenceLabels({
      github: toolRunRes.github,
      vercel: toolRunRes.vercel,
      generic: toolRunRes.generic,
      buildExecuted: Boolean(buildResult?.executed || queuedBuildStateMessage),
      autoMission: Boolean(autoMissionNotice),
    });
    const simulationDecision = decideSimulation({
      assistantText: assistantContent,
      executedEvidence,
    });
    if (simulationDecision.blocked) {
      assistantContent = simulationDecision.correction;
      if (activeConversationId) {
        try {
          await emitObservation({
            conversationId: activeConversationId,
            tool: "simulation_guard",
            ok: false,
            outputOrError: `Afirmação bloqueada (${simulationDecision.claims.join(", ")}) sem ferramenta executada no turno.`,
            source: "chat_guardrail",
          });
        } catch {
          /* eventos são best-effort */
        }
      }
    }
    const turnTrace = buildTurnTrace({
      manifestVersion: capabilityManifest.version,
      executedEvidence,
      decision: simulationDecision,
      modelIdentity: {
        provider: resultModelConfig.provider,
        answeredModel: resultModelConfig.model,
        usedFallback: modelFallback,
        primaryProvider: effectiveModelConfig.provider,
        primaryModel: effectiveModelConfig.model,
      },
    });

    const suggestedPlan = isExplicitMissionRequest(lastUserText)
      ? extractSuggestedPlan(assistantContent)
      : null;
    const suggestedConnectors = detectSuggestedConnectors({
      lastUserText,
      assistantText: assistantContent,
      githubConnected: connectorSnap.githubConnected,
      vercelConnected: connectorSnap.vercelConnected,
    });

    const baseFollowUps = buildFollowUps({
      lastUserText,
      assistantText: assistantContent,
      tools: [
        toolRunRes.github.executed && toolRunRes.github.trace
          ? {
              provider: "github",
              capability: toolRunRes.github.capability,
              status: toolRunRes.github.trace.status,
              outputSnippet: safeTraceOutput(toolRunRes.github.trace.output),
            }
          : null,
        toolRunRes.vercel.executed && toolRunRes.vercel.trace
          ? {
              provider: "vercel",
              capability: toolRunRes.vercel.capability,
              status: toolRunRes.vercel.trace.status,
              outputSnippet: safeTraceOutput(toolRunRes.vercel.trace.output),
            }
          : null,
      ].filter(Boolean) as Array<{
        provider: string;
        capability?: string;
        status?: string;
        outputSnippet?: string;
      }>,
    });

    const suggestedFollowUps = [
      ...(toolRunRes.suggestedFollowUps || []),
      ...baseFollowUps,
    ].filter((f, idx, self) => idx === self.findIndex((x) => x.prompt === f.prompt));

    const toolTraces = [];
    if (toolRunRes.github.trace) toolTraces.push(toolRunRes.github.trace);
    if (toolRunRes.vercel.trace) toolTraces.push(toolRunRes.vercel.trace);

    // H3 — sanitização central do trace antes de sair no SSE.
    const trace = {
      ...(toolTraces.length > 0
        ? {
            toolCalls: sanitizeValue(toolTraces, {
              extraSensitiveKeys: ["value"],
            }),
          }
        : {}),
      turn: turnTrace,
    };

    const activeReasoningSteps = (
      extractedReasoningSteps.length > 0 ? extractedReasoningSteps : reasoningSteps
    ).map((step) => ({ ...step, text: sanitizeText(step.text) }));
    if (simulationDecision.blocked) {
      activeReasoningSteps.push({
        id: "step-simulation-guard",
        index: activeReasoningSteps.length + 1,
        text: sanitizeText(simulationBlockedStep(simulationDecision.claims)),
      });
    }

    const steps: Array<
      | { type: "reasoning"; reasoning: { id: string; index: number; text: string } }
      | { type: "tool_call"; toolCall: Record<string, unknown> }
    > = activeReasoningSteps.map((step) => ({
      type: "reasoning" as const,
      reasoning: step,
    }));

    if (toolRunRes.github.executed && toolRunRes.github.trace) {
      steps.push({
        type: "tool_call" as const,
        toolCall: {
          id: toolRunRes.github.trace.id,
          provider: "github",
          capability: toolRunRes.github.trace.capability,
          status: toolRunRes.github.trace.status,
          summaryInput:
            typeof toolRunRes.github.trace.input === "string"
              ? safeTraceOutput(toolRunRes.github.trace.input)
              : JSON.stringify(safeTraceInput(toolRunRes.github.trace.input)),
          summaryOutput: safeTraceOutput(toolRunRes.github.trace.output).slice(0, 300),
          fullInput: safeTraceInput(toolRunRes.github.trace.input),
          fullOutput: safeTraceOutput(toolRunRes.github.trace.output),
          durationMs: toolRunRes.github.trace.durationMs,
        },
      });
    }

    if (toolRunRes.vercel.executed && toolRunRes.vercel.trace) {
      steps.push({
        type: "tool_call" as const,
        toolCall: {
          id: toolRunRes.vercel.trace.id,
          provider: "vercel",
          capability: toolRunRes.vercel.trace.capability,
          status: toolRunRes.vercel.trace.status,
          summaryInput:
            typeof toolRunRes.vercel.trace.input === "string"
              ? safeTraceOutput(toolRunRes.vercel.trace.input)
              : JSON.stringify(safeTraceInput(toolRunRes.vercel.trace.input)),
          summaryOutput: safeTraceOutput(toolRunRes.vercel.trace.output).slice(0, 300),
          fullInput: safeTraceInput(toolRunRes.vercel.trace.input),
          fullOutput: safeTraceOutput(toolRunRes.vercel.trace.output),
          durationMs: toolRunRes.vercel.trace.durationMs,
        },
      });
    }

    let updatedGuestSession = user.guestSession;
    if (user.isGuest && user.guestSession) {
      const updated = await incrementGuestMessageCount(user.guestSession.id);
      if (updated) {
        updatedGuestSession = updated;
      }
    } else {
      await incrementUsageCounter(db, user.id, isTargetModelPremium);
    }

    if (req.signal?.aborted === true) {
      return NextResponse.json(
        { error: "Envio cancelado antes da resposta ser gravada." },
        { status: 499 }
      );
    }
    await persistMessagePair(
      db,
      activeConversationId,
      lastUserText,
      assistantContent,
      { steps: steps.length > 0 ? steps : undefined, trace },
      turnClientId
    );
    await emitConnectorToolEvents(activeConversationId, toolRunRes);

    return NextResponse.json({
      message: { role: "assistant", content: assistantContent },
      readArtifacts: readArtifactIds,
      modelConfigured: true,
      provider: resultModelConfig.provider,
      model: resultModelConfig.model,
      modelFallback,
      primaryProvider: effectiveModelConfig.provider,
      primaryModel: effectiveModelConfig.model,
      guestSession: updatedGuestSession,
      conversationId: activeConversationId,
      bot: activeBot ? toBotSummary(activeBot) : null,
      suggestedPlan: suggestedPlan
        ? { stepTitles: suggestedPlan.stepTitles }
        : null,
      suggestedConnectors,
      suggestedFollowUps,
      missionId,
      connectors: {
        github: connectorSnap.githubConnected,
        vercel: connectorSnap.vercelConnected,
      },
      steps: steps.length > 0 ? steps : undefined,
      trace,
    });
  } catch (e) {
    console.error("[chat POST]", e);
    const detail = e instanceof Error ? e.message : "erro desconhecido";
    return NextResponse.json(
      {
        error: "Não foi possível processar a mensagem no momento.",
        detail: process.env.NODE_ENV === "development" ? detail : undefined,
      },
      { status: 500 }
    );
  }
}
