"use client";

import { FormEvent, useCallback, useEffect, useLayoutEffect, useRef, useState, KeyboardEvent, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Header } from "@/components/Header";
import { ChatHistoryDrawer } from "@/components/ChatHistoryDrawer";
import { ToastContainer, ToastMessage, ToastType } from "@/components/Toast";
import { ConfirmDialog, SkeletonList } from "@/components/ui/foundation";
import { AnimatedCount } from "@/components/chat/AnimatedCount";
import { messageEntranceDelayMs } from "@/lib/chat/animatedCount";
import { LongInputModal, type ArtifactRef } from "@/components/LongInputModal";
import { MissionWorkspaceBar } from "@/components/MissionWorkspaceBar";
import { AgentComputerPanel } from "@/components/AgentComputerPanel";
import { ComputerInterventionCard } from "@/components/ComputerInterventionCard";
import { SecureCredentialCard } from "@/components/SecureCredentialCard";
import { ComposerModelSelector } from "@/components/chat/ComposerModelSelector";
import {
  DEFAULT_EFFORT,
  isEffortLevel,
  type EffortLevel,
} from "@/lib/chat/effort";
import type { ChatModelCatalogResponse } from "@/lib/chat/modelOptions";
import { BotSelector } from "@/components/chat/BotSelector";
import { BotAvatar } from "@/components/bots/BotAvatar";
import type { BotListItem } from "@/lib/bots/client";
import { ChatAttachMenu } from "@/components/ChatAttachMenu";
import { ConnectorsSheet } from "@/components/ConnectorsSheet";
import { ConnectorActionCard, type SuggestedConnector } from "@/components/ConnectorActionCard";
import {
  ApprovalReviewSheet,
  useApprovalReview,
  type GateResolution,
} from "@/components/ApprovalReview";
import { PendingApprovalBar } from "@/components/PendingApprovalBar";
import {
  parseWriteGateDetail,
  type WriteGateDetail,
} from "@/lib/connectors/gateDetailView";
import { ImageAnnotatorModal } from "@/components/ImageAnnotatorModal";
import { StructuredMessage, type StructuredStep } from "@/components/chat/StructuredMessage";
import { MessageActions } from "@/components/chat/MessageActions";
import { FollowUpChips, type FollowUpChip } from "@/components/chat/FollowUpChips";
import { redactSecrets } from "@/lib/security/credentials";
import type { ToolCallItem } from "@/components/chat/ActionCards";
import { formatFileSize } from "@/lib/artifacts";
import { MessageArtifacts } from "@/components/chat/visual/MessageArtifacts";
import {
  isNearBottom,
  saveChatScrollPosition,
  loadChatScrollPosition,
} from "@/lib/chat/chatScroll";
import { PersonaAvatar } from "@/components/personalization/PersonaAvatar";
import { pickAgentReaction } from "@/lib/chat/agentReaction";
import { resolvePersonaAvatarId, type PersonaAvatarId } from "@/lib/preferences/personalization";
import { announceAgentAvatar } from "@/lib/preferences/useAgentAvatar";
import { USER_IDENTITY_EVENT, type UserIdentityChange } from "@/lib/auth/identity";
import { writeAppearancePrefs } from "@/lib/appearance";
import { WelcomeHero } from "@/components/chat/WelcomeHero";
import { SendMessageButton } from "@/components/SendMessageButton";
import {
  ComposerLiveButton,
  ComposerLiveError,
  ComposerLivePanel,
  ComposerMicButton,
  useLiveState,
} from "@/components/chat/ComposerVoiceButtons";
import { FloatingAgentPresence } from "@/components/chat/FloatingAgentPresence";
import { SubagentActivity } from "@/components/chat/SubagentActivity";
import {
  BrowserSessionCard,
  useBrowserSessionPresence,
} from "@/components/chat/BrowserSessionCard";
import {
  deriveFloatingPresence,
  hasExecutingBrowserTool,
} from "@/lib/chat/floatingPresence";
import { createMissionIntake } from "@/lib/missions/intakeClient";
import {
  listInstalledModels,
  getSelectedLocalModel,
  setSelectedLocalModel,
  runLocalChatCompletion,
  stopLocalChatCompletion,
  type InstalledModel,
} from "@/lib/models/localModelManager";
import { filterGatesForContext, normalizeToolCallGate } from "@/lib/chat/gateStatus";
import { dispatchAppNotification } from "@/lib/notifications/notifyService";
import { applyMessageView, type MessageViewMode } from "@/lib/chat/messageView";
import { humanizeActivityText } from "@/lib/chat/humanizeActivity";
import { deriveAgentActivity } from "@/lib/chat/activityState";
import { providerDisplayName } from "@/lib/chat/toolLogos";
import { resolveBotDeepLinkConversation } from "@/lib/chat/botDeepLink";
import {
  appendReasoningStep,
  mergeDoneSteps,
  normalizeLoadedSteps,
  normalizeLoadedTrace,
  upsertToolResult,
} from "@/lib/chat/turnTimeline";
import {
  captureQueuedContext,
  COMPOSER_QUEUE_MAX,
  COMPOSER_QUEUE_STORAGE_KEY,
  enqueueComposerMessage,
  nextQueuedAfterTurn,
  parsePersistedComposerQueue,
  queuedMessageLabel,
  serializeComposerQueue,
} from "@/lib/chat/composerQueue";
import { decideStreamEnd } from "@/lib/chat/streamEnd";
import { EMPTY_DONE_NAMED_MESSAGE } from "@/lib/chat/emptyAnswer";
import {
  canDispatchQueuedNow,
  claimServerQueueItem,
  deleteServerQueueItem,
  fetchServerQueue,
  mergeServerQueueItems,
  isTurnExecuting,
  postChatStop,
  postServerQueueItem,
  prePersistUserMessage,
  queueHeldNote,
  QUEUE_CLAIM_FAILED_MESSAGE,
  QUEUE_CLAIM_TAKEN_MESSAGE,
  QUEUE_TAB_FALLBACK_LABEL,
  QUEUE_TAB_FALLBACK_TOAST,
  shouldDispatchQueuedOnRunTransition,
  stopMessageToAppend,
  stopOutcomeMessage,
  type QueuePersistence,
} from "@/lib/chat/serverQueue";
import {
  announceGateChanged,
  usePendingGate,
} from "@/components/chat/usePendingGate";
import { deriveComputerPresence } from "@/lib/computer/sessionPhase";
import { isStopAbort } from "@/lib/chat/stopAbort";

type PendingWriteGate = {
  id: string;
  provider: string;
  capability: string;
  target: string;
  summary: string;
  contentPreview?: string | null;
  status?: string;
  missionId?: string | null;
  createdAt?: string;
  expiresAt?: string | null;
  detail?: WriteGateDetail | null;
};

function parseGatePendingFromOutput(
  output: string | undefined | null,
  providerFallback = "github"
): PendingWriteGate | null {
  if (!output || !output.includes("GATE_PENDING")) return null;
  const idMatch = output.match(
    /gate_id:\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
  );
  if (!idMatch?.[1]) return null;
  const providerMatch = output.match(/provider:\s*(.+)/i)?.[1]?.trim();
  const provider = providerMatch ?? providerFallback;
  const capability = output.match(/capability:\s*(.+)/i)?.[1]?.trim() ?? "write";
  const target = output.match(/target:\s*(.+)/i)?.[1]?.trim() ?? "";
  const summary =
    output.match(/summary:\s*(.+)/i)?.[1]?.trim() ?? "Escrita pendente de aprovação";
  return {
    id: idMatch[1],
    provider,
    capability,
    target,
    summary,
    contentPreview: null,
    status: "pending",
  };
}

type Message = {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: string;
  artifacts?: ArtifactRef[];
  steps?: StructuredStep[];
  trace?: { toolCalls?: ToolCallItem[] };
  isEdited?: boolean;
  localModelBadge?: string;
};

type QuickSendContext = {
  missionId?: string;
  conversationId?: string;
  projectId?: string;
  /** Histórico da conversa destino (ex.: retomada), evita estado obsoleto. */
  history?: Message[];
};

type QueuedMessage = {
  /** clientId local (idempotência na fila do servidor). */
  id: string;
  text: string;
  artifacts?: ArtifactRef[];
  context?: QuickSendContext;
  /** Id do item no servidor, quando a fila confirmou a gravação. */
  serverId?: string;
  /** "server" = gravada no servidor; "tab" = fallback só nesta aba. */
  persisted?: QueuePersistence;
};

type MissionListItem = {
  id: string;
  objective: string;
  status: string;
  isPinned?: boolean;
  projectId?: string | null;
  shareToken?: string | null;
};

type ConversationListItem = {
  id: string;
  title: string;
  isPinned: boolean;
  projectId?: string | null;
  projectName?: string | null;
  shareToken?: string | null;
  /** Bot que conduz a conversa (null/ausente = agente principal). */
  botId?: string | null;
  botName?: string | null;
  botAvatar?: string | null;
  waitingLogin?: boolean;
  createdAt?: string;
  updatedAt?: string;
};

type ProjectItem = { id: string; name: string };

type SuggestedPlan = { stepTitles: string[] };

function ChatPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [userEmail, setUserEmail] = useState("");
  const [userName, setUserName] = useState<string | null>(null);
  const [userAvatarUrl, setUserAvatarUrl] = useState<string | null>(null);
  const [isGuest, setIsGuest] = useState(false);
  const [guestMessagesRemaining, setGuestMessagesRemaining] = useState<number | null>(null);
  const [guestSecondsRemaining, setGuestSecondsRemaining] = useState<number | null>(null);
  const [guestLimitReached, setGuestLimitReached] = useState(false);
  // Nome do agente principal vem de /api/agent (persona ativa); sem
  // nome fixo no cliente — antes do carregar, a tela usa "Plutão".
  const [agentName, setAgentName] = useState("");
  const [agentAvatar, setAgentAvatar] = useState<PersonaAvatarId>("nix");
  const [agentPersonaId, setAgentPersonaId] = useState<string | null>(null);
  // Foto/nome trocados no perfil refletem no chat sem recarregar.
  useEffect(() => {
    const onIdentity = (event: Event) => {
      const detail = (event as CustomEvent<UserIdentityChange>).detail;
      if (!detail) return;
      setUserName(detail.name);
      setUserAvatarUrl(detail.avatarUrl);
    };
    window.addEventListener(USER_IDENTITY_EVENT, onIdentity);
    return () => window.removeEventListener(USER_IDENTITY_EVENT, onIdentity);
  }, []);
  const [agentIdentity, setAgentIdentity] = useState("operador do Plutão OS, assistente pessoal do usuário");
  // Bots personalizados. selectedBotId null = agente principal.
  const [bots, setBots] = useState<BotListItem[]>([]);
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null);
  const selectedBotIdRef = useRef<string | null>(null);
  selectedBotIdRef.current = selectedBotId;
  const serverConversationsRef = useRef<ConversationListItem[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  // Chat v2 — modo de visualização por mensagem (só apresentação local;
  // o conteúdo salvo nunca muda). Ex.: "plain", "short", "no-markdown".
  const [messageViews, setMessageViews] = useState<Record<string, MessageViewMode>>({});
  const [inputMessage, setInputMessage] = useState("");
  const [pendingArtifacts, setPendingArtifacts] = useState<ArtifactRef[]>([]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesScrollRef = useRef<HTMLDivElement>(null);
  const userNearBottomRef = useRef(true);
  // Navegação: restauração de posição por conversa + indicador de novas mensagens
  const scrollRestoreRef = useRef<{ conversationId: string; top: number } | null>(null);
  const activeConversationIdRef = useRef<string | null>(null);
  const lastScrollSaveRef = useRef(0);
  const prevMessagesCountRef = useRef(0);
  const [newMessagesBelow, setNewMessagesBelow] = useState(0);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isClearModalOpen, setIsClearModalOpen] = useState(false);
  const [isLongInputModalOpen, setIsLongInputModalOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [activeMissionId, setActiveMissionId] = useState<string | null>(null);
  const [recentMissions, setRecentMissions] = useState<MissionListItem[]>([]);
  const [serverConversations, setServerConversations] = useState<ConversationListItem[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [projectsList, setProjectsList] = useState<ProjectItem[]>([]);
  const [suggestedPlan, setSuggestedPlan] = useState<SuggestedPlan | null>(null);
  const [suggestedConnectors, setSuggestedConnectors] = useState<SuggestedConnector[]>([]);
  const [suggestedFollowUps, setSuggestedFollowUps] = useState<FollowUpChip[]>([]);
  const [pendingGates, setPendingGates] = useState<PendingWriteGate[]>([]);
  // Revisão de aprovação: barra acima do campo é a única entrada; o
  // card detalhado só aparece na folha depois do Analisar (2026-12-14).
  const approvalReview = useApprovalReview(pendingGates);
  // Presença flutuante + card do navegador: estados reais (Live,
  // sessão do navegador desta conversa) lidos das fontes existentes.
  const liveState = useLiveState();
  const browserPresence = useBrowserSessionPresence(
    activeConversationId,
    !isGuest && Boolean(activeConversationId)
  );
  // Presença única (Fatia D): gate/run por identidade alimenta o
  // avatar — "esperando seu login" vence "No navegador" genérico.
  const {
    dto: pendingGateDto,
    loaded: pendingGateLoaded,
    refresh: refreshPendingGate,
  } = usePendingGate(
    activeConversationId,
    selectedBotId,
    !isGuest && Boolean(activeConversationId)
  );
  // Latch pós-stop + presença derivada para guard da fila/compositor:
  // run parado aqui não volta a "executando" por poll velho, e run
  // "running" fantasma pós-cancelamento não enfileira/segura fila.
  const [stoppedRunId, setStoppedRunId] = useState<string | null>(null);
  const pendingGateExtra = pendingGateDto as
    | (typeof pendingGateDto & {
        source?: "conversation" | "bot" | null;
        hasStepAfterGateClose?: boolean | null;
      })
    | null;
  const runLatchedStopped = Boolean(
    pendingGateDto?.run?.id && pendingGateDto.run.id === stoppedRunId
  );
  const runPresence = deriveComputerPresence({
    runStatus: runLatchedStopped
      ? null
      : (pendingGateDto?.run?.status ?? null),
    gatePending: !runLatchedStopped && Boolean(pendingGateDto?.gate),
    waitingLogin: !runLatchedStopped && Boolean(pendingGateDto?.gate),
    gateKind: runLatchedStopped ? null : (pendingGateDto?.gate?.kind ?? null),
    gatePlatform: pendingGateDto?.gate?.platform ?? null,
    lastGateClosed: pendingGateDto?.lastGateClosed ?? null,
    hasStepAfterGateClose:
      pendingGateExtra?.hasStepAfterGateClose ?? undefined,
    loaded: pendingGateLoaded,
    executing: sending,
  });
  const handleGateResolved = (g: PendingWriteGate, result: GateResolution) => {
    // Atualiza timeline de mensagens/cards quando o estado do gate muda
    setMessages((prevMessages) =>
      prevMessages.map((msg) => {
        if (!msg.steps && !msg.trace) return msg;

        let updatedSteps = msg.steps;
        if (updatedSteps) {
          updatedSteps = updatedSteps.map((step) => {
            if (step.type === "tool_call") {
              const matchesGate =
                step.toolCall.gateId === g.id ||
                step.toolCall.summaryOutput?.includes(g.id) ||
                (typeof step.toolCall.fullOutput === "string" && step.toolCall.fullOutput.includes(g.id));
              if (matchesGate) {
                if (result.status === "approved") {
                  return {
                    ...step,
                    toolCall: {
                      ...step.toolCall,
                      status: "approved",
                      summaryOutput: "Gate aprovado. Executando...",
                      gateId: g.id,
                    },
                  };
                }
                if (result.status === "executed") {
                  return {
                    ...step,
                    toolCall: {
                      ...step.toolCall,
                      status: "executed",
                      summaryOutput: result.output ? result.output.slice(0, 300) : "Executado com sucesso.",
                      fullOutput: result.output ?? step.toolCall.fullOutput,
                      gateId: g.id,
                    },
                  };
                }
                if (result.status === "rejected") {
                  return {
                    ...step,
                    toolCall: {
                      ...step.toolCall,
                      status: "rejected",
                      summaryOutput: "Recusado pelo usuário.",
                      fullOutput: "Operação de escrita recusada pelo usuário.",
                      gateId: g.id,
                    },
                  };
                }
                if (result.status === "failed") {
                  return {
                    ...step,
                    toolCall: {
                      ...step.toolCall,
                      status: "failed",
                      summaryOutput: result.error || "Execução falhou.",
                      fullOutput: result.error || "Execução falhou.",
                      gateId: g.id,
                    },
                  };
                }
              }
            }
            return step;
          });
        }

        let updatedTrace = msg.trace;
        if (updatedTrace?.toolCalls) {
          updatedTrace = {
            ...updatedTrace,
            toolCalls: updatedTrace.toolCalls.map((tc) => {
              const matchesGate =
                tc.gateId === g.id ||
                tc.summaryOutput?.includes(g.id) ||
                (typeof tc.fullOutput === "string" && tc.fullOutput.includes(g.id));
              if (matchesGate) {
                if (result.status === "approved") return { ...tc, status: "approved", gateId: g.id };
                if (result.status === "executed") return { ...tc, status: "executed", summaryOutput: result.output ? result.output.slice(0, 300) : tc.summaryOutput, fullOutput: result.output ?? tc.fullOutput, gateId: g.id };
                if (result.status === "rejected") return { ...tc, status: "rejected", summaryOutput: "Recusado pelo usuário.", gateId: g.id };
                if (result.status === "failed") return { ...tc, status: "failed", summaryOutput: result.error || "Execução falhou.", gateId: g.id };
              }
              return tc;
            }),
          };
        }

        return { ...msg, steps: updatedSteps, trace: updatedTrace };
      })
    );

    if (result.status === "approved") {
      // Gate está sendo executado no servidor: a folha fica aberta
      // mostrando "Executando…" até a decisão terminal.
      return;
    }

    // Decisão terminal: avança para o próximo pendente ou fecha a
    // folha; a barra some se não sobrar nenhuma pendência.
    approvalReview.advanceAfter(g.id);
    setPendingGates((prev) => prev.filter((x) => x.id !== g.id));
    // Criação de bot decidida no card: o anúncio já foi gravado na
    // conversa pelo servidor; aqui ele aparece na hora, sem recarregar.
    if (g.provider === "system" && g.capability === "bots.create") {
      const botPath = result.output?.match(/\/bots\/[\w-]+/)?.[0];
      const announcement =
        result.status === "executed" && botPath
          ? `Pronto: o bot **${g.target}** nasceu com espaço, chat e memória próprios.\n\n[Abrir o espaço do ${g.target}](${botPath})`
          : result.status === "rejected"
            ? `Você recusou a criação do bot **${g.target}** no card — nada foi criado.`
            : result.status === "failed"
              ? `Não consegui criar o bot **${g.target}**${result.error ? `: ${result.error}` : "."} Nenhum bot novo foi criado.`
              : null;
      if (announcement) {
        setMessages((prev) => [
          ...prev,
          {
            id: crypto.randomUUID(),
            role: "assistant" as const,
            content: announcement,
            timestamp: new Date().toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
            }),
          },
        ]);
      }
    }
    if (result.status === "executed") {
      addToast(
        g.provider === "system" && g.capability === "bots.create"
          ? "Bot criado. O link do espaço dele está na conversa."
          : "Escrita aprovada e executada.",
        "success"
      );
    } else if (result.status === "rejected") {
      addToast(
        g.provider === "system" && g.capability === "bots.create"
          ? "Criação recusada. Nenhum bot foi criado."
          : "Escrita rejeitada. Nada foi alterado no provedor.",
        "info"
      );
    } else if (result.error) {
      addToast(result.error, "error");
    }
  };
  const [applyingPlan, setApplyingPlan] = useState(false);
  const planIntakeKeyRef = useRef<{ fingerprint: string; key: string } | null>(null);
  const [workspaceKey, setWorkspaceKey] = useState(0);
  const [isConnectorsSheetOpen, setIsConnectorsSheetOpen] = useState(false);
  const [annotatorArtifact, setAnnotatorArtifact] = useState<ArtifactRef | null>(null);
  const [abortController, setAbortController] = useState<AbortController | null>(null);
  const [isChatMenuOpen, setIsChatMenuOpen] = useState(false);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [queue, setQueue] = useState<QueuedMessage[]>([]);
  const queueRef = useRef<QueuedMessage[]>([]);
  queueRef.current = queue;
  // Uma verdade só de execução (restos pós-E): refs síncronos do turno
  // local + status do run no servidor. Enter durante a execução
  // enfileira rotulado mesmo sem stream local (reload/job/outra aba)
  // e clique/Enter repetido antes do re-render não duplica.
  const sendingRef = useRef(false);
  sendingRef.current = sending;
  const inputMessageRef = useRef("");
  const messagesRef = useRef<Message[]>([]);
  messagesRef.current = messages;
  const presenceExecutingRef = useRef(false);
  presenceExecutingRef.current = runPresence.executing;
  const pendingGateLoadedRef = useRef(false);
  pendingGateLoadedRef.current = pendingGateLoaded;
  // Despacho segurado só pela leitura desconhecida: retoma quando a
  // primeira leitura do run voltar (efeito abaixo).
  const queueDispatchPendingRef = useRef(false);
  const queueHoldRef = useRef(false);
  const sendNowInFlightRef = useRef(new Set<string>());
  const [sendNowInFlight, setSendNowInFlight] = useState<ReadonlySet<string>>(new Set());
  // Fila no servidor (Fatia E): enfileirar grava no servidor e
  // sobrevive a reload/outro aparelho. sessionStorage é SÓ fallback
  // nomeado ("só nesta aba") quando o servidor não confirma.
  const queueRestoredRef = useRef(false);
  const queueRestoredPendingRef = useRef(false);
  const serverQueuePendingRef = useRef(false);
  const queueSyncRef = useRef(new Map<string, Promise<string | null>>());
  const queueDispatchingRef = useRef(false);
  useEffect(() => {
    if (queueRestoredRef.current) return;
    queueRestoredRef.current = true;
    try {
      const restored = parsePersistedComposerQueue(
        window.sessionStorage.getItem(COMPOSER_QUEUE_STORAGE_KEY)
      );
      if (restored.length > 0) {
        queueRestoredPendingRef.current = true;
        setQueue((prev) =>
          prev.length > 0
            ? prev
            : restored.map((item) => ({
                id: item.id,
                text: item.text,
                persisted: "tab" as const,
                context: item.conversationId
                  ? { conversationId: item.conversationId }
                  : undefined,
              }))
        );
      }
    } catch {
      /* sessionStorage indisponível: fila segue em memória */
    }
  }, []);
  useEffect(() => {
    if (!queueRestoredRef.current) return;
    try {
      // Só o fallback de aba persiste aqui; item do servidor volta
      // pelo GET da fila (persistir os dois duplicaria no reload).
      const tabOnly = queue.filter((item) => item.persisted !== "server");
      if (tabOnly.length === 0) {
        window.sessionStorage.removeItem(COMPOSER_QUEUE_STORAGE_KEY);
      } else {
        window.sessionStorage.setItem(
          COMPOSER_QUEUE_STORAGE_KEY,
          serializeComposerQueue(tabOnly)
        );
      }
    } catch {
      /* idem */
    }
  }, [queue]);

  /** Grava o item enfileirado no servidor; falha = fallback de aba nomeado. */
  function syncQueuedToServer(item: QueuedMessage) {
    const conversationId = item.context?.conversationId ?? null;
    if (!conversationId || isGuest) {
      // Sem conversa ainda (primeiro turno) ou convidado: não há onde
      // gravar no servidor — o rótulo "só nesta aba" nomeia isso.
      if (!isGuest) addToast(QUEUE_TAB_FALLBACK_TOAST, "warning");
      return;
    }
    const sync = postServerQueueItem({
      conversationId,
      text: item.text,
      mode: "queue",
      clientId: item.id,
    }).then((result) => {
      if (result.ok) {
        setQueue((prev) =>
          prev.map((queued) =>
            queued.id === item.id
              ? { ...queued, serverId: result.value.item.id, persisted: "server" as const }
              : queued
          )
        );
        return result.value.item.id;
      }
      addToast(QUEUE_TAB_FALLBACK_TOAST, "warning");
      return null;
    });
    queueSyncRef.current.set(item.id, sync);
    void sync.finally(() => queueSyncRef.current.delete(item.id));
  }

  /** Ao abrir/recarregar a conversa, busca a fila do servidor rotulada. */
  async function loadServerQueue(conversationId: string) {
    const result = await fetchServerQueue(conversationId);
    if (!result.ok || result.value.length === 0) return;
    serverQueuePendingRef.current = true;
    setQueue((prev) =>
      mergeServerQueueItems(prev, result.value, (item) => ({
        // Identidade é o clientId (steer pós-reload não duplica linha).
        id: item.clientId ?? item.id,
        text: item.text,
        serverId: item.id,
        persisted: "server" as const,
        context: { conversationId },
      }))
    );
  }

  /**
   * Despacho da fila com claim ANTES do executeSend: claim recusado
   * (outra aba/aparelho assumiu) remove sem duplicar e tenta o
   * próximo; claim sem resposta segura o item na fila, nomeado.
   */
  async function dispatchNextQueued() {
    // Despacho exige leitura conhecida do run: sem pendingGateLoaded,
    // "sem run" pode ser poll que não voltou — segurar e retomar na
    // leitura, nunca despachar em paralelo com execução desconhecida.
    const executing = isTurnExecuting({
      localSending: sendingRef.current,
      hasActiveController: Boolean(activeControllerRef.current),
      serverExecuting: presenceExecutingRef.current,
    });
    if (
      queueDispatchingRef.current ||
      !canDispatchQueuedNow({
        runReadingKnown: pendingGateLoadedRef.current,
        hasConversation: Boolean(activeConversationIdRef.current),
        executing,
        held: queueHoldRef.current,
      })
    ) {
      if (
        activeConversationIdRef.current &&
        !pendingGateLoadedRef.current &&
        !executing &&
        !queueHoldRef.current &&
        queueRef.current.length > 0
      ) {
        queueDispatchPendingRef.current = true;
      }
      return;
    }
    queueDispatchPendingRef.current = false;
    queueDispatchingRef.current = true;
    try {
      for (;;) {
        const { next: nextMsg } = nextQueuedAfterTurn(queueRef.current, "completed", {
          anotherTurnRunning: false,
        });
        if (!nextMsg) return;
        const pendingSync = queueSyncRef.current.get(nextMsg.id);
        const syncedServerId = pendingSync ? await pendingSync : null;
        const serverId = nextMsg.serverId ?? syncedServerId ?? undefined;
        const conversationId = nextMsg.context?.conversationId ?? null;
        if (serverId && conversationId) {
          const claim = await claimServerQueueItem({
            conversationId,
            itemId: serverId,
          });
          if (claim.kind === "taken") {
            setQueue((prev) => prev.filter((queued) => queued.id !== nextMsg.id));
            queueRef.current = queueRef.current.filter(
              (queued) => queued.id !== nextMsg.id
            );
            addToast(QUEUE_CLAIM_TAKEN_MESSAGE, "info");
            continue;
          }
          if (claim.kind === "failed") {
            addToast(QUEUE_CLAIM_FAILED_MESSAGE, "warning");
            return;
          }
        }
        queueRef.current = queueRef.current.filter(
          (queued) => queued.id !== nextMsg.id
        );
        setQueue(queueRef.current);
        void executeSend(
          nextMsg.text,
          nextMsg.artifacts ?? [],
          nextMsg.context?.history,
          nextMsg.context,
          { alreadyPersisted: Boolean(serverId), clientId: nextMsg.id }
        );
        return;
      }
    } finally {
      queueDispatchingRef.current = false;
    }
  }

  // Fila restaurada (aba) ou carregada do servidor, sem turno em
  // andamento, despacha sozinha — com claim, nunca duplicada.
  useEffect(() => {
    if (sending || queue.length === 0 || loading) return;
    if (!queueRestoredPendingRef.current && !serverQueuePendingRef.current) return;
    // Leitura do run desconhecida: não consome as flags — o efeito
    // roda de novo quando pendingGateLoaded virar.
    if (activeConversationId && !pendingGateLoaded) return;
    const timer = window.setTimeout(() => {
      if (prevSendingRef.current) return;
      if (!queueRestoredPendingRef.current && !serverQueuePendingRef.current) return;
      queueRestoredPendingRef.current = false;
      serverQueuePendingRef.current = false;
      void dispatchNextQueued();
    }, 600);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queue.length, sending, loading, pendingGateLoaded, activeConversationId]);
  // Despacho segurado pela leitura desconhecida retoma na leitura.
  useEffect(() => {
    if (!pendingGateLoaded || sending || queue.length === 0) return;
    if (!queueDispatchPendingRef.current) return;
    queueDispatchPendingRef.current = false;
    void dispatchNextQueued();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingGateLoaded, sending, queue.length]);
  activeConversationIdRef.current = activeConversationId;
  serverConversationsRef.current = serverConversations;
  const isSendNowAbortRef = useRef(false);
  const isManualCancelRef = useRef(false);
  const prevSendingRef = useRef(false);
  const activeControllerRef = useRef<AbortController | null>(null);

  // Local Models State
  const [installedLocalModels, setInstalledLocalModels] = useState<InstalledModel[]>([]);
  const [selectedLocalModel, setSelectedLocalModelChoice] = useState<string>("cloud");
  // Seletor do compositor: modelo de nuvem (null = Automático),
  // catálogo real do servidor e esforço de raciocínio persistido.
  const [selectedCloudModelId, setSelectedCloudModelId] = useState<string | null>(null);
  const [modelCatalog, setModelCatalog] = useState<ChatModelCatalogResponse | null>(null);
  const [effort, setEffort] = useState<EffortLevel>(DEFAULT_EFFORT);
  const [localTokenReceived, setLocalTokenReceived] = useState(false);
  const lastUiUpdateRef = useRef<number>(0);
  const localPairIdRef = useRef<string>(crypto.randomUUID());
  const pendingUiTextRef = useRef<string>("");
  const updateTimerRef = useRef<NodeJS.Timeout | null>(null);

  const addToast = (message: string, type: ToastType = "info", title?: string) => {
    setToasts((prev) => [...prev, { id: crypto.randomUUID(), message, type, title }]);
  };
  const dismissToast = (id: string) => setToasts((prev) => prev.filter((t) => t.id !== id));

  // Chat v2 — notificação de resposta pronta SÓ quando a aba está oculta.
  // Sem pedir permissão nova: usa o notifyService existente (que só mostra
  // a notificação do navegador se a permissão já foi concedida) e pisca o
  // título da aba; ao voltar, o título original é restaurado.
  const originalTitleRef = useRef<string | null>(null);
  useEffect(() => {
    function restoreTitle() {
      if (!document.hidden && originalTitleRef.current !== null) {
        document.title = originalTitleRef.current;
        originalTitleRef.current = null;
      }
    }
    document.addEventListener("visibilitychange", restoreTitle);
    window.addEventListener("focus", restoreTitle);
    return () => {
      document.removeEventListener("visibilitychange", restoreTitle);
      window.removeEventListener("focus", restoreTitle);
    };
  }, []);

  function notifyResponseReady(body: string) {
    if (typeof document === "undefined" || !document.hidden) return;
    const botName = activeBot?.name ?? (agentName.trim() || "Plutão");
    if (originalTitleRef.current === null) originalTitleRef.current = document.title;
    document.title = `${botName} respondeu — Plutão`;
    void dispatchAppNotification({
      category: activeMissionId ? "missions" : "tasks",
      title: `${botName} respondeu`,
      body: body || "Resposta final do assistente disponível.",
      data: {
        conversationId: activeConversationId,
        missionId: activeMissionId,
      },
    });
  }

  // Outbox de persistência local: pares ainda NÃO sincronizados com o servidor.
  // Falha de rede ou HTTP 500 nunca é tratada como sucesso; a outbox reenvia
  // automaticamente (timer + evento online).
  const localOutboxRef = useRef<Map<string, { convId: string | null; userText: string; assistantText: string; model: string | null }>>(new Map());
  const localOutboxTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushingOutboxRef = useRef(false);
  // Conversa vigente na URL (Fatia C): reload volta para a mesma
  // conversa — inclusive a do gate — em vez de cair numa nova.
  const syncConversationUrl = useCallback((id: string | null) => {
    try {
      const url = new URL(window.location.href);
      if (id) url.searchParams.set("conversation", id);
      else url.searchParams.delete("conversation");
      url.searchParams.delete("new");
      window.history.replaceState(null, "", url.toString());
    } catch {
      /* URL é conveniência; estado segue no componente */
    }
  }, []);

  const flushLocalOutbox = useCallback(async () => {
    if (flushingOutboxRef.current) return;
    flushingOutboxRef.current = true;
    try {
      for (const [id, item] of Array.from(localOutboxRef.current.entries())) {
        try {
          let convId = item.convId ?? activeConversationIdRef.current;
          if (!convId) {
            const createRes = await fetch("/api/conversations", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ title: (item.userText || "Conversa local").slice(0, 80) || "Conversa local" }),
            });
            const createData = await createRes.json().catch(() => ({}));
            if (createRes.ok && createData.conversation?.id) {
              convId = createData.conversation.id as string;
              setActiveConversationId(convId);
              syncConversationUrl(convId);
            } else {
              break;
            }
          }
          const res = await fetch("/api/conversations/" + encodeURIComponent(convId) + "/messages", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ userText: item.userText, assistantText: item.assistantText, clientMessageId: id, model: item.model }),
          });
          if (res.ok) {
            localOutboxRef.current.delete(id);
          } else {
            break;
          }
        } catch {
          break;
        }
      }
    } finally {
      flushingOutboxRef.current = false;
    }
  }, [syncConversationUrl]);
  const enqueueLocalOutbox = useCallback(
    (id: string, convId: string | null, userText: string, assistantText: string, model: string | null) => {
      localOutboxRef.current.set(id, { convId, userText, assistantText, model });
      if (localOutboxTimerRef.current) clearTimeout(localOutboxTimerRef.current);
      localOutboxTimerRef.current = setTimeout(() => void flushLocalOutbox(), 4000);
    },
    [flushLocalOutbox]
  );
  const clearLocalOutbox = useCallback((id: string) => {
    localOutboxRef.current.delete(id);
  }, []);
  // Reenvia a outbox quando a conexão voltar.
  useEffect(() => {
    const onOnline = () => void flushLocalOutbox();
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [flushLocalOutbox]);
  // Título inteligente: a rota só atualiza títulos automáticos (nunca os renomeados).
  const updateConversationTitle = async (conversationId: string) => {
    try {
      const res = await fetch(`/api/conversations/${conversationId}/title`, { method: "POST" });
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      if (data?.updated && typeof data.title === "string" && data.title.trim()) {
        setServerConversations((prev) =>
          prev.map((c) => (c.id === conversationId ? { ...c, title: data.title } : c)),
        );
      }
    } catch {
      /* best-effort */
    }
  };
  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    const container = messagesScrollRef.current;
    if (!container) return;
    container.scrollTo({ top: container.scrollHeight, behavior });
    userNearBottomRef.current = true;
    setShowJumpToLatest(false);
    setNewMessagesBelow(0);
  }, []);

  const handleMessagesScroll = useCallback(() => {
    const container = messagesScrollRef.current;
    if (!container) return;
    const nearBottom = isNearBottom(container.scrollTop, container.scrollHeight, container.clientHeight);
    userNearBottomRef.current = nearBottom;
    setShowJumpToLatest(!nearBottom && container.scrollHeight > container.clientHeight);
    if (nearBottom) setNewMessagesBelow(0);
    // Persistência da posição (retomar a conversa de onde parou), throttled.
    const now = Date.now();
    const convId = activeConversationIdRef.current;
    if (convId && now - lastScrollSaveRef.current > 400) {
      lastScrollSaveRef.current = now;
      saveChatScrollPosition(convId, container.scrollTop);
    }
  }, []);

  useEffect(() => {
    const restore = scrollRestoreRef.current;
    if (restore) {
      // Retorno a uma conversa: restaura a posição salva; sem auto-scroll.
      scrollRestoreRef.current = null;
      const frame = requestAnimationFrame(() => {
        const container = messagesScrollRef.current;
        if (!container) return;
        container.scrollTo({ top: restore.top, behavior: "auto" });
        userNearBottomRef.current = isNearBottom(
          container.scrollTop,
          container.scrollHeight,
          container.clientHeight,
        );
      });
      return () => cancelAnimationFrame(frame);
    }
    if (!userNearBottomRef.current) return;
    const frame = requestAnimationFrame(() => scrollToBottom("auto"));
    return () => cancelAnimationFrame(frame);
  }, [messages, sending, suggestedPlan, suggestedConnectors, suggestedFollowUps, pendingGates, scrollToBottom]);

  // Indicador discreto de novas mensagens quando o usuário está lendo o histórico.
  useEffect(() => {
    const count = messages.length;
    const prev = prevMessagesCountRef.current;
    prevMessagesCountRef.current = count;
    if (count > prev && prev > 0 && !userNearBottomRef.current) {
      setNewMessagesBelow((c) => c + (count - prev));
    }
  }, [messages]);

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    const maxHeight = Math.min(window.innerHeight * 0.38, 320);
    const h = textarea.scrollHeight;
    textarea.style.height = `${Math.min(h, maxHeight)}px`;
    textarea.style.overflowY = h > maxHeight ? "auto" : "hidden";
  }, [inputMessage]);

  useEffect(() => {
    const root = document.documentElement;
    const updateVisualViewport = () => {
      const height = window.visualViewport?.height ?? window.innerHeight;
      root.style.setProperty("--plutao-visual-vh", `${height}px`);
    };
    updateVisualViewport();
    window.visualViewport?.addEventListener("resize", updateVisualViewport);
    window.visualViewport?.addEventListener("scroll", updateVisualViewport);
    window.addEventListener("resize", updateVisualViewport);
    return () => {
      window.visualViewport?.removeEventListener("resize", updateVisualViewport);
      window.visualViewport?.removeEventListener("scroll", updateVisualViewport);
      window.removeEventListener("resize", updateVisualViewport);
    };
  }, []);

  const refreshMissions = useCallback(async () => {
    try {
      const mRes = await fetch("/api/missions", { cache: "no-store" });
      if (mRes.ok) {
        const mData = await mRes.json();
        const list = Array.isArray(mData.missions)
          ? mData.missions.map(
              (m: {
                id: string;
                objective: string;
                status: string;
                isPinned?: boolean;
                projectId?: string | null;
                shareToken?: string | null;
              }) => ({
                id: m.id,
                objective: m.objective,
                status: m.status,
                isPinned: Boolean(m.isPinned),
                projectId: m.projectId ?? null,
                shareToken: m.shareToken ?? null,
              })
            )
          : [];
        setRecentMissions(list);
      }
    } catch { /* ignore */ }
  }, []);

  const refreshConversations = useCallback(async () => {
    try {
      const res = await fetch("/api/conversations", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.conversations)) {
          setServerConversations(data.conversations);
          return data.conversations as ConversationListItem[];
        }
      }
    } catch { /* ignore */ }
    return [];
  }, []);

  const selectConversation = useCallback(async (id: string | null): Promise<Message[]> => {
    const previousId = activeConversationIdRef.current;
    const container = messagesScrollRef.current;
    if (previousId && container) {
      saveChatScrollPosition(previousId, container.scrollTop);
    }
    activeConversationIdRef.current = id;
    queueHoldRef.current = false;
    setActiveConversationId(id);
    syncConversationUrl(id);
    if (!id) {
      // Nova conversa: mantém o bot escolhido no seletor.
      messagesRef.current = [];
      setMessages([]);
      scrollRestoreRef.current = null;
      return [];
    }
    // A conversa manda: ao abrir um histórico, o seletor reflete o bot
    // dela. Lookup falho (lista ainda não carregada/conversa fora da
    // lista) NÃO derruba a conversa do bot para o agente principal:
    // mantém o bot já resolvido (deep link/seleção) até a conversa
    // carregada dizer o botId dela.
    const conv = serverConversationsRef.current.find((c) => c.id === id);
    if (conv) setSelectedBotId(conv.botId ?? null);
    try {
      const res = await fetch(`/api/conversations/${id}/messages`, { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        // Bot da conversa carregada vence o lookup da lista.
        const loadedBotId =
          typeof data.conversation?.botId === "string"
            ? data.conversation.botId
            : typeof data.botId === "string"
              ? data.botId
              : undefined;
        if (loadedBotId !== undefined) {
          setSelectedBotId(loadedBotId);
        } else if (data.conversation && "botId" in data.conversation) {
          setSelectedBotId(null);
        }
        // Fila do servidor desta conversa volta rotulada (Fatia E).
        void loadServerQueue(id);
        if (Array.isArray(data.messages)) {
          const loaded: Message[] = data.messages.map((m: {
            id: string;
            role: string;
            content: string;
            createdAt?: string;
            metadata?: { steps?: StructuredStep[]; trace?: unknown };
          }) => ({
            id: m.id,
            role: m.role === "user" ? "user" : "assistant",
            content: typeof m.content === "string" ? m.content : "",
            timestamp: m.createdAt
              ? new Date(m.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
              : "",
            // metadata é jsonb arbitrário: normalizar na fronteira —
            // passo legado malformado não derruba o chat do bot.
            steps: normalizeLoadedSteps(m.metadata?.steps),
            trace: normalizeLoadedTrace(m.metadata?.trace),
          }));
          messagesRef.current = loaded;
          setMessages(loaded);
          const savedTop = loadChatScrollPosition(id);
          scrollRestoreRef.current = savedTop != null ? { conversationId: id, top: savedTop } : null;
          return loaded;
        }
      }
    } catch {
      addToast("Erro ao carregar mensagens da conversa", "error");
    }
    return [];
  }, [syncConversationUrl]);

  const handleRenameConversation = async (id: string, newTitle: string) => {
    const res = await fetch(`/api/conversations/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: newTitle }),
    });
    if (!res.ok) throw new Error("Falha ao renomear conversa");
    await refreshConversations();
  };

  const handlePinConversation = async (id: string, isPinned: boolean) => {
    const res = await fetch(`/api/conversations/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isPinned }),
    });
    if (!res.ok) throw new Error("Falha ao alterar fixação da conversa");
    await refreshConversations();
  };

  const handleMoveProjectConversation = async (id: string, projectId: string | null) => {
    const res = await fetch(`/api/conversations/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId }),
    });
    if (!res.ok) throw new Error("Falha ao mover para projeto");
    await refreshConversations();
  };

  const handleShareConversation = async (id: string, enable: boolean): Promise<string | null> => {
    const res = await fetch(`/api/conversations/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enableShare: enable }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error("Falha ao atualizar compartilhamento");
    await refreshConversations();
    return data.conversation?.shareToken ?? null;
  };

  const handleDeleteConversation = async (id: string) => {
    const res = await fetch(`/api/conversations/${id}`, {
      method: "DELETE",
    });
    if (!res.ok) throw new Error("Falha ao excluir conversa");
    if (activeConversationId === id) {
      await selectConversation(null);
    }
    await refreshConversations();
  };

  const refreshLocalModelsList = useCallback(async () => {
    const list = await listInstalledModels();
    setInstalledLocalModels(list);
    const pref = getSelectedLocalModel();
    if (pref) {
      setSelectedLocalModelChoice(pref);
    }
  }, []);

  /**
   * Troca de bot: sempre abre uma conversa nova quando já existe conversa —
   * o bot é persistido por conversa e não se mistura no meio de um histórico.
   */
  const handleSelectBot = (botId: string | null) => {
    setSelectedBotId(botId);
    if (activeConversationId) {
      void selectConversation(null);
      setSuggestedPlan(null);
      setSuggestedConnectors([]);
      setError(null);
      const label = botId
        ? bots.find((b) => b.id === botId)?.name ?? "bot"
        : agentName.trim() || "Plutão";
      addToast(`Nova conversa com ${label}`, "info");
    }
  };

  const handleSelectModelChoice = (val: string) => {
    setSelectedLocalModelChoice(val);
    if (val === "cloud") {
      setSelectedLocalModel(null);
    } else {
      setSelectedLocalModel(val);
    }
  };

  // Persiste modelo/esforço na conta (convidado: vale nesta sessão e
  // vai no corpo do envio — o servidor aplica igual).
  const patchModelPrefs = (patch: Record<string, unknown>) => {
    if (isGuest) return;
    void fetch("/api/user/preferences", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    })
      .then((res) => {
        if (!res.ok) addToast("Não consegui salvar a preferência de modelo/esforço.", "error");
      })
      .catch(() => addToast("Não consegui salvar a preferência de modelo/esforço.", "error"));
  };

  const handleSelectCloudModel = (id: string | null) => {
    handleSelectModelChoice("cloud");
    setSelectedCloudModelId(id);
    patchModelPrefs({ preferredModel: id });
  };

  const handleEffortChange = (level: EffortLevel) => {
    setEffort(level);
    try {
      localStorage.setItem("plutao_chat_effort", level);
    } catch { /* aparelho sem storage: vale na sessão */ }
    patchModelPrefs({ effort: level });
  };

  const init = useCallback(async () => {
    setError(null);
    // /chat?bot=<id>: conversa de trabalho do bot a abrir (resolvida abaixo,
    // depois que bots e conversas carregarem).
    let botDeepLink: {
      botId: string;
      liveSessionConversationId: string | null;
      workConversationId: string | null;
    } | null = null;
    try {
      void refreshLocalModelsList();
      const me = await fetch("/api/auth/me", { cache: "no-store" });
      if (!me.ok) { router.replace("/login"); return; }
      const meData = await me.json();
      const email = meData.user?.email ?? "";
      setUserEmail(email);
      setUserName(meData.user?.name ?? null);
      setUserAvatarUrl(meData.user?.avatarUrl ?? null);
      setIsGuest(Boolean(meData.user?.isGuest));
      if (meData.user?.isGuest && meData.user?.guestSession) {
        const gs = meData.user.guestSession;
        setGuestMessagesRemaining(gs.messagesRemaining);
        setGuestSecondsRemaining(gs.secondsRemaining);
        if (gs.isLimitReached) {
          setGuestLimitReached(true);
        }
      }
      // Catálogo real de modelos + esforço/modelo salvos. Falha aqui
      // não quebra o chat: o seletor declara "não confirmado".
      try {
        const savedEffort = localStorage.getItem("plutao_chat_effort");
        if (isEffortLevel(savedEffort)) setEffort(savedEffort);
      } catch { /* ignore */ }
      try {
        const catRes = await fetch("/api/model/catalog", { cache: "no-store" });
        if (catRes.ok) {
          const catalog = (await catRes.json()) as ChatModelCatalogResponse;
          setModelCatalog(catalog);
          if (catalog.preferredModel) setSelectedCloudModelId(catalog.preferredModel);
        }
      } catch { /* seletor mostra estado não confirmado */ }
      if (!meData.user?.isGuest) {
        try {
          const prefRes = await fetch("/api/user/preferences", { cache: "no-store" });
          if (prefRes.ok) {
            const prefData = await prefRes.json();
            if (isEffortLevel(prefData?.preferences?.effort)) {
              setEffort(prefData.preferences.effort);
            }
          }
        } catch { /* esforço local/sessão continua valendo */ }
      }
      const a = await fetch("/api/agent", { cache: "no-store" });
      if (a.ok) {
        const d = await a.json();
        // `effective` já aplica a persona ativa (Personalização > Personas);
        // sem persona, os valores são os do perfil base.
        const shown = d.effective ?? d.agent;
        if (shown?.name) setAgentName(shown.name);
        if (shown?.identity) setAgentIdentity(shown.identity);
        const shownAvatar = resolvePersonaAvatarId(shown?.avatar);
        if (shownAvatar) setAgentAvatar(shownAvatar);
        setAgentPersonaId(typeof shown?.personaId === "string" ? shown.personaId : null);
        if (shownAvatar) {
          announceAgentAvatar({
            avatar: shownAvatar,
            name: shown?.name ?? "Plutão",
            personaId: typeof shown?.personaId === "string" ? shown.personaId : null,
          });
        }
      }
      // Bots: convidados não têm bots (as rotas exigem sessão autenticada).
      if (!meData.user?.isGuest) {
        try {
          const bRes = await fetch("/api/bots?archived=none", { cache: "no-store" });
          if (bRes.ok) {
            const bData = await bRes.json();
            if (Array.isArray(bData.bots)) {
              const list = bData.bots as BotListItem[];
              setBots(list);
              // Deep link vindo do hub: /chat?bot=<id> abre a conversa de
              // TRABALHO do bot (sessão viva dele manda) — não só troca o
              // seletor numa conversa nova/genérica, onde painel e card do
              // computador (por conversationId) não veem a sessão do bot.
              const fromBotQuery = searchParams.get("bot");
              if (fromBotQuery && list.some((bot) => bot.id === fromBotQuery)) {
                setSelectedBotId(fromBotQuery);
                botDeepLink = {
                  botId: fromBotQuery,
                  liveSessionConversationId: null,
                  workConversationId: null,
                };
                try {
                  const compRes = await fetch(
                    `/api/bots/${encodeURIComponent(fromBotQuery)}/computer`,
                    { cache: "no-store" }
                  );
                  if (compRes.ok) {
                    const comp = (await compRes.json()) as {
                      chat?: { id?: unknown } | null;
                      computer?: { conversationId?: unknown; sessionId?: unknown } | null;
                    };
                    botDeepLink.workConversationId =
                      typeof comp.chat?.id === "string" ? comp.chat.id : null;
                    botDeepLink.liveSessionConversationId =
                      comp.computer?.sessionId &&
                      typeof comp.computer.conversationId === "string"
                        ? comp.computer.conversationId
                        : null;
                  }
                } catch { /* sem API: cai na conversa mais recente do bot */ }
              }
            }
          }
        } catch { /* hub de bots é opcional para o chat */ }
      }
      try {
        const pRes = await fetch("/api/projects", { cache: "no-store" });
        if (pRes.ok) {
          const pData = await pRes.json();
          if (Array.isArray(pData.projects)) {
            setProjectsList(
              pData.projects.map((p: { id: string; name: string }) => ({
                id: p.id,
                name: p.name,
              }))
            );
          }
        }
      } catch { /* ignore */ }

      const convs = await refreshConversations();

      if (email) {
        const importFlagKey = `plutao_chat_imported_${email}`;
        const isImported = localStorage.getItem(importFlagKey) === "true";
        const savedLocal = localStorage.getItem(`plutao_chat_${email}`);

        if (convs.length === 0 && !isImported && savedLocal) {
          try {
            const parsedLocal = JSON.parse(savedLocal);
            if (Array.isArray(parsedLocal) && parsedLocal.length > 0) {
              const importRes = await fetch("/api/conversations/import", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  title: "Conversa Importada",
                  messages: parsedLocal,
                }),
              });
              const importData = await importRes.json().catch(() => ({}));
              if (importData.imported) {
                localStorage.setItem(importFlagKey, "true");
                await refreshConversations();
                // A conversa importada fica preservada no histórico, mas NÃO é
                // selecionada automaticamente: a entrada continua em um Chat novo.
              }
            }
          } catch { /* ignore import failure */ }
        } else if (convs.length > 0) {
          // ?new=1 (ex.: botão "Experimente" do card de conector):
          // conversa nova e limpa, sem restaurar histórico.
          const wantsNew = searchParams.get("new") === "1";
          const fromConvQuery = wantsNew ? null : searchParams.get("conversation");
          const botConversationId =
            !wantsNew && botDeepLink
              ? resolveBotDeepLinkConversation({
                  botId: botDeepLink.botId,
                  conversations: convs,
                  liveSessionConversationId: botDeepLink.liveSessionConversationId,
                  workConversationId: botDeepLink.workConversationId,
                })
              : null;
          if (botConversationId) {
            await selectConversation(botConversationId);
          } else if (fromConvQuery && convs.some((c) => c.id === fromConvQuery)) {
            await selectConversation(fromConvQuery);
          }
          // Sem ?conversation= na URL: abre um Chat novo e limpo.
          // A última conversa NÃO é restaurada automaticamente; o histórico
          // permanece acessível pelo drawer.
        }

        // Apenas ?mission= explícito ativa o contexto de missão na entrada.
        // Uma missão anterior não é restaurada automaticamente do localStorage;
        // as missões permanecem acessíveis manualmente pelo Cockpit.
        const fromQuery = searchParams.get("mission");
        if (fromQuery) {
          setActiveMissionId(fromQuery);
          localStorage.setItem(`plutao_chat_mission_${email}`, fromQuery);
        }
      }
      await refreshMissions();
      try {
        const gRes = await fetch("/api/gates", { cache: "no-store" });
        if (gRes.ok) {
          const gData = await gRes.json();
          if (Array.isArray(gData.gates)) {
            setPendingGates(
              filterGatesForContext(
                gData.gates
                  .map((g: Record<string, unknown>) => ({
                    id: String(g.id ?? ""),
                    provider: String(g.provider ?? "github"),
                    capability: String(g.capability ?? ""),
                    target: String(g.target ?? ""),
                    summary: String(g.summary ?? ""),
                    contentPreview: g.contentPreview ? String(g.contentPreview) : null,
                    status: String(g.status ?? "pending"),
                    missionId: g.missionId ? String(g.missionId) : null,
                    createdAt: g.createdAt ? String(g.createdAt) : undefined,
                    expiresAt: g.expiresAt ? String(g.expiresAt) : null,
                    detail: parseWriteGateDetail(g.detail),
                  }))
                  .filter((g: PendingWriteGate) => g.id.length > 0),
                "chat"
              )
            );
          }
        }
      } catch { /* ignore */ }
    } catch {
      addToast("Erro ao conectar à sessão do usuário", "error");
    } finally {
      setLoading(false);
    }
  }, [router, searchParams, refreshMissions, refreshConversations, selectConversation, refreshLocalModelsList]);

  useEffect(() => { void init(); }, [init]);

  // Polling de gates pendentes: o gate em lote de missão é criado pelo worker
  // durável DEPOIS do fim da resposta do chat. Sem polling, o card de
  // aprovação nunca apareceria na conversa.
  useEffect(() => {
    if (isGuest || !userEmail) return;
    let alive = true;
    const pullGates = async () => {
      try {
        const res = await fetch("/api/gates", { cache: "no-store" });
        if (!res.ok || !alive) return;
        const data = await res.json().catch(() => ({}));
        if (!Array.isArray(data.gates)) return;
        const incoming: PendingWriteGate[] = data.gates
          .map((g: Record<string, unknown>) => ({
            id: String(g.id ?? ""),
            provider: String(g.provider ?? "github"),
            capability: String(g.capability ?? ""),
            target: String(g.target ?? ""),
            summary: String(g.summary ?? ""),
            contentPreview: g.contentPreview ? String(g.contentPreview) : null,
            status: String(g.status ?? "pending"),
            missionId: g.missionId ? String(g.missionId) : null,
            createdAt: g.createdAt ? String(g.createdAt) : undefined,
          }))
          .filter(
            (g: PendingWriteGate) => g.id.length > 0 && g.status === "pending"
          );
        setPendingGates((prev) => {
          const incomingIds = new Set(incoming.map((g) => g.id));
          // Mantém apenas gates ainda pendentes no servidor (remove aprovados,
          // recusados, executados ou expirados desde o último poll).
          const kept = prev.filter((g) => incomingIds.has(g.id));
          const keptIds = new Set(kept.map((g) => g.id));
          const additions = incoming.filter((g) => !keptIds.has(g.id));
          if (additions.length > 0) {
            void dispatchAppNotification({
              category: "alerts",
              title: "Aprovação necessária",
              body: additions[0].summary || `${additions[0].provider}: ${additions[0].capability}` ,
              data: { gateId: additions[0].id, conversationId: activeConversationId },
            });
          }
          return [...kept, ...additions];
        });
      } catch { /* ignore */ }
    };
    void pullGates();
    const timer = setInterval(() => { void pullGates(); }, 15000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isGuest, userEmail, activeConversationId]);

  // Guest 15-minute countdown timer
  useEffect(() => {
    if (!isGuest || guestSecondsRemaining === null || guestSecondsRemaining <= 0 || guestLimitReached) return;
    const timer = setInterval(() => {
      setGuestSecondsRemaining((prev) => {
        if (prev === null || prev <= 1) {
          setGuestLimitReached(true);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [isGuest, guestSecondsRemaining, guestLimitReached]);

  useEffect(() => {
    if (userEmail && messages.length > 0) {
      try {
        localStorage.setItem(`plutao_chat_${userEmail}`, JSON.stringify(messages));
      } catch { /* histórico pesado/quota: cache local é conveniência, nunca crash */ }
    }
  }, [messages, userEmail]);

  useEffect(() => {
    const wasSending = prevSendingRef.current;
    prevSendingRef.current = sending;

    if (wasSending && !sending) {
      // Fila processa ao fim de QUALQUER turno (concluído, erro,
      // cancelamento manual ou "enviar agora" que já terminou) —
      // antes, cancelamento/enviar-agora encalhavam a fila para
      // sempre e o despacho perdia o contexto da mensagem.
      isSendNowAbortRef.current = false;
      isManualCancelRef.current = false;
      // Despacho com claim no servidor antes do executeSend (Fatia
      // E): sending acabou de cair, nenhum outro turno está rodando.
      setTimeout(() => {
        void dispatchNextQueued();
      }, 50);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sending]);

  // Fila enfileirada durante execução só do servidor (sem turno
  // local): despacha SÓ na transição running→terminal/ausente da
  // MESMA conversa, com leitura conhecida. running→waiting_user é
  // espera de login viva (não despacha por cima do card); leitura
  // inicial ausente não é fim de turno. Stop segura no guard.
  const serverRunStatus = pendingGateDto?.run?.status ?? null;
  const prevServerRunRef = useRef<{
    conversationId: string | null;
    status: string | null;
  }>({ conversationId: null, status: null });
  useEffect(() => {
    const prev = prevServerRunRef.current;
    prevServerRunRef.current = {
      conversationId: activeConversationId,
      status: serverRunStatus,
    };
    if (!pendingGateLoaded || sending) return;
    if (prev.conversationId !== activeConversationId) return;
    if (!shouldDispatchQueuedOnRunTransition(prev.status, serverRunStatus)) {
      return;
    }
    if (queueRef.current.length === 0) return;
    const timer = window.setTimeout(() => void dispatchNextQueued(), 50);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverRunStatus, sending, pendingGateLoaded, activeConversationId]);

  function selectMission(id: string | null) {
    setActiveMissionId(id);
    if (userEmail) {
      if (id) localStorage.setItem(`plutao_chat_mission_${userEmail}`, id);
      else localStorage.removeItem(`plutao_chat_mission_${userEmail}`);
    }
  }

  async function applySuggestedPlan() {
    if (!suggestedPlan || suggestedPlan.stepTitles.length === 0 || applyingPlan) return;
    const fingerprint = JSON.stringify({
      conversationId: activeConversationId,
      stepTitles: suggestedPlan.stepTitles,
    });
    if (planIntakeKeyRef.current?.fingerprint !== fingerprint) {
      planIntakeKeyRef.current = { fingerprint, key: crypto.randomUUID() };
    }
    const idempotencyKey = planIntakeKeyRef.current.key;
    setApplyingPlan(true);
    try {
      let missionId = activeMissionId;

      if (!missionId) {
        const objective =
          suggestedPlan.stepTitles[0]?.slice(0, 120) ||
          "Missão a partir do chat";
        const createRes = await createMissionIntake({
          objective,
          context: "Plano sugerido pelo Núcleo no chat",
          source: "chat",
          conversationId: activeConversationId,
          idempotencyKey,
        });
        const createData = await createRes.json().catch(() => ({}));
        if (!createRes.ok || !createData.mission?.id) {
          addToast(
            typeof createData.error === "string"
              ? createData.error
              : "Falha ao criar missão",
            "error"
          );
          return;
        }
        missionId = createData.mission.id as string;
        selectMission(missionId);
        await refreshMissions();
      }

      const planRes = await fetch(`/api/missions/${missionId}/plan`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create_plan",
          stepTitles: suggestedPlan.stepTitles,
          brief: {
            objective:
              recentMissions.find((m) => m.id === missionId)?.objective ??
              suggestedPlan.stepTitles[0],
          },
        }),
      });
      const planData = await planRes.json().catch(() => ({}));
      if (!planRes.ok) {
        addToast(
          typeof planData.error === "string"
            ? planData.error
            : "Falha ao gravar plano",
          "error"
        );
        return;
      }

      setSuggestedPlan(null);
      planIntakeKeyRef.current = null;
      setWorkspaceKey((k) => k + 1);
      addToast("Plano gravado na missão. Revise e alinhe antes de executar.", "success");
    } catch {
      addToast("Erro de rede ao aplicar plano", "error");
    } finally {
      setApplyingPlan(false);
    }
  }

  async function stopAgentExecution() {
    isManualCancelRef.current = true;
    // Fila segurada: stop não despacha a próxima mensagem sozinho.
    queueHoldRef.current = true;
    if (selectedLocalModel && selectedLocalModel !== "cloud") {
      await stopLocalChatCompletion();
      sendingRef.current = false;
      setSending(false);
      addToast(
        `Parei o modelo local aqui. Me peça para continuar que eu retomo a tarefa.${
          queueRef.current.length > 0
            ? ` ${queueRef.current.length} mensagem(ns) continuam na fila e não saem sozinhas — use Enviar agora ou Descartar.`
            : ""
        }`,
        "info"
      );
      return;
    }
    // Latch otimista no run que a tela lia: presença/compositor param
    // na hora, sem esperar o poll confirmar (fantasma pós-stop).
    const optimisticRunId = pendingGateDto?.run?.id ?? null;
    if (optimisticRunId) setStoppedRunId(optimisticRunId);
    activeControllerRef.current?.abort();
    abortController?.abort();
    // Stop no servidor: nomeia a tarefa e gate cancelado; aviso
    // gravado entra na conversa uma vez só (sobrevive a reload).
    const stopConversationId =
      activeConversationIdRef.current ?? activeConversationId;
    if (stopConversationId) {
      const outcome = await postChatStop({
        conversationId: stopConversationId,
        botId: selectedBotIdRef.current,
        executionInFlight: true,
      });
      if (outcome.kind === "failed") {
        setStoppedRunId((prev) => (prev === optimisticRunId ? null : prev));
      } else if (outcome.runId) {
        setStoppedRunId(outcome.runId);
      }
      const append = stopMessageToAppend(outcome);
      if (append) {
        if (!messagesRef.current.some((m) => m.id === append.id)) {
          const stopMsg: Message = {
            id: append.id,
            role: "assistant",
            content: append.content,
            timestamp: new Date().toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
            }),
          };
          messagesRef.current = [...messagesRef.current, stopMsg];
          setMessages((prev) =>
            prev.some((m) => m.id === append.id) ? prev : [...prev, stopMsg]
          );
        }
        const notes = [
          queueHeldNote(queueRef.current.length),
          outcome.kind !== "failed" && outcome.messagePersisted === false
            ? "Não consegui gravar esse aviso na conversa — ele pode sumir ao recarregar."
            : "",
        ].filter(Boolean);
        if (notes.length > 0) addToast(notes.join(" "), "warning");
      } else {
        addToast(
          stopOutcomeMessage(outcome, {
            queuedHeld: queueRef.current.length,
            objective: pendingGateDto?.run?.objective ?? null,
          }),
          outcome.kind === "stopped" ? "info" : "warning"
        );
      }
      // Superfícies relêem gate/run na hora (card, painel, sala).
      announceGateChanged(stopConversationId);
      void refreshPendingGate();
    } else {
      addToast(
        stopOutcomeMessage(
          { kind: "not_stopped", status: null },
          { queuedHeld: queueRef.current.length }
        ),
        "warning"
      );
    }
    sendingRef.current = false;
    setSending(false);
    setAbortController(null);
    activeControllerRef.current = null;
    if (!activeMissionId) return;
    try {
      const res = await fetch(`/api/missions/${encodeURIComponent(activeMissionId)}/stop`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Parado pelo usuário no botão do chat" }),
      });
      if (!res.ok) {
        addToast("O stream foi interrompido, mas a missão não confirmou o cancelamento.", "warning");
      }
    } catch {
      addToast("O stream foi interrompido, mas não foi possível confirmar o cancelamento da missão.", "warning");
    }
  }

  async function executeSend(
    text: string,
    activeArtifacts: ArtifactRef[],
    overrideMessages?: Message[],
    sendContext?: QuickSendContext,
    opts: { alreadyPersisted?: boolean; clientId?: string } = {}
  ) {
    // Turno marca execução SINCRONAMENTE: Enter durante a criação da
    // conversa/pré-gravação enfileira, nunca abre turno/conversa nova.
    if (activeControllerRef.current) {
      isSendNowAbortRef.current = true;
      activeControllerRef.current.abort();
    }
    sendingRef.current = true;
    setSending(true);
    queueHoldRef.current = false;

    setError(null);
    setSuggestedPlan(null);
    setSuggestedConnectors([]);
    setSuggestedFollowUps([]);

    let newMessages: Message[] = [];
    if (overrideMessages) {
      newMessages = overrideMessages;
    } else {
      const displayContent =
        text ||
        (activeArtifacts.length > 0
          ? `[Arquivo anexado: ${activeArtifacts.map((a) => a.name).join(", ")}]`
          : "");
      const userMsg: Message = {
        id: crypto.randomUUID(),
        role: "user",
        content: displayContent,
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        artifacts: activeArtifacts.length ? activeArtifacts : undefined,
      };
      newMessages = [...messagesRef.current, userMsg];
      messagesRef.current = newMessages;
      setMessages(newMessages);
    }

    const turnClientId = opts.clientId ?? (!opts.alreadyPersisted && !overrideMessages ? newMessages[newMessages.length - 1]?.id : undefined);
    inputMessageRef.current = "";
    setInputMessage("");
    setPendingArtifacts([]);

    // Ferramentas internas (avatar, tema, navegação…) executam no
    // servidor com evidência (Fatia 1 do estudo de ferramentas); o
    // cliente só aplica o efeito de UI devolvido na resposta.

    // Check if local model execution is selected
    if (selectedLocalModel && selectedLocalModel !== "cloud") {
      const isInstalled = installedLocalModels.some(
        (m) => m.id === selectedLocalModel || m.id === selectedLocalModel.replaceAll(/[^a-zA-Z0-9._-]/g, "_")
      );

      if (!isInstalled) {
        sendingRef.current = false;
        setSending(false);
        addToast("Modelo local não instalado. Instale na vitrine ou selecione Nuvem.", "error");
        setError("Modelo local selecionado não está instalado no dispositivo.");
        return;
      }

      setSending(true);
      setLocalTokenReceived(false);
      localPairIdRef.current = crypto.randomUUID();
      lastUiUpdateRef.current = 0;
      pendingUiTextRef.current = "";
      if (updateTimerRef.current) {
        clearTimeout(updateTimerRef.current);
        updateTimerRef.current = null;
      }

      const assistantId = crypto.randomUUID();
      const localModelName =
        installedLocalModels.find((m) => m.id === selectedLocalModel)?.name || selectedLocalModel;

      const initialAssistantMsg: Message = {
        id: assistantId,
        role: "assistant",
        content: "",
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        localModelBadge: `Local · ${localModelName}`,
      };

      setMessages((prev) => [...prev, initialAssistantMsg]);

      try {
        const localResponse = await runLocalChatCompletion(
          {
            messages: newMessages.map((m) => ({ role: m.role, content: m.content })),
            modelId: selectedLocalModel,
            maxTokens: 96,
          },
          (token, accumulated) => {
            setLocalTokenReceived(true);
            pendingUiTextRef.current = accumulated;

            const now = Date.now();
            if (now - lastUiUpdateRef.current >= 60) {
              lastUiUpdateRef.current = now;
              setMessages((prev) =>
                prev.map((m) => {
                  if (m.id !== assistantId) return m;
                  return { ...m, content: accumulated };
                })
              );
            } else if (!updateTimerRef.current) {
              updateTimerRef.current = setTimeout(() => {
                updateTimerRef.current = null;
                lastUiUpdateRef.current = Date.now();
                const latestText = pendingUiTextRef.current;
                setMessages((prev) =>
                  prev.map((m) => {
                    if (m.id !== assistantId) return m;
                    return { ...m, content: latestText };
                  })
                );
              }, 60);
            }
          }
        );

        if (updateTimerRef.current) {
          clearTimeout(updateTimerRef.current);
          updateTimerRef.current = null;
        }

        setMessages((prev) =>
          prev.map((m) => {
            if (m.id !== assistantId) return m;
            return { ...m, content: localResponse.trim() ? localResponse : EMPTY_DONE_NAMED_MESSAGE };
          })
        );
        // Chat v2: avisa só se a aba estiver oculta (som + título da aba).
        notifyResponseReady(localResponse.slice(0, 80) + (localResponse.length > 80 ? "…" : ""));

        // Persistência server-side do par local (mesma tabela do cloud).
        // Outbox + idempotência: clientMessageId capturado ANTES de qualquer await
        // (imutável neste envio). Falha de rede ou HTTP 500 NÃO é sucesso: o par
        // entra na outbox e é reenviado (timer 4s + evento online).
        const clientMessageId = localPairIdRef.current;
        void (async () => {
          try {
            let convId = activeConversationIdRef.current;
            if (!convId) {
              const createRes = await fetch("/api/conversations", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  title: (text || "Conversa local").slice(0, 80) || "Conversa local",
                  botId: selectedBotIdRef.current,
                }),
              });
              const createData = await createRes.json().catch(() => ({}));
              if (createRes.ok && createData.conversation?.id) {
                convId = createData.conversation.id as string;
                setActiveConversationId(convId);
                syncConversationUrl(convId);
                void refreshConversations();
              } else {
                enqueueLocalOutbox(clientMessageId, null, text, localResponse, localModelName);
                addToast("Mensagem local aguardando sincronização com o servidor", "info");
                return;
              }
            }
            const persistRes = await fetch("/api/conversations/" + encodeURIComponent(convId) + "/messages", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                userText: text,
                assistantText: localResponse,
                clientMessageId,
                model: localModelName,
              }),
            });
            if (!persistRes.ok) {
              enqueueLocalOutbox(clientMessageId, convId, text, localResponse, localModelName);
              addToast("Mensagem local aguardando sincronização com o servidor", "info");
              return;
            }
            clearLocalOutbox(clientMessageId);
          } catch {
            enqueueLocalOutbox(clientMessageId, activeConversationIdRef.current, text, localResponse, localModelName);
            addToast("Mensagem local aguardando sincronização com o servidor", "info");
          }
        })();
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : "Erro na inferência local";
        setError(`Falha na inferência local: ${errMsg}`);
        addToast(`Erro no modelo local: ${errMsg}`, "error");
      } finally {
        sendingRef.current = false;
        setSending(false);
      }
      return;
    }

    // Cloud Execution via /api/chat
    sendingRef.current = true;
    setSending(true);

    const controller = new AbortController();
    activeControllerRef.current = controller;
    setAbortController(controller);

    try {
      // Conversa nasce ANTES do turno (uma verdade só): sem isto, o
      // cliente só aprendia o id no `done`; Enter/fila durante a
      // execução capturavam conversationId null e cada despacho
      // criava uma conversa separada no servidor.
      let resolvedConversationId =
        sendContext?.conversationId ?? activeConversationIdRef.current;
      if (!resolvedConversationId && !isGuest) {
        try {
          const createRes = await fetch("/api/conversations", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              title: (text || "Nova conversa").slice(0, 80),
              botId: selectedBotIdRef.current,
              projectId: sendContext?.projectId ?? null,
            }),
          });
          const createData = (await createRes.json().catch(() => ({}))) as {
            conversation?: { id?: string };
          };
          if (createRes.ok && createData.conversation?.id) {
            resolvedConversationId = createData.conversation.id;
            activeConversationIdRef.current = resolvedConversationId;
            setActiveConversationId(resolvedConversationId);
            syncConversationUrl(resolvedConversationId);
            void refreshConversations();
          }
        } catch {
          /* rota do chat cria como antes; fila fica só nesta aba */
        }
      }
      // Mensagem do usuário gravada ANTES de executar (delivered):
      // abort/stop/steer não apagam a tarefa do histórico e o par do
      // fim do turno não duplica o texto.
      if (!opts.alreadyPersisted && !overrideMessages && resolvedConversationId && !isGuest && text.trim()) {
        const persisted = await prePersistUserMessage({
          conversationId: resolvedConversationId,
          text,
          clientId: turnClientId ?? crypto.randomUUID(),
        });
        if (!persisted) {
          addToast(
            "Não consegui gravar sua mensagem no histórico antes de executar — se interromper, ela pode não ficar registrada; a execução segue.",
            "warning"
          );
        }
      }
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream, application/json",
        },
        body: JSON.stringify({
          // Recorte máximo do esforço Máx; o servidor recorta pelo nível.
          messages: newMessages.slice(-32).map((m) => ({ role: m.role, content: m.content })),
          artifactIds: activeArtifacts.map((a) => a.id),
          missionId: sendContext?.missionId ?? activeMissionId,
          conversationId: resolvedConversationId,
          projectId: sendContext?.projectId ?? null,
          botId: selectedBotIdRef.current,
          // Seletor do compositor: modelo explícito (null = Automático)
          // e esforço valem neste envio, mesmo para convidado.
          modelId: selectedCloudModelId,
          effort,
          stream: true,
          clientId: turnClientId ?? null,
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        if (data.guestLimitReached) {
          setGuestLimitReached(true);
          setGuestMessagesRemaining(0);
        }
        const errMsg =
          typeof data.error === "string" && data.error.trim()
            ? data.error
            : `Falha ao enviar (${res.status})`;
        setError(errMsg);
        addToast(errMsg, "error");
        return;
      }

      const isSSE = res.headers.get("content-type")?.includes("text/event-stream");

      if (isSSE && res.body) {
        const assistantId = crypto.randomUUID();
        const initialAssistantMsg: Message = {
          id: assistantId,
          role: "assistant",
          content: "",
          timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          steps: [],
        };
        setMessages((prev) => [...prev, initialAssistantMsg]);

        const reader = res.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "";
        let receivedDoneEvent = false;
        let receivedErrorEvent = false;
        let streamDeltaLength = 0;
        let streamDoneFullLength = 0;
        let streamToolSucceeded = false;
        let streamSawStep = false;

        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            // Resto do buffer pode conter o evento final sem \n\n.
            buffer += decoder.decode();
            if (!buffer.trim()) break;
          } else {
            buffer += decoder.decode(value, { stream: true });
          }
          const parts = buffer.split("\n\n");
          buffer = done ? "" : (parts.pop() ?? "");

          for (const part of parts) {
            if (!part.trim()) continue;
            let eventName = "message";
            let dataStr = "";

            const lines = part.split("\n");
            for (const line of lines) {
              if (line.startsWith("event: ")) eventName = line.slice(7).trim();
              else if (line.startsWith("data: ")) dataStr = line.slice(6).trim();
            }

            if (!dataStr) continue;
            try {
              const parsed = JSON.parse(dataStr);

              if (eventName === "reasoning_step") {
                streamSawStep = true;
                setMessages((prev) =>
                  prev.map((m) => {
                    if (m.id !== assistantId) return m;
                    return {
                      ...m,
                      steps: appendReasoningStep(m.steps ?? [], {
                        id: parsed.id,
                        index: parsed.index,
                        text: parsed.text,
                      }),
                    };
                  })
                );
              } else if (eventName === "tool_start") {
                streamSawStep = true;
                setMessages((prev) =>
                  prev.map((m) => {
                    if (m.id !== assistantId) return m;
                    const prevSteps = m.steps ?? [];
                    const toolItem: StructuredStep = {
                      type: "tool_call",
                      toolCall: {
                        id: parsed.id,
                        provider: parsed.provider,
                        capability: parsed.capability,
                        status: "executing",
                        summaryInput:
                          typeof parsed.summaryInput === "string"
                            ? parsed.summaryInput
                            : JSON.stringify(parsed.summaryInput ?? {}),
                      },
                    };
                    return { ...m, steps: [...prevSteps, toolItem] };
                  })
                );
              } else if (eventName === "tool_result") {
                streamSawStep = true;
                if (parsed.status === "success" || parsed.status === "ok") {
                  streamToolSucceeded = true;
                }
                const toolOutText =
                  (typeof parsed.fullOutput === "string" ? parsed.fullOutput : "") ||
                  (typeof parsed.summaryOutput === "string" ? parsed.summaryOutput : "");
                const detectedGate = parseGatePendingFromOutput(toolOutText, parsed.provider);
                if (detectedGate) {
                  setPendingGates((prev) =>
                    prev.some((g) => g.id === detectedGate.id) ? prev : [...prev, detectedGate]
                  );
                }

                setMessages((prev) =>
                  prev.map((m) => {
                    if (m.id !== assistantId) return m;
                    // Observation real nunca é descartada: o navegador
                    // emite tool_result sem tool_start (action+
                    // observation juntos) e o passo entra na timeline.
                    return {
                      ...m,
                      steps: upsertToolResult(m.steps ?? [], {
                        ...parsed,
                        status: detectedGate ? "GATE_PENDING" : parsed.status,
                        ...(detectedGate ? { gateId: detectedGate.id } : {}),
                      }),
                    };
                  })
                );
                const outText =
                  (typeof parsed.fullOutput === "string" ? parsed.fullOutput : "") ||
                  (typeof parsed.summaryOutput === "string" ? parsed.summaryOutput : "");
                const gate = parseGatePendingFromOutput(outText);
                if (gate) {
                  setPendingGates((prev) => {
                    const exists = prev.some((g) => g.id === gate.id);
                    if (!exists) {
                      void dispatchAppNotification({
                        category: "alerts",
                        title: "Aprovação necessária",
                        body: `${gate.provider}: ${gate.summary}`,
                        data: { gateId: gate.id, conversationId: activeConversationId },
                      });
                    }
                    return exists ? prev : [...prev, gate];
                  });
                }
              } else if (eventName === "content_delta") {
                streamDeltaLength += typeof parsed.text === "string" ? parsed.text.length : 0;
                setMessages((prev) =>
                  prev.map((m) => {
                    if (m.id !== assistantId) return m;
                    return { ...m, content: (m.content || "") + parsed.text };
                  })
                );
              } else if (eventName === "done") {
                receivedDoneEvent = true;
                streamDoneFullLength =
                  typeof parsed.full === "string" ? parsed.full.trim().length : 0;
                if (parsed.conversationId) {
                  activeConversationIdRef.current = parsed.conversationId;
                  setActiveConversationId(parsed.conversationId);
                  syncConversationUrl(parsed.conversationId);
                  void refreshConversations();
                  void updateConversationTitle(parsed.conversationId);
                }
                setMessages((prev) =>
                  prev.map((m) => {
                    if (m.id !== assistantId) return m;
                    // done.steps do navegador é string[] (detalhes
                    // reais): merge deduplicado, nunca substituir a
                    // timeline viva por strings e apagá-la.
                    const normalizedSteps = mergeDoneSteps(m.steps ?? [], parsed.steps).map(
                      (step) =>
                        step.type === "tool_call"
                          ? { ...step, toolCall: normalizeToolCallGate(step.toolCall) }
                          : step
                    );

                    const normalizedTrace = parsed.trace?.toolCalls
                      ? {
                          ...parsed.trace,
                          toolCalls: parsed.trace.toolCalls.map((tc: ToolCallItem) =>
                            normalizeToolCallGate(tc)
                          ),
                        }
                      : m.trace;

                    return {
                      ...m,
                      content: parsed.full || m.content,
                      steps: normalizedSteps,
                      trace: normalizedTrace,
                    };
                  })
                );

                const finalMessage = parsed.full || "";
                const shortBody = finalMessage.slice(0, 80) + (finalMessage.length > 80 ? "…" : "");
                // Chat v2: avisa só se a aba estiver oculta (som + título da aba).
                notifyResponseReady(shortBody);

                if (parsed.guestSession) {
                  setGuestMessagesRemaining(parsed.guestSession.messagesRemaining);
                  setGuestSecondsRemaining(parsed.guestSession.secondsRemaining);
                  if (parsed.guestSession.isLimitReached) {
                    setGuestLimitReached(true);
                  }
                }

                if (
                  parsed.suggestedPlan &&
                  Array.isArray(parsed.suggestedPlan.stepTitles) &&
                  parsed.suggestedPlan.stepTitles.length >= 3
                ) {
                  setSuggestedPlan({
                    stepTitles: parsed.suggestedPlan.stepTitles.map((t: unknown) => String(t)),
                  });
                }
                if (Array.isArray(parsed.suggestedConnectors) && parsed.suggestedConnectors.length > 0) {
                  setSuggestedConnectors(
                    parsed.suggestedConnectors
                      .filter((c: unknown): c is Record<string, unknown> => typeof c === "object" && c !== null)
                      .map((c: Record<string, unknown>) => ({
                        provider: String(c.provider ?? ""),
                        displayName: String(c.displayName ?? c.provider ?? ""),
                        status: String(c.status ?? "disconnected"),
                        reason: c.reason ? String(c.reason) : undefined,
                      }))
                      .filter((c: SuggestedConnector) => c.provider.length > 0)
                  );
                }
                if (parsed.modelFallback) {
                  addToast("Provedor principal indisponível, respondendo com modelo de contingência.", "warning");
                }
                if (Array.isArray(parsed.suggestedFollowUps) && parsed.suggestedFollowUps.length > 0) {
                  setSuggestedFollowUps(
                    parsed.suggestedFollowUps
                      .filter((f: unknown): f is Record<string, unknown> => typeof f === "object" && f !== null)
                      .map((f: Record<string, unknown>, i: number) => ({
                        id: String(f.id ?? ("fu-" + i)),
                        label: String(f.label ?? ""),
                        prompt: String(f.prompt ?? ""),
                      }))
                      .filter((f: FollowUpChip) => f.label.length > 0 && f.prompt.length > 0)
                  );
                }
              } else if (eventName === "error") {
                receivedErrorEvent = true;
                const streamErr = parsed.error || "Erro durante transmissão";
                setError(streamErr);
                addToast(streamErr, "error");
              }
            } catch {
              const parseErrMsg = "Erro ao processar pacote da resposta (JSON inválido)";
              setError(parseErrMsg);
              addToast(parseErrMsg, "error");
            }
          }
        }

        // EOF sem `done`: resposta entregue não vira erro falso;
        // nada entregue vira interrupção nomeada com recuperação.
        const streamEnd = decideStreamEnd({
          receivedDone: receivedDoneEvent,
          receivedError: receivedErrorEvent,
          contentLength: Math.max(streamDeltaLength, streamDoneFullLength),
          toolSucceeded: streamToolSucceeded,
          sawStep: streamSawStep,
        });
        if (streamEnd.kind === "empty_done") {
          // Done com texto vazio não é sucesso silencioso (Fatia E):
          // a bolha vazia vira a interrupção nomeada com recuperação.
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId && !m.content.trim()
                ? { ...m, content: streamEnd.message }
                : m
            )
          );
          setError(streamEnd.message);
          addToast(streamEnd.message, "warning");
        } else if (streamEnd.kind === "interrupted") {
          setError(streamEnd.message);
          addToast(streamEnd.message, "warning");
        } else if (streamEnd.kind === "delivered_without_confirmation") {
          addToast(streamEnd.message, "info");
          void refreshConversations();
        }
      } else {
        const data = await res.json().catch(() => ({}));

        if (data.conversationId) {
          activeConversationIdRef.current = data.conversationId;
          setActiveConversationId(data.conversationId);
          syncConversationUrl(data.conversationId);
          void refreshConversations();
          void updateConversationTitle(data.conversationId);
        }

        if (data.guestSession) {
          setGuestMessagesRemaining(data.guestSession.messagesRemaining);
          setGuestSecondsRemaining(data.guestSession.secondsRemaining);
          if (data.guestSession.isLimitReached) {
            setGuestLimitReached(true);
          }
        }

        if (!res.ok) {
          if (data.guestLimitReached) {
            setGuestLimitReached(true);
            setGuestMessagesRemaining(0);
          }
          const errMsg =
            typeof data.error === "string" && data.error.trim()
              ? data.error
              : `Falha ao enviar (${res.status})`;
          setError(errMsg);
          addToast(errMsg, "error");
          return;
        }
        const reply =
          typeof data.message?.content === "string" ? data.message.content.trim() : "";
        if (reply) {
          setMessages((prev) => [
            ...prev,
            {
              id: crypto.randomUUID(),
              role: "assistant" as const,
              content: reply,
              timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
              steps: Array.isArray(data.steps) ? data.steps : undefined,
              trace: data.trace ?? undefined,
            },
          ]);
          // Ferramenta interna executada no servidor: aplica o efeito de
          // UI (avatar/paleta/navegação) só com a evidência na resposta.
          const uiEffect = data.internalTool?.uiEffect as
            | { type?: string; avatar?: string; palette?: string; route?: string }
            | null
            | undefined;
          if (uiEffect?.type === "avatar" && uiEffect.avatar) {
            const avatarId = resolvePersonaAvatarId(uiEffect.avatar);
            if (avatarId) {
              setAgentAvatar(avatarId);
              announceAgentAvatar({
              avatar: avatarId,
              name: agentName.trim() || "Plutão",
              personaId: agentPersonaId,
            });
            }
          } else if (uiEffect?.type === "palette" && uiEffect.palette) {
            writeAppearancePrefs({ palette: uiEffect.palette as never });
          } else if (uiEffect?.type === "navigate" && uiEffect.route?.startsWith("/")) {
            router.push(uiEffect.route);
          }
          // Card de aprovação aberto neste turno (ex.: criar bot pelo
          // chat): entra na barra de pendências na hora, sem recarregar.
          const openedGate = data.pendingGate as PendingWriteGate | null | undefined;
          if (openedGate?.id) {
            setPendingGates((prev) =>
              prev.some((g) => g.id === openedGate.id)
                ? prev
                : [
                    ...prev,
                    {
                      ...openedGate,
                      detail: parseWriteGateDetail(openedGate.detail),
                    },
                  ]
            );
          }
          // Chat v2: avisa só se a aba estiver oculta (som + título da aba).
          notifyResponseReady(reply.slice(0, 80) + (reply.length > 80 ? "…" : ""));
        } else {
          const errMsg = EMPTY_DONE_NAMED_MESSAGE;
          setError(errMsg);
          addToast(errMsg, "error");
        }

        if (
          data.suggestedPlan &&
          Array.isArray(data.suggestedPlan.stepTitles) &&
          data.suggestedPlan.stepTitles.length >= 3
        ) {
          setSuggestedPlan({
            stepTitles: data.suggestedPlan.stepTitles.map((t: unknown) => String(t)),
          });
        }
        if (Array.isArray(data.suggestedConnectors) && data.suggestedConnectors.length > 0) {
          setSuggestedConnectors(
            data.suggestedConnectors
              .filter((c: unknown): c is Record<string, unknown> => typeof c === "object" && c !== null)
              .map((c: Record<string, unknown>) => ({
                provider: String(c.provider ?? ""),
                displayName: String(c.displayName ?? c.provider ?? ""),
                status: String(c.status ?? "disconnected"),
                reason: c.reason ? String(c.reason) : undefined,
              }))
              .filter((c: SuggestedConnector) => c.provider.length > 0)
          );
        } else {
          setSuggestedConnectors([]);
        }
      }
    } catch (err) {
      if (isStopAbort(err, controller.signal.aborted)) {
        // Stop manual e "enviar agora" já nomearam a interrupção no
        // próprio botão; aqui só o abort sem dono ganha toast.
        if (!isManualCancelRef.current && !isSendNowAbortRef.current) {
          addToast("Transmissão cancelada — peça para continuar que eu retomo a tarefa.", "info");
        }
      } else {
        const errMsg = "Erro de rede ao enviar";
        setError(errMsg);
        addToast(errMsg, "error");
      }
    } finally {
      if (activeControllerRef.current === controller) {
        sendingRef.current = false;
        setSending(false);
        setAbortController(null);
        activeControllerRef.current = null;
      }
    }
  }

  async function handleSend(
    e?: FormEvent,
    overrideText?: string,
    overrideArtifacts?: ArtifactRef[],
    sendContext?: QuickSendContext
  ) {
    if (e) e.preventDefault();
    const textRaw = (overrideText ?? inputMessageRef.current).trim();
    const activeArtifacts = overrideArtifacts ?? [...pendingArtifacts];

    if (!textRaw && activeArtifacts.length === 0) return;

    // Executando = turno local OU run do servidor rodando (uma
    // verdade só, igual à sala): Enter enfileira rotulado na MESMA
    // conversa, nunca abre turno/conversa separada.
    const executing = isTurnExecuting({
      localSending: sendingRef.current,
      hasActiveController: Boolean(activeControllerRef.current),
      serverExecuting: presenceExecutingRef.current,
    });
    if (executing) {
      if (queueRef.current.length >= COMPOSER_QUEUE_MAX) {
        addToast("Aguarde o Plutão responder", "warning");
        return;
      }
      if (textRaw.length > 4000) {
        // Texto grande vira anexo, nunca erro travando o fluxo.
        setIsLongInputModalOpen(true);
        return;
      }
      const redacted = redactSecrets(textRaw);
      if (redacted.hadSecrets) {
        addToast(
          "Credencial detectada e mascarada. Use Conectores para ligar APIs. Revogue a chave se vazou em texto claro.",
          "warning",
          "Seguranca"
        );
      }
      const newQueued: QueuedMessage = {
        id: crypto.randomUUID(),
        text: redacted.text,
        artifacts: activeArtifacts.length > 0 ? activeArtifacts : undefined,
        // Origem capturada ao enfileirar: o despacho pós-turno não pode
        // cair na conversa que estiver ativa quando a fila andar.
        context: captureQueuedContext(sendContext, activeConversationIdRef.current),
        // Nasce fallback de aba; vira "server" quando a fila do
        // servidor confirmar a gravação (texto já redigido acima).
        persisted: "tab",
      };
      queueRef.current = enqueueComposerMessage(queueRef.current, newQueued).queue;
      setQueue(queueRef.current);
      inputMessageRef.current = "";
      setInputMessage("");
      setPendingArtifacts([]);
      syncQueuedToServer(newQueued);
      return;
    }

    if (textRaw.length > 4000) {
      setIsLongInputModalOpen(true);
      return;
    }
    const redacted = redactSecrets(textRaw);

    inputMessageRef.current = "";
    if (editingMessageId) {
      await handleSaveEditedMessage(redacted.text, activeArtifacts);
    } else {
      await executeSend(redacted.text, activeArtifacts, sendContext?.history, sendContext);
    }
  }

  /**
   * "Enviar agora" = steer (Fatia E): POST mode:"steer" com o mesmo
   * clientId, claim, aborta o turno atual e despacha — sem fechar
   * gate pendente. Claim recusado/sem resposta não despacha
   * duplicado; item só-de-aba sem confirmação do servidor despacha
   * local, nomeado.
   */
  async function handleSendNow(index = 0) {
    if (queueRef.current.length === 0) return;
    const targetItem = queueRef.current[index] ?? queueRef.current[0];
    if (!targetItem) return;
    // Reentrada barrada: segundo clique durante steer/claim duplicava
    // a promovida e abortava o turno promovido.
    if (sendNowInFlightRef.current.has(targetItem.id) || queueDispatchingRef.current) return;
    sendNowInFlightRef.current.add(targetItem.id);
    setSendNowInFlight(new Set(sendNowInFlightRef.current));
    queueDispatchingRef.current = true;
    try {
      await handleSendNowInner(targetItem);
    } finally {
      queueDispatchingRef.current = false;
      sendNowInFlightRef.current.delete(targetItem.id);
      setSendNowInFlight(new Set(sendNowInFlightRef.current));
    }
  }

  async function handleSendNowInner(targetItem: QueuedMessage) {
    const pendingSync = queueSyncRef.current.get(targetItem.id);
    const syncedServerId = pendingSync ? await pendingSync : null;
    let serverId = targetItem.serverId ?? syncedServerId ?? undefined;
    const conversationId = targetItem.context?.conversationId ?? null;
    if (conversationId && !isGuest) {
      const steer = await postServerQueueItem({
        conversationId,
        text: targetItem.text,
        mode: "steer",
        clientId: targetItem.id,
      });
      if (steer.ok) {
        serverId = steer.value.item.id;
      } else if (serverId) {
        addToast(QUEUE_CLAIM_FAILED_MESSAGE, "warning");
        return;
      } else {
        addToast(QUEUE_TAB_FALLBACK_TOAST, "warning");
      }
      if (serverId) {
        const claim = await claimServerQueueItem({
          conversationId,
          itemId: serverId,
        });
        if (claim.kind === "taken") {
          queueRef.current = queueRef.current.filter((queued) => queued.id !== targetItem.id);
          setQueue(queueRef.current);
          addToast(QUEUE_CLAIM_TAKEN_MESSAGE, "info");
          return;
        }
        if (claim.kind === "failed") {
          addToast(QUEUE_CLAIM_FAILED_MESSAGE, "warning");
          return;
        }
      }
    }
    queueRef.current = queueRef.current.filter((queued) => queued.id !== targetItem.id);
    setQueue(queueRef.current);
    queueHoldRef.current = false;
    if (sendingRef.current || activeControllerRef.current) {
      isSendNowAbortRef.current = true;
      activeControllerRef.current?.abort();
      abortController?.abort();
      // Espera o turno antigo assentar (teto curto) para o promovido
      // não correr em paralelo nem ler histórico velho.
      const deadline = Date.now() + 600;
      while (sendingRef.current && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      addToast(
        pendingGateDto?.gate || pendingGates.length > 0
          ? "Redirecionei para a sua mensagem nova — a tarefa anterior ficou no histórico e a espera pendente continua aberta."
          : "Redirecionei para a sua mensagem nova — a tarefa anterior ficou registrada no histórico.",
        "info"
      );
    }
    await executeSend(
      targetItem.text,
      targetItem.artifacts ?? [],
      targetItem.context?.history,
      targetItem.context,
      { alreadyPersisted: Boolean(serverId), clientId: targetItem.id }
    );
  }

  function handleDiscardQueue(index = 0) {
    const targetItem = queueRef.current[index];
    queueRef.current = queueRef.current.filter((_, i) => i !== index);
    setQueue(queueRef.current);
    const conversationId = targetItem?.context?.conversationId ?? null;
    if (!targetItem || !conversationId) return;
    // Descartar durante a gravação: espera o sync e apaga no servidor
    // também, senão o item reaparece no reload.
    const pendingSync = queueSyncRef.current.get(targetItem.id);
    void (async () => {
      const serverId =
        targetItem.serverId ?? (pendingSync ? await pendingSync : null);
      if (!serverId) return;
      const result = await deleteServerQueueItem({
        conversationId,
        itemId: serverId,
      });
      if (!result.ok) {
        addToast(
          "Descartei aqui, mas não consegui apagar a mensagem da fila no servidor — ela pode reaparecer ao recarregar a conversa.",
          "warning"
        );
      }
    })();
  }

  function handleStartEditMessage(msg: Message) {
    if (sending || msg.role !== "user") return;
    setEditingMessageId(msg.id);
    inputMessageRef.current = msg.content;
    setInputMessage(msg.content);
    if (msg.artifacts) {
      setPendingArtifacts(msg.artifacts);
    }
    setTimeout(() => textareaRef.current?.focus(), 50);
  }

  function handleCancelEdit() {
    setEditingMessageId(null);
    setInputMessage("");
    setPendingArtifacts([]);
  }

  async function handleSaveEditedMessage(editedText: string, activeArtifacts: ArtifactRef[]) {
    if (!editingMessageId) return;

    const targetIdx = messages.findIndex((m) => m.id === editingMessageId);
    if (targetIdx === -1) {
      setEditingMessageId(null);
      return;
    }

    const updatedUserMsg: Message = {
      ...messages[targetIdx],
      content: editedText,
      artifacts: activeArtifacts.length > 0 ? activeArtifacts : undefined,
      isEdited: true,
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    };

    const truncatedHistory = messages.slice(0, targetIdx);
    setMessages([...truncatedHistory, updatedUserMsg]);

    setEditingMessageId(null);
    setInputMessage("");
    setPendingArtifacts([]);

    fetch(`/api/chat/messages/${editingMessageId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: editedText }),
    }).catch(() => {/* ignore */});

    await executeSend(editedText, activeArtifacts, [...truncatedHistory, updatedUserMsg]);
  }

  async function regenerateLast() {
    if (sending) return;
    const lastUser = [...messages].reverse().find((x) => x.role === "user");
    if (!lastUser) return;
    // Regenerar NÃO reenvia pelo formulário: isso anexava a bolha do
    // usuário de novo (3 mensagens). Reexecuta com o histórico truncado
    // na última pergunta, sem duplicar.
    const truncated = [...messages];
    while (truncated.length && truncated[truncated.length - 1]?.role === "assistant") {
      truncated.pop();
    }
    setMessages(truncated);
    setInputMessage("");
    await executeSend(lastUser.content, [], truncated);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleSend();
    }
  }

  function handleConfirmTransform(artifact: ArtifactRef) {
    setPendingArtifacts((prev) => [...prev, artifact]);
    setInputMessage("");
    setIsLongInputModalOpen(false);
    addToast(`Arquivo "${artifact.name}" anexado`, "success");
  }

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    for (const file of Array.from(files)) {
      try {
        const ext = file.name.split(".").pop()?.toLowerCase() || "";
        const isPlainText = [
          "md", "markdown", "txt", "csv", "html", "htm", "css",
          "json", "js", "ts", "jsx", "tsx", "py", "log", "xml", "yaml", "yml"
        ].includes(ext) || file.type.startsWith("text/");

        if (isPlainText) {
          const content = await file.text();
          if (!content.trim()) {
            addToast(`O arquivo "${file.name}" está vazio.`, "error");
            continue;
          }
          const res = await fetch("/api/artifacts", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              content,
              name: file.name,
              type: file.type || undefined,
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data.artifact) {
            addToast(data.error ?? `Falha ao enviar "${file.name}"`, "error");
            continue;
          }
          const meta = data.artifact.metadata || {};
          const isImg = Boolean(meta.isImage) || (data.artifact.type && data.artifact.type.startsWith("image/"));
          const thumbnailUrl = isImg ? ((meta.previewUrl as string) || undefined) : undefined;

          setPendingArtifacts((prev) => [...prev, {
            id: data.artifact.id,
            name: data.artifact.name,
            type: data.artifact.type,
            size: data.artifact.size,
            thumbnailUrl,
          }]);
          addToast(`Arquivo "${data.artifact.name}" anexado`, "success");
        } else {
          const formData = new FormData();
          formData.append("file", file);
          if (activeMissionId) formData.append("missionId", activeMissionId);

          const res = await fetch("/api/artifacts", {
            method: "POST",
            body: formData,
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data.artifact) {
            addToast(data.error ?? `Falha ao processar "${file.name}"`, "error");
            continue;
          }
          const meta = data.artifact.metadata || {};
          const isImg = Boolean(meta.isImage) || (data.artifact.type && data.artifact.type.startsWith("image/"));
          const thumbnailUrl = isImg ? ((meta.previewUrl as string) || undefined) : undefined;

          setPendingArtifacts((prev) => [...prev, {
            id: data.artifact.id,
            name: data.artifact.name,
            type: data.artifact.type,
            size: data.artifact.size,
            thumbnailUrl,
          }]);
          addToast(`Arquivo "${data.artifact.name}" anexado`, "success");
        }
      } catch (err) {
        console.error("Erro ao ler arquivo:", err);
        addToast(`Erro ao processar "${file.name}"`, "error");
      }
    }

    if (e.target) {
      e.target.value = "";
    }
  };

  const charCount = inputMessage.length;
  const showLongInputHint = charCount >= 1500;
  // Identidade do cabeçalho (Fatia E): conversa do bot não cai para o
  // agente principal quando o lookup na lista de bots falha — resolve
  // pelo botId/botName/botAvatar da conversa carregada.
  const activeConversation =
    serverConversations.find((c) => c.id === activeConversationId) ?? null;
  const listedBot = bots.find((b) => b.id === selectedBotId) ?? null;
  const activeBot =
    listedBot ??
    (activeConversation?.botId
      ? {
          id: activeConversation.botId,
          name: (typeof activeConversation.botName === "string" ? activeConversation.botName.trim() : "") || "Bot",
          description: null,
          avatar: activeConversation.botAvatar ?? null,
          model: null,
          welcomeMessage: null,
        }
      : selectedBotId && activeConversationId
        ? {
            id: selectedBotId,
            name: "Bot",
            description: null,
            avatar: null,
            model: null,
            welcomeMessage: null,
          }
        : null);
  const shownAgentName = agentName.trim() || "Plutão";
  const conversationHasBot = Boolean(
    activeConversationId && (activeConversation?.botId || selectedBotId)
  );

  // Presença flutuante: atividade real do turno corrente (última
  // mensagem do assistente) + Live + aprovação + navegador.
  const lastAssistantMessage = [...messages].reverse().find((m) => m.role === "assistant");
  const currentToolCalls = (lastAssistantMessage?.steps ?? [])
    .filter((s): s is { type: "tool_call"; toolCall: ToolCallItem } => s.type === "tool_call")
    .map((s) => s.toolCall);
  const currentReasoning = (lastAssistantMessage?.steps ?? [])
    .filter((s): s is { type: "reasoning"; reasoning: { id: string; index: number; text: string } } => s.type === "reasoning")
    .map((s) => s.reasoning.text)
    .at(-1);
  const floatingPresence = deriveFloatingPresence({
    sending,
    toolCalls: currentToolCalls,
    hasContent: Boolean(lastAssistantMessage?.content.length),
    latestReasoning: currentReasoning,
    pendingApprovals: pendingGates.length,
    live: { status: liveState.status, phase: liveState.phase, muted: liveState.muted },
    browser: {
      status: browserPresence.status,
      controller: browserPresence.controller,
      frameAt: browserPresence.frameAt,
      waitingLogin: !runLatchedStopped && Boolean(pendingGateDto?.gate),
      gateKind: runLatchedStopped ? null : (pendingGateDto?.gate?.kind ?? null),
      runStatus: runLatchedStopped
        ? null
        : (pendingGateDto?.run?.status ?? null),
      loaded: pendingGateLoaded,
      gatePending: !runLatchedStopped && Boolean(pendingGateDto?.gate),
      gatePlatform: pendingGateDto?.gate?.platform ?? null,
      lastGateClosed: pendingGateDto?.lastGateClosed ?? null,
    },
  });
  const browserToolExecuting = hasExecutingBrowserTool(currentToolCalls);

  if (loading) {
    return (
      <div className="mx-auto min-h-dvh w-full max-w-4xl p-4 pt-[calc(1rem+env(safe-area-inset-top))]" role="status" aria-label="Carregando chat">
        <SkeletonList rows={4} />
      </div>
    );
  }

  return (
    <div className="mobile-chat-shell min-h-0 flex flex-col overflow-hidden bg-[var(--base)] text-[var(--text-primary)] sm:pb-4">
      <>
        <ChatHistoryDrawer
          open={isChatMenuOpen}
          onClose={() => setIsChatMenuOpen(false)}
          userEmail={userEmail}
          userName={userName}
          avatarUrl={userAvatarUrl}
          history={serverConversations.map((c) => ({
            id: c.id,
            title: c.title || "Nova conversa",
            subtitle: c.updatedAt
              ? new Date(c.updatedAt).toLocaleDateString([], { day: "2-digit", month: "2-digit" })
              : undefined,
            isPinned: c.isPinned,
            projectId: c.projectId,
            projectName: c.projectName,
            shareToken: c.shareToken,
            botId: c.botId ?? null,
            botName: c.botName ?? null,
            waitingLogin: c.waitingLogin ?? false,
          }))}
          bots={bots.map((b) => ({ id: b.id, name: b.name, avatar: b.avatar }))}
          onNewChat={() => {
            void selectConversation(null);
            setSuggestedPlan(null);
            setSuggestedConnectors([]);
            setError(null);
          }}
          onSelectHistory={(id) => void selectConversation(id)}
          onRename={handleRenameConversation}
          onPin={handlePinConversation}
          onMoveProject={handleMoveProjectConversation}
          onShare={handleShareConversation}
          onDelete={handleDeleteConversation}
          projectsList={projectsList}
          onNotify={(msg, type) => addToast(msg, type ?? "info")}
        />
        <Header
          userEmail={userEmail}
          onNotify={(msg, type) => addToast(msg, type)}
          variant="chat"
          chatTopActions={
            <>
              <ComposerModelSelector
                placement="down"
                catalog={modelCatalog}
                selectedCloudId={selectedCloudModelId}
                selectedLocal={
                  selectedLocalModel && selectedLocalModel !== "cloud"
                    ? installedLocalModels.find((m) => m.id === selectedLocalModel) ?? null
                    : null
                }
                installedModels={installedLocalModels}
                botModelId={activeBot?.model ?? null}
                effort={effort}
                disabled={guestLimitReached}
                onSelectCloud={handleSelectCloudModel}
                onSelectLocal={(id) => handleSelectModelChoice(id)}
                onEffortChange={handleEffortChange}
                onManageModels={() => router.push("/modelos")}
              />
              <ComposerLiveButton
                variant="call"
                disabled={guestLimitReached || queue.length >= COMPOSER_QUEUE_MAX}
              />
            </>
          }
          onOpenMenu={() => setIsChatMenuOpen(true)}
          onNewChat={() => {
            void selectConversation(null);
            setSuggestedPlan(null);
            setSuggestedConnectors([]);
            setError(null);
            if (userEmail) localStorage.removeItem(`plutao_chat_${userEmail}`);
          }}
        />
      </>

      {/* Seletor de modelo no topo, perto do balão de nova conversa
          (Jadiel, 2026-12-17): no compositor espremia o campo. */}

      {/* Bot que conduz esta conversa (agente principal por padrão) */}
      {!isGuest ? (
        <BotSelector
          bots={bots.map((b) => ({
            id: b.id,
            name: b.name,
            avatar: b.avatar,
            description: b.description,
          }))}
          selectedBotId={selectedBotId}
          onSelect={handleSelectBot}
          conversationHasBot={conversationHasBot}
        />
      ) : null}

      <main className="relative mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col overflow-hidden px-3 pb-3 pt-1 sm:px-4 sm:pb-4">
        {/* Avatar flutuante + pílula de atividade (só com conversa em
            andamento; na tela inicial quem apresenta é o WelcomeHero).
            Minimiza no ocioso, ao rolar para reler e ao digitar. */}
        <FloatingAgentPresence
          agentName={shownAgentName}
          agentAvatar={agentAvatar}
          bot={activeBot ? { name: activeBot.name, avatar: activeBot.avatar } : null}
          presence={floatingPresence}
          compact={showJumpToLatest || inputMessage.length > 0}
        />
        {messages.length === 0 && !activeConversationId ? (
          <div className="chat-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <WelcomeHero
            agentName={activeBot?.name ?? shownAgentName}
            agentAvatar={activeBot ? undefined : agentAvatar}
            agentIdentity={activeBot?.description ?? agentIdentity}
            localMode={Boolean(selectedLocalModel && selectedLocalModel !== "cloud")}
            context={{
              missions: recentMissions.map((m) => ({ id: m.id, objective: m.objective, status: m.status })),
              conversations: serverConversations.map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt })),
              projects: projectsList,
            }}
            onResume={(target) => {
              if (target.conversationId) {
                void selectConversation(target.conversationId);
              } else if (target.missionId) {
                selectMission(target.missionId);
              }
            }}
            onSelectAction={(action) => {
              // Cada ação executa EXATAMENTE o comportamento anunciado, com
              // os IDs explícitos no envio (sem depender de setState pendente).
              const conversationId = action.conversationId;
              if (action.kind === "conversation" && conversationId) {
                void (async () => {
                  const loaded = await selectConversation(conversationId);
                  await handleSend(undefined, action.prompt, undefined, {
                    conversationId,
                    history: loaded,
                  });
                })();
                return;
              }
              const missionId = action.missionId;
              if (action.kind === "mission" && missionId) {
                selectMission(missionId);
                void handleSend(undefined, action.prompt, undefined, { missionId });
                return;
              }
              const projectId = action.projectId;
              if (action.kind === "project" && projectId) {
                void handleSend(undefined, action.prompt, undefined, { projectId });
                return;
              }
              void handleSend(undefined, action.prompt);
            }}
          />
          {activeBot?.welcomeMessage ? (
            <div className="mx-auto mt-4 max-w-xl rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-left">
              <div className="mb-1 flex items-center gap-2 text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--selo)]">
                <BotAvatar name={activeBot.name} avatar={activeBot.avatar} size={18} />
                {activeBot.name} · abertura
              </div>
              <p className="text-xs leading-relaxed text-[var(--text-secondary)]">{activeBot.welcomeMessage}</p>
            </div>
          ) : null}
          </div>
        ) : (
          <>
          {/* Cabeçalho FORA da rolagem: dentro, ele grudava no topo sob o
              avatar flutuante e ficava ilegível (CONVERSA/Início/Limpar). */}
          <div className="flex shrink-0 items-center justify-between border-b border-[var(--border)]/40 pb-1 text-[10px] text-[var(--text-muted)]">
              <span className="flex items-center gap-1.5 font-mono uppercase tracking-[0.16em]">
                {activeBot ? (
                  <>
                    <BotAvatar name={activeBot.name} avatar={activeBot.avatar} size={16} />
                    {activeBot.name} ·
                  </>
                ) : null}
                Conversa · <AnimatedCount value={messages.length} /> mensagens
              </span>
              <div className="flex items-center gap-1">
                <button type="button" onClick={() => messagesScrollRef.current?.scrollTo({ top: 0, behavior: "smooth" })} className="min-h-11 rounded-lg px-3 text-xs transition hover:bg-[var(--surface)] hover:text-[var(--text-primary)]">Início</button>
                <button type="button" onClick={() => setIsClearModalOpen(true)} className="min-h-11 rounded-lg px-3 text-xs transition hover:bg-[var(--surface)] hover:text-[var(--text-primary)]">Limpar</button>
              </div>
          </div>
          <div ref={messagesScrollRef} onScroll={handleMessagesScroll} className="chat-scroll min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain pb-5 pt-3">
            {messages.length === 0 ? (
              <p className="px-2 pt-2 text-center text-sm text-[var(--text-muted)]">
                Esta conversa ainda não tem mensagens — o navegador
                aparece aqui quando estiver ligado.
              </p>
            ) : null}
            {messages.map((m, messageIndex) => {
              const isStreamingMsg = sending && m.id === messages[messages.length - 1]?.id;
              // Chat v2 — balão invisível no assistente, balão colorido no usuário.
              if (m.role === "user") {
                return (
                  <div key={m.id} className="group chat-bubble chat-bubble-user flex gap-2.5 justify-end" style={{ "--chat-enter-delay": `${messageEntranceDelayMs(messageIndex)}ms` } as React.CSSProperties}>
                    <div className="relative min-w-0 max-w-[min(92%,42rem)] bg-transparent px-1 py-1 text-right text-[15px] leading-relaxed text-[var(--text-primary)] sm:max-w-[78%]">
                      {!sending && (
                        <button
                          type="button"
                          onClick={() => handleStartEditMessage(m)}
                          title="Editar mensagem"
                          aria-label="Editar mensagem"
                          className="absolute -left-11 top-0 flex h-11 w-11 items-center justify-center rounded-full opacity-60 focus:opacity-100 sm:-left-9 sm:h-9 sm:w-9 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M12 20h9" />
                            <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                          </svg>
                        </button>
                      )}
                      <StructuredMessage
                        role={m.role}
                        content={m.content}
                        steps={m.steps}
                        trace={m.trace}
                        isStreaming={isStreamingMsg}
                        isEdited={m.isEdited}
                      />
                      <MessageArtifacts
                        artifacts={m.artifacts}
                        onOpenAnnotator={setAnnotatorArtifact}
                      />
                      {!activeBot && pickAgentReaction(m.content) ? (
                        <span
                          className="plutao-reaction absolute -bottom-2.5 left-2 flex h-6 w-6 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-[13px] shadow"
                          role="img"
                          aria-label={`Reação de ${shownAgentName}: ${pickAgentReaction(m.content)}`}
                        >
                          {pickAgentReaction(m.content)}
                        </span>
                      ) : null}
                    </div>
                  </div>
                );
              }

              // Assistente: texto fluindo direto na página, sem balão.
              const viewMode = messageViews[m.id] ?? "original";
              const displayContent = humanizeActivityText(applyMessageView(m.content, viewMode));
              const toolCalls = (m.steps ?? [])
                .filter((s): s is { type: "tool_call"; toolCall: ToolCallItem } => s.type === "tool_call")
                .map((s) => s.toolCall);
              const latestReasoning = (m.steps ?? [])
                .filter((s): s is { type: "reasoning"; reasoning: { id: string; index: number; text: string } } => s.type === "reasoning")
                .map((s) => s.reasoning.text)
                .at(-1);
              const hasFailure = toolCalls.some((tc) => tc.status === "error" || tc.status === "failed");
              // Status vivo sob o avatar, derivado só de eventos reais
              // (streaming, tool calls, passo de raciocínio corrente).
              const liveActivity =
                isStreamingMsg || hasFailure
                  ? deriveAgentActivity(toolCalls, isStreamingMsg, m.content.length > 0, latestReasoning)
                  : null;
              const agentDisplayName = activeBot?.name ?? shownAgentName;

              return (
                <div key={m.id} className="group chat-bubble flex gap-2.5 justify-start" style={{ "--chat-enter-delay": `${messageEntranceDelayMs(messageIndex)}ms` } as React.CSSProperties}>
                  <div className="mt-0.5 shrink-0" aria-hidden>
                    {activeBot ? (
                      <BotAvatar name={activeBot.name} avatar={activeBot.avatar} size={28} />
                    ) : (
                      <PersonaAvatar
                        avatar={agentAvatar}
                        size={28}
                        state={isStreamingMsg ? "thinking" : undefined}
                        fallbackLabel={shownAgentName}
                      />
                    )}
                  </div>
                  <div className="min-w-0 max-w-[min(88%,42rem)] sm:max-w-[78%]">
                    <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="text-[12px] font-semibold text-[var(--text-primary)]">{agentDisplayName}</span>
                      {m.localModelBadge && (
                        <span className="text-[9px] font-mono font-bold text-[var(--success)] tracking-wide uppercase">
                          {m.localModelBadge}
                        </span>
                      )}
                      {liveActivity ? (
                        <span className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]" role="status" aria-live="polite">
                          <span className={`h-1.5 w-1.5 rounded-full ${liveActivity.tone}`} aria-hidden />
                          <span className="font-medium text-[var(--text-secondary)]">{liveActivity.label}</span>
                          {liveActivity.detail ? (
                            <span className="opacity-60">· {providerDisplayName(liveActivity.detail)}</span>
                          ) : null}
                        </span>
                      ) : null}
                    </div>
                    <div key={viewMode} className="chat-message-view min-w-0">
                      <StructuredMessage
                        role={m.role}
                        content={displayContent}
                        steps={m.steps}
                        trace={m.trace}
                        isStreaming={isStreamingMsg}
                        isEdited={m.isEdited}
                      />
                    </div>
                    {m.content.trim() ? (
                      <MessageActions
                        content={displayContent}
                        messageId={m.id}
                        conversationId={activeConversationId}
                        disabled={sending}
                        onRegenerate={() => void regenerateLast()}
                        viewMode={viewMode}
                        onViewChange={(mode) =>
                          setMessageViews((prev) => ({ ...prev, [m.id]: mode }))
                        }
                      />
                    ) : null}
                    <MessageArtifacts
                      artifacts={m.artifacts}
                      onOpenAnnotator={setAnnotatorArtifact}
                    />
                  </div>
                </div>
              );
            })}
            {(() => {
              return activeConversationId ? (
                <>
                  {/* F5: parou no login → card seguro na conversa atual
                      (chat principal e chat do bot, mesmo componente). */}
                  <SecureCredentialCard
                    conversationId={activeConversationId}
                    preferredBotId={activeConversation?.botId ?? selectedBotId ?? null}
                  />
                  <ComputerInterventionCard
                    conversationId={activeConversationId}
                    preferredBotId={activeConversation?.botId ?? selectedBotId ?? null}
                  />
                </>
              ) : null;
            })()}
            {/* Card do navegador: sessão viva ou ação de navegador no
                turno, com prévia do quadro real (ou "aguardando tela"). */}
            {activeConversationId ? (
              <BrowserSessionCard
                session={browserPresence}
                browserToolExecuting={browserToolExecuting}
                onOpen={() =>
                  router.push(`/navegador?conversa=${encodeURIComponent(activeConversationId)}`)
                }
              />
            ) : null}
            {/* Subagentes ajudando nesta tarefa: só com delegação real
                ligada a esta conversa; sem delegação, nada aparece. */}
            {activeConversationId && !isGuest ? (
              <SubagentActivity conversationId={activeConversationId} />
            ) : null}
            {sending && (!selectedLocalModel || selectedLocalModel === "cloud" || !localTokenReceived) && (
              <div className="flex items-center gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)]/70 px-3 py-2 text-xs text-[var(--text-muted)]">
                <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--selo)]" aria-hidden />
                <span>
                  {selectedLocalModel && selectedLocalModel !== "cloud"
                    ? "Modelo local executando no dispositivo…"
                    : `${activeBot?.name ?? shownAgentName} trabalhando…`}
                </span>
                {(abortController || (selectedLocalModel && selectedLocalModel !== "cloud")) && (
                  <button
                    type="button"
                    onClick={() => void stopAgentExecution()}
                    className="ml-2 min-h-11 px-3 rounded-xl border border-[var(--danger)]/40 text-[var(--danger)] text-xs hover:bg-[var(--danger)]/10 cursor-pointer font-mono"
                  >
                    Cancelar
                  </button>
                )}
              </div>
            )}

            {suggestedPlan && suggestedPlan.stepTitles.length >= 3 ? (
              <div className="rounded-2xl border border-[var(--selo)]/40 bg-[var(--surface)] p-3 space-y-2">
                <div className="text-[11px] font-medium text-[var(--selo)]">
                  Plano sugerido ({suggestedPlan.stepTitles.length} passos)
                </div>
                <ol className="text-[11px] text-[var(--text-secondary)] list-decimal list-inside space-y-0.5">
                  {suggestedPlan.stepTitles.map((t, i) => (
                    <li key={i} className="truncate">{t}</li>
                  ))}
                </ol>
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    disabled={applyingPlan}
                    onClick={() => void applySuggestedPlan()}
                    className="min-h-11 px-4 rounded-xl bg-[var(--selo)] text-[var(--base)] text-xs font-semibold disabled:opacity-40"
                  >
                    {applyingPlan
                      ? "Gravando…"
                      : activeMissionId
                        ? "Aplicar na missão ativa"
                        : "Criar missão e gravar plano"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSuggestedPlan(null)}
                    className="min-h-11 px-4 rounded-xl border border-[var(--border)] text-xs text-[var(--text-muted)]"
                  >
                    Dispensar
                  </button>
                </div>
              </div>
            ) : null}

            {suggestedConnectors.length > 0 ? (
              <div className="flex justify-start">
                <ConnectorActionCard
                  items={suggestedConnectors}
                  onDismiss={() => setSuggestedConnectors([])}
                  onNotify={(msg, type) => addToast(msg, type ?? "info")}
                  onOpenManage={() => {
                    setSuggestedConnectors([]);
                    setIsConnectorsSheetOpen(true);
                  }}
                />
              </div>
            ) : null}


            {suggestedFollowUps.length > 0 ? (
              <FollowUpChips
                items={suggestedFollowUps}
                disabled={sending}
                onDismiss={() => setSuggestedFollowUps([])}
                onSelect={(prompt) => {
                  setSuggestedFollowUps([]);
                  void handleSend(undefined, prompt);
                }}
              />
            ) : null}

            <div ref={messagesEndRef} />
            {showJumpToLatest && (
              <button type="button" onClick={() => scrollToBottom()} className="plutao-stagger-in sticky bottom-2 left-1/2 z-10 mx-auto flex min-h-11 items-center rounded-full border border-[var(--selo)]/50 bg-[var(--surface-elevated)] px-4 text-xs font-semibold text-[var(--selo)] shadow-lg backdrop-blur-md">
                {newMessagesBelow > 0 ? (
                  <>↓ <AnimatedCount value={newMessagesBelow} /> {newMessagesBelow === 1 ? "mensagem nova" : "mensagens novas"}</>
                ) : (
                  "↓ Ir para a mensagem mais recente"
                )}
              </button>
            )}
          </div>
          </>
        )}

        {error && (
          <div className="mb-2 p-3 rounded-xl border border-[var(--danger)]/50 text-[var(--danger)] text-xs flex items-center justify-between gap-2 bg-[var(--surface)] font-mono">
            <span>{error}</span>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  handleSelectCloudModel(null);
                  void regenerateLast();
                }}
                className="min-h-11 px-4 rounded-xl border border-[var(--border)] text-[var(--text-primary)] font-semibold text-xs shrink-0 cursor-pointer"
              >
                Usar Nuvem
              </button>
              <button
                type="button"
                onClick={() => void regenerateLast()}
                className="min-h-11 px-4 rounded-xl bg-[var(--selo)] text-[var(--base)] font-bold text-xs shrink-0 cursor-pointer font-sans"
              >
                Tentar novamente
              </button>
            </div>
          </div>
        )}

        <div className="space-y-2 mb-2">
          <MissionWorkspaceBar
            key={workspaceKey}
            missionId={activeMissionId}
            conversationId={activeConversationId}
            onNotify={(msg, type) => addToast(msg, type ?? "info")}
          />
          <div className="hidden sm:block">
            <AgentComputerPanel
              conversationId={activeConversationId}
              missionId={activeMissionId}
              executing={runPresence.executing}
            />
          </div>
        </div>

        {isGuest && (
          <div className="flex items-center justify-between gap-2 p-2 rounded-xl border border-[var(--success)]/30 bg-[var(--success)]/10 text-xs font-mono">
            <div className="flex items-center gap-2">
              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase bg-[var(--success)]/20 text-[var(--success)]">
                Modo Convidado
              </span>
              <span className="text-[var(--text-secondary)]">
                {guestLimitReached
                  ? "Limite do modo Convidado atingido"
                  : `${guestMessagesRemaining ?? 10} msgs restantes · ${
                      guestSecondsRemaining !== null
                        ? `${Math.floor(guestSecondsRemaining / 60)}m ${guestSecondsRemaining % 60}s`
                        : "15m"
                    }`}
              </span>
            </div>
            <a
              href="/login"
              className="flex min-h-11 items-center px-4 rounded-xl bg-[var(--selo)] text-[var(--base)] font-semibold text-xs hover:opacity-90 transition-opacity"
            >
              Entrar / Criar Conta
            </a>
          </div>
        )}

        {editingMessageId && (
          <div className="flex items-center justify-between gap-2 p-2 rounded-xl border border-[var(--selo)]/40 bg-[var(--surface)] text-xs font-mono">
            <span className="text-[var(--selo)] font-semibold">Editando mensagem do usuário</span>
            <button
              type="button"
              onClick={handleCancelEdit}
              className="px-2 py-0.5 rounded border border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              Cancelar edição
            </button>
          </div>
        )}
        {messages.length > 0 && (
          <div className="text-center text-[11px] text-[var(--text-muted)] py-0.5 pointer-events-none select-none">
            {shownAgentName} é uma IA e pode cometer erros.
          </div>
        )}
        <form onSubmit={handleSend} className="space-y-2 pb-[env(safe-area-inset-bottom)]">
          <PendingApprovalBar
            count={pendingGates.length}
            onAnalyze={() => approvalReview.open()}
          />
          <ApprovalReviewSheet
            gate={approvalReview.reviewGate}
            position={approvalReview.position}
            total={approvalReview.total}
            onClose={approvalReview.close}
            onResolved={(gate, result) =>
              handleGateResolved(gate as PendingWriteGate, result)
            }
          />
          {queue.length > 0 && (
            <ul aria-label="Mensagens na fila" className="space-y-1.5">
              {queue.map((queued, queueIndex) => (
                <li
                  key={queued.id}
                  className="flex items-center justify-between gap-2 p-2.5 rounded-xl border border-[var(--selo)]/40 bg-[var(--surface)]/90 text-xs shadow-sm"
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <span className="shrink-0 px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold bg-[var(--selo)]/15 text-[var(--selo)]">
                      Fila
                    </span>
                    <span className="truncate text-[var(--text-primary)] font-medium">
                      {queuedMessageLabel(queued, queueIndex, queue.length)}
                      {queued.persisted === "tab" ? (
                        <span className="text-[var(--text-muted)]">
                          {" "}
                          ({QUEUE_TAB_FALLBACK_LABEL})
                        </span>
                      ) : null}
                    </span>
                    {queued.artifacts && queued.artifacts.length > 0 && (
                      <span className="shrink-0 text-[10px] text-[var(--text-muted)] font-mono">
                        (+{queued.artifacts.length} {queued.artifacts.length === 1 ? "anexo" : "anexos"})
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0 font-mono text-[11px]">
                    <button
                      type="button"
                      disabled={sendNowInFlight.has(queued.id)}
                      onClick={() => void handleSendNow(queueIndex)}
                      className="flex min-h-11 items-center gap-1 px-4 rounded-xl bg-[var(--selo)] text-[var(--base)] text-xs font-semibold hover:opacity-90 transition-opacity cursor-pointer"
                    >
                      ↑ Enviar agora
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDiscardQueue(queueIndex)}
                      className="min-h-11 px-3 rounded-xl border border-[var(--border)] text-xs text-[var(--text-muted)] hover:text-[var(--danger)] hover:border-[var(--danger)]/50 transition-colors cursor-pointer"
                      title="Descartar mensagem enfileirada"
                    >
                      🗑 Descartar
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {pendingArtifacts.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {pendingArtifacts.map((art) =>
                art.thumbnailUrl ? (
                  <div key={art.id} className="flex items-center gap-2 p-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-xs">
                    <button
                      type="button"
                      onClick={() => setAnnotatorArtifact(art)}
                      className="relative w-12 h-12 rounded-lg overflow-hidden border border-[var(--border)] hover:border-[var(--selo)] transition-colors shrink-0 group/img cursor-pointer"
                      title="Clique para visualizar/anotar"
                    >
                      <img src={art.thumbnailUrl} alt={art.name} className="w-full h-full object-cover" />
                      <span className="absolute inset-0 bg-black/40 opacity-0 group-hover/img:opacity-100 flex items-center justify-center text-xs text-white transition-opacity font-medium">✏️</span>
                    </button>
                    <div className="flex flex-col min-w-0 pr-1">
                      <span className="truncate max-w-[120px] text-xs font-medium text-[var(--text-primary)]">{art.name}</span>
                      <span className="text-[10px] text-[var(--text-muted)] font-mono">{formatFileSize(art.size)}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setPendingArtifacts((p) => p.filter((a) => a.id !== art.id))}
                      className="text-[var(--text-muted)] hover:text-[var(--text-primary)] p-1 text-xs cursor-pointer"
                    >
                      ✕
                    </button>
                  </div>
                ) : (
                  <div key={art.id} className="flex items-center gap-2 px-3 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-xs">
                    <span className="truncate max-w-[140px]">{art.name}</span>
                    <span className="text-[10px] text-[var(--text-muted)] font-mono">{formatFileSize(art.size)}</span>
                    <button type="button" onClick={() => setPendingArtifacts((p) => p.filter((a) => a.id !== art.id))} className="cursor-pointer">✕</button>
                  </div>
                )
              )}
            </div>
          )}
          <ComposerLivePanel />
          <ComposerLiveError />
          <div className="chat-composer relative flex flex-nowrap items-end gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--surface-elevated)]/80 px-1.5 py-1 backdrop-blur-xl transition-colors focus-within:border-[var(--selo)]/50">
            <input
              type="file"
              ref={fileInputRef}
              onChange={(e) => void handleFileSelect(e)}
              multiple
              accept=".md,.markdown,.txt,.csv,.html,.htm,.css,.json,.js,.ts,.jsx,.tsx,.py,.log,.xml,.yaml,.yml,.pdf,.xlsx,image/*"
              className="hidden"
            />
            <ChatAttachMenu
              disabled={sending}
              onOpenFiles={() => fileInputRef.current?.click()}
              onPasteLongText={() => setIsLongInputModalOpen(true)}
              onOpenConnectors={() => setIsConnectorsSheetOpen(true)}
            />
            <textarea
              ref={textareaRef}
              rows={1}
              value={inputMessage}
              onChange={(e) => {
                inputMessageRef.current = e.target.value;
                setInputMessage(e.target.value);
              }}
              onKeyDown={handleKeyDown}
              enterKeyHint="send"
              aria-label={`Mensagem para ${activeBot?.name ?? shownAgentName}`}
              placeholder={
                guestLimitReached
                  ? "Limite do modo Convidado atingido. Faça login para continuar."
                  : queue.length >= COMPOSER_QUEUE_MAX
                    ? "Aguarde o Plutão responder…"
                    : runPresence.executing
                      ? "Executando… digite e toque em Enfileirar para a próxima"
                      : pendingArtifacts.length
                      ? "Instrução sobre o arquivo…"
                      : `Mensagem para ${activeBot?.name ?? shownAgentName}…`
              }
              disabled={guestLimitReached || queue.length >= COMPOSER_QUEUE_MAX}
              className="min-h-[44px] min-w-0 max-h-[320px] flex-1 resize-none bg-transparent px-1 py-2 text-base leading-6 placeholder:text-[var(--text-muted)] focus:outline-none disabled:opacity-50"
            />
            {/* Botão único à direita (Jadiel, 2026-12-18): vazio grava
                (ditado real), digitando envia, executando para. Sem
                microfone separado; ligação por voz fica no topo. */}
            {!inputMessage.trim() && pendingArtifacts.length === 0 && !runPresence.executing ? (
              <ComposerMicButton disabled={guestLimitReached || queue.length >= COMPOSER_QUEUE_MAX} />
            ) : (
              <SendMessageButton
                isProcessing={runPresence.executing}
                hasDraft={Boolean(inputMessage.trim()) || pendingArtifacts.length > 0}
                onStop={() => void stopAgentExecution()}
                disabled={guestLimitReached || queue.length >= COMPOSER_QUEUE_MAX || (!inputMessage.trim() && pendingArtifacts.length === 0)}
              />
            )}
          </div>
          {showLongInputHint && (
            <div className="flex items-center justify-between gap-2 p-2 rounded-xl border border-[var(--selo)]/30 bg-[var(--selo)]/10 text-xs">
              <span>Texto longo detectado. Salvar como arquivo antes de enviar?</span>
              <button type="button" onClick={() => setIsLongInputModalOpen(true)} className="px-3 py-1 rounded-lg bg-[var(--selo)] text-[var(--base)] font-semibold">
                Salvar arquivo
              </button>
            </div>
          )}
        </form>
      </main>

      {guestLimitReached && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-end justify-center p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:items-center">
          <div className="plutao-sheet-up max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] p-6 text-center space-y-5 shadow-2xl">
            <div className="mx-auto flex h-12 w-12 items-center justify-center">
              <PersonaAvatar avatar={agentAvatar} size={56} state="wave" fallbackLabel={shownAgentName} />
            </div>
            <div className="space-y-2">
              <h3 className="text-lg font-semibold text-[var(--text-primary)]">
                Limite do Modo Convidado atingido
              </h3>
              <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                Você atingiu o limite de 10 mensagens ou 15 minutos do modo convidado.
                Crie sua conta ou faça login para continuar usando o Plutão sem interrupções e preservar seu histórico.
              </p>
            </div>
            <div className="flex flex-col gap-2.5 pt-2">
              <a
                href="/api/auth/google/authorize"
                className="flex min-h-11 items-center justify-center gap-2 w-full px-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text-primary)] font-semibold text-xs hover:bg-[var(--base)] transition-colors"
              >
                <span>Continuar com Google</span>
              </a>
              <a
                href="/api/auth/github/authorize"
                className="flex min-h-11 items-center justify-center gap-2 w-full px-4 rounded-xl bg-[var(--mid)] text-[var(--text-primary)] font-semibold text-xs hover:bg-[var(--surface)] transition-colors"
              >
                <span>Continuar com GitHub</span>
              </a>
              <a
                href="/login"
                className="flex min-h-11 w-full items-center justify-center px-4 rounded-xl border border-[var(--border)] text-[var(--text-secondary)] font-medium text-xs hover:bg-[var(--base)] transition-colors"
              >
                Entrar com e-mail e senha
              </a>
            </div>
          </div>
        </div>
      )}

      
      <ConfirmDialog
        open={isClearModalOpen}
        title="Limpar esta conversa da tela?"
        detail={{
          does: "Fecha a conversa atual e apaga a cópia local desta sessão neste aparelho.",
          doesNot: "Não exclui a conversa salva na sua conta — ela continua no histórico.",
          target: "Conversa aberta no chat",
          reversible: true,
          reversibleNote: "é só reabrir pelo histórico",
          requestedBy: "Você, no chat",
        }}
        confirmLabel="Limpar da tela"
        danger={false}
        onConfirm={() => {
          void selectConversation(null);
          if (userEmail) localStorage.removeItem(`plutao_chat_${userEmail}`);
          setIsClearModalOpen(false);
          addToast("Conversa limpa da tela. O histórico salvo continua lá.", "success");
        }}
        onCancel={() => setIsClearModalOpen(false)}
      />
      <LongInputModal
        isOpen={isLongInputModalOpen}
        initialText={inputMessage}
        onClose={() => setIsLongInputModalOpen(false)}
        onConfirmTransform={handleConfirmTransform}
        onOpenFileSelector={() => fileInputRef.current?.click()}
        onError={(msg) => addToast(msg, "error")}
      />
      <ConnectorsSheet
        open={isConnectorsSheetOpen}
        onClose={() => setIsConnectorsSheetOpen(false)}
      />
      <ImageAnnotatorModal
        artifact={annotatorArtifact}
        onClose={() => setAnnotatorArtifact(null)}
        onSaveAnnotatedCopy={(newArtifact) => {
          setPendingArtifacts((prev) => [...prev, newArtifact]);
          addToast(`Cópia anotada "${newArtifact.name}" anexada`, "success");
        }}
        activeMissionId={activeMissionId}
        onError={(msg) => addToast(msg, "error")}
      />
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
  </div>
  );
}

export default function ChatPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto min-h-dvh w-full max-w-4xl p-4 pt-[calc(1rem+env(safe-area-inset-top))]" role="status" aria-label="Carregando chat">
          <SkeletonList rows={4} />
        </div>
      }
    >
      <ChatPageInner />
    </Suspense>
  );
}
