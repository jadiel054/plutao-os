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
import { SecureCredentialCard } from "@/components/SecureCredentialCard";
import { BotAvatar } from "@/components/bots/BotAvatar";
import { isStopAbort, STOP_RESUME_MESSAGE } from "@/lib/chat/stopAbort";
import { humanizeActivityText } from "@/lib/chat/humanizeActivity";
import { deriveComputerPresence } from "@/lib/computer/sessionPhase";
import { usePendingGate } from "./usePendingGate";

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
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Raciocínio vivo + timeline (padrão Kimi): passos reais do loop em
  // pt-BR enquanto executa; fila de mensagens durante a execução; stop.
  const [liveSteps, setLiveSteps] = useState<string[]>([]);
  // Item da fila captura a conversa de origem ao enfileirar — o
  // despacho não pode cair numa conversa trocada no meio da execução.
  const [queue, setQueue] = useState<Array<{ text: string; conversationId: string | null }>>([]);
  const abortRef = useRef<AbortController | null>(null);
  // Presença única (Fatia D): gate/run por identidade, não só o turno
  // local — sem turno, bot parado em login não é "pronto".
  const { dto: gateDto } = usePendingGate(conversationId, botId);
  const presence = deriveComputerPresence({
    runStatus: gateDto?.run?.status ?? null,
    waitingLogin: Boolean(gateDto?.gate),
    gateKind: gateDto?.gate?.kind ?? null,
    executing: sending,
  });
  const scrollRef = useRef<HTMLDivElement>(null);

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
        if (id) await loadMessages(id);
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

  async function send(queued?: { text: string; conversationId: string | null }) {
    const text = (queued?.text ?? draft).trim();
    if (!text) return;
    if (sending) {
      // Compositor aceita mensagem durante a execução: entra na fila e
      // sai sozinha quando o passo atual terminar (padrão Kimi).
      setQueue((prev) => [...prev, { text, conversationId }]);
      if (!queued) setDraft("");
      return;
    }
    setSending(true);
    setError(null);
    setLiveSteps([]);
    if (!queued) setDraft("");
    const userMsg: ChatMessage = {
      id: `local-${Date.now()}`,
      role: "user",
      content: text,
    };
    setMessages((prev) => [...prev, userMsg]);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      // Despacho da fila vai para a conversa de origem capturada.
      let id = queued?.conversationId ?? conversationId;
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
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          messages: [...messages, userMsg].slice(-32).map((m) => ({
            role: m.role,
            content: m.content,
          })),
          conversationId: id,
          botId,
          stream: true,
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
                if (typeof parsed.loopState === "string")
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
          content: humanizeAssistantContent(reply) || "Feito.",
        },
      ]);
    } catch (err) {
      if (isStopAbort(err, controller.signal.aborted)) {
        setMessages((prev) => [
          ...prev,
          {
            id: `reply-${Date.now()}`,
            role: "assistant",
            content:
              STOP_RESUME_MESSAGE,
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
      abortRef.current = null;
      setSending(false);
    }
  }

  // Fila: terminou o passo atual, a próxima mensagem sai sozinha.
  useEffect(() => {
    if (sending || queue.length === 0) return;
    const [next, ...rest] = queue;
    setQueue(rest);
    if (next) void send(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sending, queue]);

  function stop() {
    abortRef.current?.abort();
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
              : sending || presence.tone === "working"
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
              ? presence.label
              : sending
                ? (liveSteps[liveSteps.length - 1] ?? "executando…")
                : queue.length > 0
                  ? `${queue.length} mensagem(ns) na fila`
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
        {conversationId ? (
          <div className="mt-4">
            <SecureCredentialCard conversationId={conversationId} preferredBotId={botId} />
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="mt-3 text-sm text-rose-400">
            {error}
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
          <ul aria-label="Mensagens na fila" className="mb-2 flex flex-wrap gap-1.5">
            {queue.map((queued, i) => (
              <li
                key={`${i}-${queued.text}`}
                className="max-w-full truncate rounded-full border border-[var(--border)] px-3 py-1 text-xs text-[var(--text-muted)]"
              >
                na fila: {queued.text}
              </li>
            ))}
          </ul>
        ) : null}
        {/* min-w-0 no textarea: sem ele o flex estourava em tela
            estreita e o Enfileirar saía da tela (app/mobile e desktop). */}
        <div className="flex min-w-0 items-end gap-2">
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void send();
              }
            }}
            rows={1}
            placeholder={
              sending
                ? "Executando… digite e toque em Enfileirar"
                : `Mensagem para ${botName ?? "o bot"}…`
            }
            aria-label={`Mensagem para ${botName ?? "o bot"}`}
            className="max-h-32 min-h-11 min-w-0 flex-1 resize-none rounded-full border border-[var(--border)] bg-[var(--base)] px-4 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--selo)] focus:outline-none"
          />
          {sending ? (
            <button
              type="button"
              onClick={stop}
              data-testid="bot-conversation-stop"
              className="min-h-11 shrink-0 rounded-full border border-red-500/50 px-3 py-2 text-sm font-semibold text-red-300 sm:px-4"
            >
              Parar
            </button>
          ) : null}
          <button
            type="submit"
            disabled={!draft.trim()}
            className="min-h-11 shrink-0 rounded-full bg-[var(--selo)] px-3 py-2 text-sm font-semibold text-[var(--base)] disabled:opacity-40 sm:px-4"
          >
            {sending ? "Enfileirar" : "Enviar"}
          </button>
        </div>
      </form>
    </section>
  );
}
