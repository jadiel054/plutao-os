"use client";
/**
 * Conversa reutilizável do bot (Sala do Bot, PR2).
 *
 * Extraída como componente próprio para a sala do bot ter chat de
 * verdade no ambiente dele — sem depender do /chat genérico do Nix
 * (que continua intacto). Mesma conversa de trabalho do bot: resolve
 * pela sessão/computador do bot (`/api/bots/[id]/computer` → chat.id),
 * carrega o histórico persistido e envia pela mesma rota `/api/chat`
 * com botId + conversationId, para chat e computador nunca divergirem.
 * Card seguro de login aparece nesta conversa quando o bot para num
 * login. JSON cru de ferramenta nunca é renderizado como resposta.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { LongInputModal, type ArtifactRef } from "@/components/LongInputModal";
import { SecureCredentialCard } from "@/components/SecureCredentialCard";
import { ComputerInterventionCard } from "@/components/ComputerInterventionCard";
import { BotAvatar } from "@/components/bots/BotAvatar";
import { isStopAbort, STOP_RESUME_MESSAGE } from "@/lib/chat/stopAbort";
import { redactSecrets } from "@/lib/security/credentials";
import { EMPTY_DONE_NAMED_MESSAGE } from "@/lib/chat/emptyAnswer";
import { COMPOSER_QUEUE_MAX, queuedMessageLabel } from "@/lib/chat/composerQueue";
import {
  canDispatchQueuedNow,
  claimServerQueueItem,
  deleteServerQueueItem,
  fetchServerQueue,
  mergeServerQueueItems,
  postChatStop,
  prePersistUserMessage,
  postServerQueueItem,
  queueHeldNote,
  QUEUE_CLAIM_FAILED_MESSAGE,
  QUEUE_CLAIM_TAKEN_MESSAGE,
  QUEUE_TAB_FALLBACK_LABEL,
  QUEUE_TAB_FALLBACK_TOAST,
  stopMessageToAppend,
  stopOutcomeMessage,
  type QueuePersistence,
} from "@/lib/chat/serverQueue";
import { humanizeActivityText } from "@/lib/chat/humanizeActivity";
import {
  deriveComputerPresence,
  presenceObjectiveLabel,
  runOriginLabel,
} from "@/lib/computer/sessionPhase";
import { announceGateChanged, usePendingGate } from "./usePendingGate";
import { PendingApprovalBar } from "@/components/PendingApprovalBar";
import {
  ApprovalReviewSheet,
  useApprovalReview,
  type ApprovalReviewGate,
} from "@/components/ApprovalReview";

/** Campos aditivos do DTO do gate (presença/origem; card ignora). */
type GateDtoExtra = {
  source?: "conversation" | "bot" | null;
  hasStepAfterGateClose?: boolean | null;
};

export type BotConversationProps = {
  botId: string;
  botName?: string;
  botAvatar?: string | null;
  botAvatarUrl?: string | null;
  /** Conversa de trabalho já conhecida; sem ela, resolve pelo bot. */
  conversationId?: string | null;
  /** Dentro da sala (composer fixo embaixo) vs. página cheia. */
  embedded?: boolean;
};

type ChatMessage = { id: string; role: "user" | "assistant"; content: string };

type QueuedBotMessage = {
  /** clientId local (idempotência no servidor). */
  id: string;
  text: string;
  conversationId: string | null;
  /** Id do item no servidor, quando a fila confirmou a gravação. */
  serverId?: string;
  persisted: QueuePersistence;
  artifacts?: ArtifactRef[];
};

/** JSON cru/termo interno nunca vai para a tela (humanizador central). */
export function humanizeAssistantContent(content: string): string {
  return humanizeActivityText(content);
}

