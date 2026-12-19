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

export type BotConversationProps = {
  botId: string;
  botName?: string;
  /** Conversa de trabalho já conhecida; sem ela, resolve pelo bot. */
  conversationId?: string | null;
  /** Dentro da sala (composer fixo embaixo) vs. página cheia. */
  embedded?: boolean;
};

type ChatMessage = { id: string; role: "user" | "assistant"; content: string };

/** ACTION_OK e afins viram frase humana — JSON cru nunca vai para a tela. */
export function humanizeAssistantContent(content: string): string {
  const trimmed = content.trim();
  if (!trimmed.startsWith("{")) return content;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const status = typeof parsed.status === "string" ? parsed.status : "";
    if (status === "ACTION_OK") {
      const title = typeof parsed.pageTitle === "string" ? parsed.pageTitle : null;
      const url = typeof parsed.pageUrl === "string" ? parsed.pageUrl : null;
      const where = title && url ? `${title} (${url})` : (title ?? url);
      return where
        ? `Abri ${where} no meu computador. Veja na aba Computador.`
        : "Fiz a ação no meu computador. Veja na aba Computador.";
    }
    if (status === "WAITING_HUMAN_LOGIN") {
      return "Parei numa tela de login. Me diga o método pelo card seguro aqui na conversa que eu continuo.";
    }
    if (status) return "Registrei o resultado da ação. Veja os detalhes na aba Execução.";
  } catch {
    /* não é JSON: texto comum */
  }
  return content;
}

export function BotConversation({
  botId,
  botName,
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
            const data = (await res.json()) as { chat?: { id?: unknown } | null };
            id = typeof data.chat?.id === "string" ? data.chat.id : null;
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

  async function send() {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    setError(null);
    setDraft("");
    const userMsg: ChatMessage = {
      id: `local-${Date.now()}`,
      role: "user",
      content: text,
    };
    setMessages((prev) => [...prev, userMsg]);
    try {
      let id = conversationId;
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
        body: JSON.stringify({
          messages: [...messages, userMsg].slice(-32).map((m) => ({
            role: m.role,
            content: m.content,
          })),
          conversationId: id,
          botId,
          stream: false,
        }),
      });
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
      const reply = data.message?.content ?? "";
      setMessages((prev) => [
        ...prev,
        {
          id: `reply-${Date.now()}`,
          role: "assistant",
          content: humanizeAssistantContent(reply) || "Feito.",
        },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao enviar.");
    } finally {
      setSending(false);
    }
  }

  return (
    <section
      data-testid="bot-conversation"
      aria-label={`Conversa com ${botName ?? "o bot"}`}
      className={`flex min-h-0 flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] ${
        embedded ? "h-[calc(100dvh-16rem)] min-h-[24rem] lg:h-[calc(100dvh-14rem)]" : "h-full"
      }`}
    >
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
            {sending ? (
              <p className="text-sm text-[var(--text-muted)]">
                {botName ?? "O bot"} está trabalhando…
              </p>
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
        <div className="flex items-end gap-2">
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
            placeholder={`Mensagem para ${botName ?? "o bot"}…`}
            aria-label={`Mensagem para ${botName ?? "o bot"}`}
            className="max-h-32 min-h-11 flex-1 resize-none rounded-full border border-[var(--border)] bg-[var(--base)] px-4 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--selo)] focus:outline-none"
          />
          <button
            type="submit"
            disabled={sending || !draft.trim()}
            className="min-h-11 shrink-0 rounded-full bg-[var(--selo)] px-4 py-2 text-sm font-semibold text-[var(--base)] disabled:opacity-40"
          >
            {sending ? "…" : "Enviar"}
          </button>
        </div>
      </form>
    </section>
  );
}