export function BotConversation({
  botId,
  botName,
  botAvatar,
  botAvatarUrl,
  conversationId: givenConversationId,
  embedded = true,
}: BotConversationProps) {
  const [conversationId, setConversationId] = useState<string | null>(
    givenConversationId ?? null
  );
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  // Texto grande vira anexo também na sala (método do Jadiel, igual ao
  // chat principal): nunca erro de 4000 travando o fluxo.
  const [pendingArtifacts, setPendingArtifacts] = useState<ArtifactRef[]>([]);
  const [longInputOpen, setLongInputOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Raciocínio vivo + timeline (padrão Kimi): passos reais do loop em
  // pt-BR enquanto executa; fila de mensagens durante a execução; stop.
  const [liveSteps, setLiveSteps] = useState<string[]>([]);
  // Item da fila captura a conversa de origem ao enfileirar — o
  // despacho não pode cair numa conversa trocada no meio da execução.
  const [queue, setQueue] = useState<QueuedBotMessage[]>([]);
  const queueRef = useRef<QueuedBotMessage[]>([]);
  queueRef.current = queue;
  // Gravação da fila no servidor em andamento por item: o despacho
  // espera ela concluir para poder fazer claim (nunca duplicar).
  const queueSyncRef = useRef(new Map<string, Promise<string | null>>());
  const [notice, setNotice] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const sendingRef = useRef(false);
  sendingRef.current = sending;
  // Refs síncronos: Enter/clique repetido antes do re-render não pode
  // duplicar mensagem nem ler histórico/draft velhos (closure).
  const messagesRef = useRef<ChatMessage[]>([]);
  messagesRef.current = messages;
  const draftRef = useRef("");
  const queueHoldRef = useRef(false);
  const sendNowInFlightRef = useRef(new Set<string>());
  const [sendNowInFlight, setSendNowInFlight] = useState<ReadonlySet<string>>(new Set());
  const stoppedTurnRef = useRef<number | null>(null);
  // Latch pós-stop: TODOS os runs parados aqui (conversa + bot) não
  // voltam a "trabalhando" por poll velho entre o clique e a
  // releitura do gate (fantasma) — um run só não cobria o run do bot
  // em outra conversa que o poll seguinte trazia.
  const [stoppedRunIds, setStoppedRunIds] = useState<ReadonlySet<string>>(
    new Set()
  );
  // Presença única (Fatia D): gate/run por identidade, não só o turno
  // local — sem turno, bot parado em login não é "pronto".
  const {
    dto: gateDto,
    loaded: gateLoaded,
    refresh: refreshGate,
  } = usePendingGate(conversationId, botId);
  const gateExtra = gateDto as (typeof gateDto & GateDtoExtra) | null;
  const runLatchedStopped = Boolean(
    gateDto?.run?.id && stoppedRunIds.has(gateDto.run.id)
  );
  const presence = deriveComputerPresence({
    runStatus: runLatchedStopped ? null : (gateDto?.run?.status ?? null),
    gatePending: !runLatchedStopped && Boolean(gateDto?.gate),
    waitingLogin: !runLatchedStopped && Boolean(gateDto?.gate),
    gateKind: runLatchedStopped ? null : (gateDto?.gate?.kind ?? null),
    gatePlatform: gateDto?.gate?.platform ?? null,
    lastGateClosed: gateDto?.lastGateClosed ?? null,
    hasStepAfterGateClose: gateExtra?.hasStepAfterGateClose ?? undefined,
    loaded: gateLoaded,
    executing: sending,
  });
  // Guards leem a presença derivada (não o status cru): fantasma
  // pós-cancelamento/stop não enfileira nem segura despacho.
  const presenceExecutingRef = useRef(false);
  presenceExecutingRef.current = presence.executing;
  const gateLoadedRef = useRef(false);
  gateLoadedRef.current = gateLoaded;
  // Tarefa pedida no chat principal aparecendo na sala: origem nomeada.
  const originLabel = runOriginLabel({
    source: gateExtra?.source,
    runConversationId: gateDto?.run?.conversationId,
    currentConversationId: conversationId,
  });
  const objectiveLabel = presenceObjectiveLabel(
    gateDto?.run?.objective,
    originLabel
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  // Confirmação na sala também: barra + folha na conversa (fora dela,
  // o toast global cobre — spec do Jadiel).
  const [writeGates, setWriteGates] = useState<ApprovalReviewGate[]>([]);
  const approvalReview = useApprovalReview(writeGates);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/gates", { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as { gates?: ApprovalReviewGate[] };
        if (alive) setWriteGates(Array.isArray(data.gates) ? data.gates : []);
      } catch { /* mantém a última lista */ }
    };
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 15000);
    return () => { alive = false; clearInterval(timer); };
  }, []);

  const loadMessages = useCallback(async (id: string) => {
    const res = await fetch(`/api/conversations/${encodeURIComponent(id)}/messages`, {
      cache: "no-store",
    });
    if (!res.ok) throw new Error("Não consegui carregar a conversa deste bot.");
    const data = (await res.json()) as {
      messages?: Array<{ id: string; role: string; content: string }>;
    };
    setMessages(
      (data.messages ?? [])
        .filter((m) => m.role === "user" || m.role === "assistant")
        .map((m) => ({
          id: m.id,
          role: m.role as "user" | "assistant",
          content:
            m.role === "assistant" ? humanizeAssistantContent(m.content) : m.content,
        }))
    );
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        let id = givenConversationId ?? null;
        if (!id) {
          const res = await fetch(`/api/bots/${encodeURIComponent(botId)}/computer`, {
            cache: "no-store",
          });
          if (res.ok) {
            const data = (await res.json()) as {
              chat?: { id?: unknown } | null;
              computer?: { conversationId?: unknown } | null;
            };
            // Fatia D: conversa da sessão viva vence a mais recente
            // por updatedAt — sala, quadro, gate e checkpoint na
            // mesma conversa (antes falar no principal trocava a sala).
            id =
              typeof data.computer?.conversationId === "string"
                ? data.computer.conversationId
                : typeof data.chat?.id === "string"
                  ? data.chat.id
                  : null;
          }
        }
        if (!alive) return;
        setConversationId(id);
        if (id) {
          await loadMessages(id);
          // Fila do servidor (Fatia E): sobrevive a reload e volta
          // rotulada "na fila: …"; o despacho faz claim antes.
          const serverQueue = await fetchServerQueue(id);
          if (alive && serverQueue.ok && serverQueue.value.length > 0) {
            setQueue((prev) =>
              mergeServerQueueItems(prev, serverQueue.value, (item) => ({
                // Identidade é o clientId: usar o id da linha fazia o
                // steer pós-reload inserir uma segunda linha (duplicada).
                id: item.clientId ?? item.id,
                text: item.text,
                conversationId: id,
                serverId: item.id,
                persisted: "server" as const,
              }))
            );
          }
        }
      } catch (err) {
        if (alive) {
          setError(err instanceof Error ? err.message : "Falha ao abrir a conversa.");
        }
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [botId, givenConversationId, loadMessages]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, sending]);

  const turnRef = useRef(0);
  const steerAbortTurnRef = useRef<number | null>(null);
  const dispatchingRef = useRef(false);

  /** Enfileira durante a execução: grava no servidor (fallback de aba nomeado). */
  function enqueueDraft() {
    const raw = draftRef.current.trim();
    if (!raw && pendingArtifacts.length === 0) return;
    if (raw.length > 4000) {
      setLongInputOpen(true);
      return;
    }
    if (queueRef.current.length >= COMPOSER_QUEUE_MAX) {
      setNotice(
        `Fila cheia (${COMPOSER_QUEUE_MAX} mensagens) — aguarde o turno terminar ou descarte uma da fila.`
      );
      return;
    }
    // Mesma redação de segredo do chat principal, antes de gravar.
    const redacted = redactSecrets(raw);
    if (redacted.hadSecrets) {
      setNotice(
        "Credencial detectada e mascarada antes de enfileirar. Use Conectores para ligar APIs e revogue a chave se vazou em texto claro."
      );
    }
    // Enfileirar de novo é pedido novo do usuário: libera a fila
    // segurada pelo stop anterior, senão ela nunca drenava ao fim da
    // execução seguinte (hold só caía no envio direto/steer).
    queueHoldRef.current = false;
    const item: QueuedBotMessage = {
      id: crypto.randomUUID(),
      text: redacted.text || "Leia o arquivo anexado e siga a instrução dele.",
      conversationId,
      persisted: "tab",
      artifacts: pendingArtifacts.length > 0 ? pendingArtifacts : undefined,
    };
    setPendingArtifacts([]);
    queueRef.current = [...queueRef.current, item];
    setQueue(queueRef.current);
    draftRef.current = "";
    setDraft("");
    if (!conversationId) {
      setNotice(QUEUE_TAB_FALLBACK_TOAST);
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
      setNotice(QUEUE_TAB_FALLBACK_TOAST);
      return null;
    });
    queueSyncRef.current.set(item.id, sync);
    void sync.finally(() => queueSyncRef.current.delete(item.id));
  }

  /**
   * Despacho da fila: claim no servidor ANTES de enviar. Claim
   * recusado = outra aba/aparelho assumiu (remove sem duplicar);
   * claim sem resposta = continua na fila, sem despacho duplicado.
   */
  async function dispatchNextQueued() {
    // Execução efetiva (presença) ou leitura do run ainda desconhecida:
    // fila espera, não despacha turno paralelo por cima da execução.
    if (
      dispatchingRef.current ||
      !canDispatchQueuedNow({
        runReadingKnown: gateLoadedRef.current,
        hasConversation: Boolean(conversationId),
        executing: sendingRef.current || presenceExecutingRef.current,
        held: queueHoldRef.current,
      })
    )
      return;
    const next = queueRef.current[0];
    if (!next) return;
    dispatchingRef.current = true;
    try {
      const pendingSync = queueSyncRef.current.get(next.id);
      const syncedServerId = pendingSync ? await pendingSync : null;
      const serverId = next.serverId ?? syncedServerId ?? undefined;
      if (serverId && next.conversationId) {
        const claim = await claimServerQueueItem({
          conversationId: next.conversationId,
          itemId: serverId,
        });
        if (claim.kind === "taken") {
          queueRef.current = queueRef.current.filter((queued) => queued.id !== next.id);
          setQueue(queueRef.current);
          setNotice(QUEUE_CLAIM_TAKEN_MESSAGE);
          return;
        }
        if (claim.kind === "failed") {
          setNotice(QUEUE_CLAIM_FAILED_MESSAGE);
          return;
        }
      }
      queueRef.current = queueRef.current.filter((queued) => queued.id !== next.id);
      setQueue(queueRef.current);
      await send(next.text, next.conversationId, { alreadyPersisted: Boolean(serverId), artifacts: next.artifacts, clientId: next.id });
    } finally {
      dispatchingRef.current = false;
    }
  }

  /** Espera o turno abortado assentar (teto curto; fencing é no servidor). */
  async function waitTurnSettle(timeoutMs = 600) {
    const deadline = Date.now() + timeoutMs;
    while (sendingRef.current && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  /**
   * "Enviar agora" = steer: POST steer + claim + aborta o turno,
   * espera assentar e despacha. Reentrada (clique repetido durante o
   * steer/claim) é barrada: antes o segundo clique reinseria a
   * promovida, abortava o turno promovido e duplicava a mensagem,
   * perdendo a tarefa em execução.
   */
  async function sendNow(item: QueuedBotMessage) {
    if (sendNowInFlightRef.current.has(item.id) || dispatchingRef.current) return;
    sendNowInFlightRef.current.add(item.id);
    setSendNowInFlight(new Set(sendNowInFlightRef.current));
    dispatchingRef.current = true;
    try {
      const pendingSync = queueSyncRef.current.get(item.id);
      const syncedServerId = pendingSync ? await pendingSync : null;
      let serverId = item.serverId ?? syncedServerId ?? undefined;
      if (item.conversationId) {
        const steer = await postServerQueueItem({
          conversationId: item.conversationId,
          text: item.text,
          mode: "steer",
          clientId: item.id,
        });
        if (steer.ok) {
          serverId = steer.value.item.id;
        } else if (serverId) {
          setNotice(QUEUE_CLAIM_FAILED_MESSAGE);
          return;
        } else {
          setNotice(QUEUE_TAB_FALLBACK_TOAST);
        }
        if (serverId) {
          const claim = await claimServerQueueItem({
            conversationId: item.conversationId,
            itemId: serverId,
          });
          if (claim.kind === "taken") {
            queueRef.current = queueRef.current.filter((queued) => queued.id !== item.id);
            setQueue(queueRef.current);
            setNotice(QUEUE_CLAIM_TAKEN_MESSAGE);
            return;
          }
          if (claim.kind === "failed") {
            setNotice(QUEUE_CLAIM_FAILED_MESSAGE);
            return;
          }
        }
      }
      queueRef.current = queueRef.current.filter((queued) => queued.id !== item.id);
      setQueue(queueRef.current);
      queueHoldRef.current = false;
      if (sendingRef.current) {
        // Aborta o turno atual sem fechar gate pendente (o card seguro
        // continua na conversa); espera assentar para o novo turno não
        // correr em paralelo com o antigo nem ler histórico velho.
        steerAbortTurnRef.current = turnRef.current;
        abortRef.current?.abort();
        await waitTurnSettle();
      }
      setNotice(
        gateDto?.gate
          ? "Redirecionei para a sua mensagem nova — a tarefa anterior ficou no histórico e a espera de login continua aberta no card seguro."
          : "Redirecionei para a sua mensagem nova — a tarefa anterior ficou registrada no histórico."
      );
      await send(item.text, item.conversationId, { alreadyPersisted: Boolean(serverId), artifacts: item.artifacts, clientId: item.id });
    } finally {
      dispatchingRef.current = false;
      sendNowInFlightRef.current.delete(item.id);
      setSendNowInFlight(new Set(sendNowInFlightRef.current));
    }
  }

  function discardQueued(item: QueuedBotMessage) {
    queueRef.current = queueRef.current.filter((queued) => queued.id !== item.id);
    setQueue(queueRef.current);
    if (!item.conversationId) return;
    const conversationId = item.conversationId;
    const pendingSync = queueSyncRef.current.get(item.id);
    void (async () => {
      const serverId = item.serverId ?? (pendingSync ? await pendingSync : null);
      if (!serverId) return;
      const result = await deleteServerQueueItem({
        conversationId,
        itemId: serverId,
      });
      if (!result.ok) {
        setNotice(
          "Descartei aqui, mas não consegui apagar a mensagem da fila no servidor — ela pode reaparecer ao recarregar a sala."
        );
      }
    })();
  }

  async function send(
    rawText?: string,
    originConversationId?: string | null,
    opts: { alreadyPersisted?: boolean; artifacts?: ArtifactRef[]; clientId?: string } = {}
  ) {
    const raw = (rawText ?? draftRef.current).trim();
    if (!raw && !(opts.artifacts?.length || pendingArtifacts.length)) return;
    if (rawText === undefined && raw.length > 4000) {
      setLongInputOpen(true);
      return;
    }
    if (
      rawText === undefined &&
      (sendingRef.current || presenceExecutingRef.current)
    ) {
      enqueueDraft();
      return;
    }
    // Mesma redação de segredo do chat principal, também no envio direto.
    const redacted = redactSecrets(raw);
    if (redacted.hadSecrets) {
      setNotice(
        "Credencial detectada e mascarada. Use Conectores para ligar APIs e revogue a chave se vazou em texto claro."
      );
    }
    const artifacts = opts.artifacts ?? pendingArtifacts;
    const text =
      redacted.text ||
      "Leia o arquivo anexado e siga a instrução dele.";
    const turn = ++turnRef.current;
    setSending(true);
    sendingRef.current = true;
    setError(null);
    setLiveSteps([]);
    if (rawText === undefined) {
      draftRef.current = "";
      setDraft("");
      setPendingArtifacts([]);
    }
    queueHoldRef.current = false;
    const userMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: "user",
      content:
        artifacts.length > 0
          ? `${text}\n${artifacts.map((a) => `[Arquivo anexado: ${a.name}]`).join("\n")}`
          : text,
    };
    const historyWithUser = [...messagesRef.current, userMsg];
    messagesRef.current = historyWithUser;
    setMessages((prev) =>
      prev.some((m) => m.id === userMsg.id) ? prev : [...prev, userMsg]
    );
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      // Despacho da fila vai para a conversa de origem capturada.
      let id = originConversationId ?? conversationId;
      if (!id) {
        const createRes = await fetch("/api/conversations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: text.slice(0, 80), botId }),
        });
        const createData = (await createRes.json().catch(() => ({}))) as {
          conversation?: { id?: string };
        };
        if (!createRes.ok || !createData.conversation?.id) {
          throw new Error("Não consegui criar a conversa deste bot.");
        }
        id = createData.conversation.id;
        setConversationId(id);
      }
      // Turno idempotente (PR-2): clientId do corpo = o da
      // pré-gravação. Direto é o id da mensagem nova; fila/steer já
      // pré-gravados é o id do item (opts.clientId).
      const turnClientId = opts.alreadyPersisted ? opts.clientId : userMsg.id;
      // Mensagem gravada no histórico ANTES de executar: abort/stop/
      // steer não apagam mais a tarefa da conversa.
      if (!opts.alreadyPersisted && id) {
        const persisted = await prePersistUserMessage({
          conversationId: id,
          text,
          clientId: userMsg.id,
        });
        if (!persisted) {
          setNotice(
            "Não consegui gravar sua mensagem no histórico antes de executar — se interromper, ela pode não ficar registrada; a execução segue."
          );
        }
      }
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          messages: historyWithUser.slice(-32).map((m) => ({
            role: m.role,
            content: m.content,
          })),
          conversationId: id,
          botId,
          stream: true,
          artifactIds: artifacts.map((a) => a.id),
          clientId: turnClientId ?? null,
        }),
      });

      let reply = "";
      let receivedDone = false;
      const isSse = res.headers?.get("content-type")?.includes("text/event-stream");
      if (isSse && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            // Resto do buffer é evento válido sem \n\n final (o
            // `done` pode estar aqui) — processar, nunca descartar.
            buffer += decoder.decode();
            if (!buffer.trim()) break;
          } else {
            buffer += decoder.decode(value, { stream: true });
          }
          const parts = buffer.split("\n\n");
          buffer = done ? "" : (parts.pop() ?? "");
          for (const part of parts) {
            let eventName = "message";
            let dataStr = "";
            for (const line of part.split("\n")) {
              if (line.startsWith("event: ")) eventName = line.slice(7).trim();
              else if (line.startsWith("data: ")) dataStr = line.slice(6).trim();
            }
            if (!dataStr) continue;
            try {
              const parsed = JSON.parse(dataStr) as Record<string, unknown>;
              if (eventName === "reasoning_step" && typeof parsed.text === "string") {
                const stepText = humanizeAssistantContent(parsed.text);
                setLiveSteps((prev) =>
                  prev.includes(stepText) ? prev : [...prev.slice(-11), stepText]
                );
              } else if (
                eventName === "tool_result" &&
                typeof parsed.summaryOutput === "string" &&
                parsed.summaryOutput.trim()
              ) {
                // Passo real do navegador (clique/navegação) na timeline
                // da sala — antes só o raciocínio genérico aparecia.
                const stepText = humanizeAssistantContent(parsed.summaryOutput.trim());
                setLiveSteps((prev) =>
                  prev.includes(stepText) ? prev : [...prev.slice(-11), stepText]
                );
              } else if (eventName === "content_delta" && typeof parsed.text === "string") {
                reply += parsed.text;
              } else if (eventName === "done") {
                receivedDone = true;
                if (typeof parsed.full === "string" && parsed.full) reply = parsed.full;
                if (typeof parsed.conversationId === "string") {
                  setConversationId(parsed.conversationId);
                }
                if (Array.isArray(parsed.steps)) {
                  const details = parsed.steps
                    .filter((st): st is string => typeof st === "string" && st.trim().length > 0)
                    .map((st) => humanizeAssistantContent(st.trim()));
                  if (details.length > 0) {
                    setLiveSteps((prev) => {
                      const merged = [...prev];
                      for (const detail of details) {
                        if (!merged.includes(detail)) merged.push(detail);
                      }
                      return merged.slice(-12);
                    });
                  }
                }
              } else if (eventName === "error") {
                throw new Error(
                  typeof parsed.error === "string" ? parsed.error : "Falha ao executar."
                );
              }
            } catch (err) {
              if (err instanceof Error && eventName === "error") throw err;
              /* evento parcial: ignora */
            }
          }
        }
      } else {
        const data = (await res.json().catch(() => ({}))) as {
          message?: { content?: string };
          conversationId?: string;
          error?: string;
        };
        if (!res.ok) {
          throw new Error(
            typeof data.error === "string" && data.error
              ? data.error
              : "Não consegui enviar agora. Tente de novo."
          );
        }
        if (data.conversationId) setConversationId(data.conversationId);
        reply = data.message?.content ?? "";
        receivedDone = true;
      }
      if (isSse && !receivedDone && !reply.trim()) {
        // EOF sem conclusão e sem resposta: erro nomeado com
        // recuperação, nunca "Feito." inventado (bateria C, sala).
        throw new Error(
          "A conexão encerrou antes da resposta concluir — sua mensagem ficou na conversa; peça para continuar que eu retomo a tarefa."
        );
      }
      setMessages((prev) => [
        ...prev,
        {
          id: `reply-${Date.now()}`,
          role: "assistant",
          // Done vazio não vira "Feito." sem conteúdo (Fatia E):
          // mensagem nomeada com recuperação.
          content: humanizeAssistantContent(reply) || EMPTY_DONE_NAMED_MESSAGE,
        },
      ]);
    } catch (err) {
      if (
        steerAbortTurnRef.current === turn &&
        isStopAbort(err, controller.signal.aborted)
      ) {
        // "Enviar agora" abortou este turno: o novo já assumiu, sem
        // mensagem de parada no meio da conversa.
        steerAbortTurnRef.current = null;
      } else if (stoppedTurnRef.current === turn && isStopAbort(err, controller.signal.aborted)) {
        // stop() já nomeou a parada (gate/fila) no aviso — sem
        // mensagem genérica duplicada na conversa.
        stoppedTurnRef.current = null;
      } else if (isStopAbort(err, controller.signal.aborted)) {
        setMessages((prev) => [
          ...prev,
          {
            id: `reply-${Date.now()}`,
            role: "assistant",
            content: STOP_RESUME_MESSAGE,
          },
        ]);
      } else {
        setError(
          err instanceof Error && /network error|failed to fetch|load failed/i.test(err.message)
            ? "A conexão caiu no meio do turno — sua mensagem ficou na conversa; peça para continuar que eu retomo a tarefa."
            : err instanceof Error
              ? err.message
              : "Falha ao enviar."
        );
      }
    } finally {
      // Turno antigo abortado pelo steer não apaga o estado do novo.
      if (turnRef.current === turn) {
        abortRef.current = null;
        setSending(false);
        sendingRef.current = false;
        // Fim do turno relê gate/run na hora: sem isso a presença
        // seguia "executando" pelo poll velho (até 4s) e a fila da
        // sala não drenava — o efeito de despacho via executing=true.
        void refreshGate();
      }
    }
  }

  // Fila: terminou o passo atual, a próxima mensagem sai sozinha
  // (claim no servidor antes; ver dispatchNextQueued).
  useEffect(() => {
    if (sending || queue.length === 0 || loading) return;
    if (presence.executing) return;
    // gateLoaded na dependência: despacho segurado pela leitura
    // desconhecida retoma quando a primeira leitura volta.
    if (conversationId && !gateLoaded) return;
    void dispatchNextQueued();
    // gateDto run id/status nas deps: a transição do run do servidor
    // (running→terminal/ausente, ou troca de run) reavalia o despacho
    // mesmo quando presence.executing não muda de valor entre polls.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    sending,
    queue,
    loading,
    presence.executing,
    gateLoaded,
    conversationId,
    gateDto?.run?.id,
    gateDto?.run?.status,
  ]);

  async function stop() {
    stoppedTurnRef.current = turnRef.current;
    queueHoldRef.current = true;
    // Latch otimista no run que a tela lia: presença/compositor param
    // na hora, sem esperar o poll confirmar (fantasma pós-stop).
    const optimisticRunId = gateDto?.run?.id ?? null;
    if (optimisticRunId) {
      setStoppedRunIds((prev) => new Set(prev).add(optimisticRunId));
    }
    abortRef.current?.abort();
    setSending(false);
    sendingRef.current = false;
    if (!conversationId) {
      setNotice(
        stopOutcomeMessage(
          { kind: "not_stopped", status: null },
          { queuedHeld: queueRef.current.length }
        )
      );
      return;
    }
    const outcome = await postChatStop({
      conversationId,
      botId,
      executionInFlight: true,
      objectiveHint: gateDto?.run?.objective ?? null,
    });
    if (outcome.kind === "failed") {
      // Parada não confirmada: latch otimista cai, presença volta à verdade.
      if (optimisticRunId) {
        setStoppedRunIds((prev) => {
          const next = new Set(prev);
          next.delete(optimisticRunId);
          return next;
        });
      }
    } else {
      // Latch cobre TODOS os runs que o servidor parou (runIds).
      const stoppedIds = outcome.runIds?.length
        ? outcome.runIds
        : outcome.runId
          ? [outcome.runId]
          : [];
      if (stoppedIds.length > 0) {
        setStoppedRunIds((prev) => new Set([...prev, ...stoppedIds]));
      }
    }
    // Aviso gravado no servidor entra na conversa uma vez só (id da
    // linha; reload traz o mesmo) — notice fica só com o transitório.
    const append = stopMessageToAppend(outcome);
    if (append) {
      if (!messagesRef.current.some((m) => m.id === append.id)) {
        const stopMsg: ChatMessage = {
          id: append.id,
          role: "assistant",
          content: append.content,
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
      setNotice(notes.length > 0 ? notes.join(" ") : null);
    } else {
      setNotice(
        stopOutcomeMessage(outcome, {
          queuedHeld: queueRef.current.length,
          objective: gateDto?.run?.objective ?? null,
        })
      );
    }
    // Todas as superfícies relêem gate/run na hora (card, quadro,
    // Escritório) — nada de "esperando/trabalhando" até o próximo poll.
    announceGateChanged(conversationId);
    void refreshGate();
  }

  return (
    <section
      data-testid="bot-conversation"
      aria-label={`Conversa com ${botName ?? "o bot"}`}
      className={`flex min-h-0 flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] ${
        embedded ? "h-[calc(100dvh-16rem)] min-h-[24rem] lg:h-[calc(100dvh-14rem)]" : "h-full"
      }`}
    >
      <div className="flex items-center gap-3 border-b border-[var(--border)] px-4 py-3">
        <BotAvatar
          name={botName ?? "Bot"}
          avatar={botAvatar}
          avatarUrl={botAvatarUrl ?? null}
          size={44}
          state={
            presence.waitingLogin
              ? "waiting"
              : presence.executing
                ? "working"
                : "idle"
          }
        />
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-[var(--text-primary)]">
            {botName ?? "Bot"}
          </p>
          <p className="truncate text-xs text-[var(--text-muted)]" aria-live="polite">
            {presence.waitingLogin
              ? originLabel && objectiveLabel
                ? `${presence.label} · ${objectiveLabel}`
                : presence.label
              : sending
                ? (liveSteps[liveSteps.length - 1] ?? "executando…")
                : queue.length > 0
                  ? `${queue.length} mensagem(ns) na fila`
                  : presence.executing && objectiveLabel
                    ? `${objectiveLabel} — ${presence.label}`
                    : presence.label}
          </p>
        </div>
      </div>
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {loading ? (
          <p className="text-sm text-[var(--text-muted)]">Abrindo a conversa…</p>
        ) : messages.length === 0 ? (
          <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
            Esta é a conversa de trabalho {botName ? `do ${botName}` : "deste bot"},
            separada do chat principal. Peça uma tarefa: ele abre o site no computador
            dele, para no login pedindo o método aqui mesmo e continua sozinho depois.
          </p>
        ) : (
          <div className="space-y-3">
            {messages.map((message) => (
              <div
                key={message.id}
                className={message.role === "user" ? "text-right" : "text-left"}
              >
                <p
                  className={`inline-block max-w-[92%] whitespace-pre-wrap break-words text-left text-sm leading-relaxed ${
                    message.role === "user"
                      ? "text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)]"
                  }`}
                >
                  {message.content}
                </p>
              </div>
            ))}
            {sending || liveSteps.length > 0 ? (
              <ol aria-label="Passos da execução" className="space-y-1.5">
                {(liveSteps.length > 0 ? liveSteps : ["executando…"]).map((step, i) => (
                  <li key={`${i}-${step}`} className="flex items-start gap-2 text-sm text-[var(--text-muted)]">
                    <span
                      aria-hidden
                      className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                        i === liveSteps.length - 1
                          ? "animate-pulse bg-[var(--selo)]"
                          : "bg-[var(--selo)]/50"
                      }`}
                    />
                    <span className="min-w-0 [overflow-wrap:anywhere]">{step}</span>
                  </li>
                ))}
              </ol>
            ) : null}
          </div>
        )}
        <div className="mt-4">
          <PendingApprovalBar count={writeGates.length} onAnalyze={() => approvalReview.open()} />
        </div>
        {conversationId ? (
          <div className="mt-4">
            <SecureCredentialCard conversationId={conversationId} preferredBotId={botId} />
            <ComputerInterventionCard conversationId={conversationId} preferredBotId={botId} />
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="mt-3 text-sm text-rose-400">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p role="status" className="mt-3 text-sm text-[var(--text-secondary)]">
            {notice}
          </p>
        ) : null}
      </div>

      <form
        className="sticky bottom-0 border-t border-[var(--border)] bg-[var(--surface)] px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        {queue.length > 0 ? (
          <ul aria-label="Mensagens na fila" className="mb-2 space-y-1.5">
            {queue.map((queued, i) => (
              <li
                key={queued.id}
                className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--text-muted)]"
              >
                <span className="min-w-0 flex-1 truncate">
                  {queuedMessageLabel(queued, i, queue.length)}
                  {queued.persisted === "tab" ? (
                    <span className="text-[var(--text-secondary)]">
                      {" "}
                      ({QUEUE_TAB_FALLBACK_LABEL})
                    </span>
                  ) : null}
                </span>
                <button
                  type="button"
                  disabled={sendNowInFlight.has(queued.id)}
                  onClick={() => void sendNow(queued)}
                  className="min-h-11 shrink-0 rounded-full bg-[var(--selo)] px-3 text-xs font-semibold text-[var(--base)]"
                >
                  ↑ Enviar agora
                </button>
                <button
                  type="button"
                  onClick={() => discardQueued(queued)}
                  className="min-h-11 shrink-0 rounded-full border border-[var(--border)] px-3 text-xs text-[var(--text-muted)]"
                  title="Descartar mensagem enfileirada"
                >
                  🗑 Descartar
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {pendingArtifacts.length > 0 ? (
          <ul aria-label="Arquivos anexados" className="mb-2 flex flex-wrap gap-1.5">
            {pendingArtifacts.map((art) => (
              <li key={art.id} className="flex min-h-11 max-w-full items-center gap-2 rounded-full border border-[var(--selo)]/40 bg-[color-mix(in_srgb,var(--surface-elevated)_90%,var(--selo)_10%)] py-1 pr-1 pl-3 text-xs font-semibold text-[var(--text-secondary)] shadow-sm">
                <span aria-hidden className="h-2 w-2 shrink-0 rounded-full bg-[var(--selo)] shadow-[0_0_10px_var(--selo)]" />
                <span className="min-w-0 truncate">{art.name}</span>
                <button type="button" aria-label={`Remover ${art.name}`} className="plutao-press flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] transition hover:bg-[var(--surface)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--selo)] cursor-pointer" onClick={() => setPendingArtifacts((prev) => prev.filter((a) => a.id !== art.id))}>✕</button>
              </li>
            ))}
          </ul>
        ) : null}
        {/* min-w-0 no textarea: sem ele o flex estourava em tela
            estreita e o Enfileirar saía da tela (app/mobile e desktop). */}
        <div className="flex min-w-0 items-end gap-2">
          <textarea
            value={draft}
            onChange={(event) => {
              draftRef.current = event.target.value;
              setDraft(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void send();
              }
            }}
            rows={1}
            placeholder={
              queue.length >= COMPOSER_QUEUE_MAX
                ? "Fila cheia — aguarde o turno terminar…"
                : presence.executing
                  ? "Executando… digite e toque em Enfileirar"
                  : `Mensagem para ${botName ?? "o bot"}…`
            }
            aria-label={`Mensagem para ${botName ?? "o bot"}`}
            className="max-h-32 min-h-11 min-w-0 flex-1 resize-none rounded-full border border-[var(--border)] bg-[var(--base)] px-4 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--selo)] focus:outline-none"
          />
          {presence.executing || presence.waitingLogin ? (
            <button
              type="button"
              onClick={() => void stop()}
              data-testid="bot-conversation-stop"
              className="min-h-11 shrink-0 rounded-full border border-red-500/50 px-3 py-2 text-sm font-semibold text-red-300 sm:px-4"
            >
              Parar
            </button>
          ) : null}
          <button
            type="submit"
            disabled={
              (!draft.trim() && pendingArtifacts.length === 0) ||
              (presence.executing &&
                queue.length >= COMPOSER_QUEUE_MAX)
            }
            className="min-h-11 shrink-0 rounded-full bg-[var(--selo)] px-3 py-2 text-sm font-semibold text-[var(--base)] disabled:opacity-40 sm:px-4"
          >
            {presence.executing ? "Enfileirar" : "Enviar"}
          </button>
        </div>
      </form>
      <ApprovalReviewSheet
        gate={approvalReview.reviewGate}
        position={approvalReview.position}
        total={approvalReview.total}
        onClose={approvalReview.close}
        onResolved={(gate) => {
          approvalReview.advanceAfter(gate.id);
          setWriteGates((prev) => prev.filter((g) => g.id !== gate.id));
        }}
      />
      <LongInputModal
        isOpen={longInputOpen}
        initialText={draft}
        onClose={() => setLongInputOpen(false)}
        onConfirmTransform={(artifact) => {
          setPendingArtifacts((prev) => [...prev, artifact]);
          draftRef.current = "";
          setDraft("");
          setLongInputOpen(false);
          setNotice(`Arquivo "${artifact.name}" anexado — escreva uma instrução curta e envie.`);
        }}
        onError={(msg) => setNotice(msg)}
      />
    </section>
  );
}
