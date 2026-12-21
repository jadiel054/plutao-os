"use client";

/**
 * Aba Chat do espaço do Bot Loja (F2).
 *
 * Conversa com o bot (GET/POST /api/bots/store/chat) com os cards de
 * trabalho das rodadas intercalados por tempo. Padrão visual do app:
 * usuário em balão com fundo de acento, bot sem balão. A reação do bot
 * aparece sobreposta no canto do balão do usuário.
 *
 * Erro honesto: se o modelo estiver indisponível (ex. 502), a mensagem
 * do usuário fica na tela e dá para tentar de novo — nada some em
 * silêncio. Polling leve de 15s traz cards/mensagens novos sem apagar o
 * rascunho nem mensagens locais ainda não confirmadas.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PendingApprovalBar } from "@/components/PendingApprovalBar";
import { SecureCredentialCard } from "@/components/SecureCredentialCard";
import { ComputerInterventionCard } from "@/components/ComputerInterventionCard";
import { OPEN_APPROVAL_REVIEW_EVENT } from "@/components/ApprovalReview";
import { EmptyState, SkeletonList } from "@/components/ui/foundation";

export type StoreChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
  reactions: string[];
};

type StoreWorkCard = {
  runKey: string;
  slot: string;
  status: "running" | "done" | "failed";
  startedAt: string;
  finishedAt: string | null;
  summary: string;
  screenshotDataUrl: string | null;
};

type ChatPayload = {
  ok: true;
  conversationId?: string;
  bot?: { id?: string };
  messages: StoreChatMessage[];
  cards: StoreWorkCard[];
};

type SendPayload = {
  ok: true;
  userMessage: StoreChatMessage;
  reply: StoreChatMessage;
  reaction: string | null;
};

const SLOT_LABELS: Record<string, string> = {
  triage: "Triagem (9h)",
  ranking: "Ranking + roteiros (14h)",
  closing: "Fechamento (19h)",
};

function formatWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

type TimelineItem =
  | { type: "message"; at: number; message: StoreChatMessage }
  | { type: "card"; at: number; card: StoreWorkCard };

export function ChatTab({
  onOpenTab,
}: {
  onOpenTab: (tab: "fila" | "computador") => void;
}) {
  const [messages, setMessages] = useState<StoreChatMessage[]>([]);
  const [cards, setCards] = useState<StoreWorkCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  // Mensagem local aguardando confirmação/retry (id temporário).
  const [pendingLocalId, setPendingLocalId] = useState<string | null>(null);
  // Aprovações pendentes (barra acima do campo de mensagem).
  const [pendingApprovals, setPendingApprovals] = useState(0);
  // Conversa/bot para o card seguro de login (F5/F6) nesta tela.
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [botId, setBotId] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const shouldScrollRef = useRef(true);
  const mountedRef = useRef(true);

  const scrollToEnd = useCallback(() => {
    // requestAnimationFrame: espera o DOM pintar a mensagem nova.
    requestAnimationFrame(() => {
      endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    });
  }, []);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/bots/store/chat", { cache: "no-store" });
      const body = (await res.json().catch(() => null)) as ChatPayload | null;
      if (!mountedRef.current) return;
      if (!res.ok || !body || body.ok !== true || !Array.isArray(body.messages)) {
        setLoadError("Não consegui carregar a conversa com o Bot Loja.");
        return;
      }
      setLoadError(null);
      if (body.conversationId) setConversationId(body.conversationId);
      if (body.bot?.id) setBotId(body.bot.id);
      setCards(Array.isArray(body.cards) ? body.cards : []);
      setMessages((current) => {
        // Preserva mensagens locais ainda não confirmadas pelo servidor
        // (ex.: envio que falhou) — o polling não apaga nada da tela.
        const serverIds = new Set(body.messages.map((message) => message.id));
        const localOnly = current.filter(
          (message) => message.id.startsWith("local-") && !serverIds.has(message.id)
        );
        return [...body.messages, ...localOnly].sort(
          (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
        );
      });
      if (shouldScrollRef.current) {
        shouldScrollRef.current = false;
        scrollToEnd();
      }
    } catch {
      if (mountedRef.current) {
        setLoadError("Sem resposta do servidor ao carregar a conversa.");
      }
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [scrollToEnd]);

  const refreshApprovals = useCallback(async () => {
    try {
      const res = await fetch("/api/gates", { cache: "no-store" });
      const body = (await res.json().catch(() => null)) as { gates?: unknown[] } | null;
      if (!mountedRef.current) return;
      setPendingApprovals(res.ok && Array.isArray(body?.gates) ? body.gates.length : 0);
    } catch {
      /* barra some sem resposta; a caixa de aprovações avisa o erro */
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void refresh();
    void refreshApprovals();
    const id = setInterval(() => {
      void refresh();
      void refreshApprovals();
    }, 15_000);
    return () => {
      mountedRef.current = false;
      clearInterval(id);
    };
  }, [refresh, refreshApprovals]);

  const timeline = useMemo<TimelineItem[]>(() => {
    const items: TimelineItem[] = [
      ...messages.map(
        (message): TimelineItem => ({
          type: "message",
          at: new Date(message.createdAt).getTime() || 0,
          message,
        })
      ),
      ...cards.map(
        (card): TimelineItem => ({
          type: "card",
          at: new Date(card.startedAt).getTime() || 0,
          card,
        })
      ),
    ];
    return items.sort((a, b) => a.at - b.at);
  }, [messages, cards]);

  const deliver = useCallback(
    async (localId: string, text: string) => {
      setSending(true);
      setSendError(null);
      try {
        const res = await fetch("/api/bots/store/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: text }),
        });
        const body = (await res.json().catch(() => null)) as
          | SendPayload
          | { ok: false; code?: string; message?: string }
          | null;
        if (!mountedRef.current) return;
        if (!res.ok || !body || body.ok !== true) {
          const message =
            body && body.ok === false && body.message
              ? body.message
              : "O Bot Loja não conseguiu responder agora.";
          setSendError(message);
          setPendingLocalId(localId);
          return;
        }
        const confirmed: StoreChatMessage = {
          ...body.userMessage,
          reactions: Array.from(
            new Set([
              ...(body.userMessage.reactions ?? []),
              ...(body.reaction ? [body.reaction] : []),
            ])
          ),
        };
        setMessages((current) => {
          const withoutLocal = current.filter((message) => message.id !== localId);
          const merged = [...withoutLocal];
          if (!merged.some((message) => message.id === confirmed.id)) {
            merged.push(confirmed);
          } else {
            const index = merged.findIndex((message) => message.id === confirmed.id);
            merged[index] = confirmed;
          }
          if (!merged.some((message) => message.id === body.reply.id)) {
            merged.push(body.reply);
          }
          return merged.sort(
            (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
          );
        });
        setPendingLocalId(null);
        scrollToEnd();
      } catch {
        if (mountedRef.current) {
          setSendError("Erro de rede ao falar com o Bot Loja.");
          setPendingLocalId(localId);
        }
      } finally {
        if (mountedRef.current) setSending(false);
      }
    },
    [scrollToEnd]
  );

  const send = useCallback(() => {
    const text = draft.trim();
    if (!text || sending) return;
    const localId = `local-${crypto.randomUUID()}`;
    setMessages((current) => [
      ...current,
      {
        id: localId,
        role: "user",
        content: text,
        createdAt: new Date().toISOString(),
        reactions: [],
      },
    ]);
    setDraft("");
    setPendingLocalId(localId);
    scrollToEnd();
    void deliver(localId, text);
  }, [draft, sending, deliver, scrollToEnd]);

  const retry = useCallback(() => {
    if (!pendingLocalId || sending) return;
    const pending = messages.find((message) => message.id === pendingLocalId);
    if (!pending) return;
    void deliver(pendingLocalId, pending.content);
  }, [pendingLocalId, sending, messages, deliver]);

  return (
    <section
      aria-label="Chat com o Bot Loja"
      className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-4 sm:p-5"
    >
      <div>
        <h2 className="text-base font-bold">Conversar com o Bot Loja</h2>
        <p className="text-xs text-[var(--text-muted)]">
          Pergunte das rodadas, dos produtos e dos próximos passos. Os cards de
          trabalho aparecem aqui conforme o bot trabalha.
        </p>
      </div>

      {loadError && (
        <div className="rounded-xl border border-[var(--danger)] bg-[var(--surface)] p-3 space-y-2">
          <p className="text-xs text-[var(--danger)]">{loadError}</p>
          <button
            type="button"
            onClick={() => void refresh()}
            className="rounded-lg border border-[var(--danger)] min-h-11 px-3 py-2 text-xs text-[var(--danger)] cursor-pointer"
          >
            Nova tentativa
          </button>
        </div>
      )}

      <div className="space-y-4" aria-live="polite">
        {loading && timeline.length === 0 ? (
          <SkeletonList rows={3} />
        ) : timeline.length === 0 ? (
          <EmptyState
            title="Nenhuma conversa ainda"
            description="Manda a primeira mensagem no campo abaixo — por exemplo: “como foi a última rodada?” ou “o que você recomenda anunciar hoje?”."
          />
        ) : (
          timeline.map((item) =>
            item.type === "message" ? (
              item.message.role === "user" ? (
                <div key={item.message.id} className="plutao-stagger-in flex justify-end">
                  <div className="relative max-w-[85%]">
                    <div className="rounded-2xl rounded-br-md bg-[var(--selo)] px-4 py-2.5 text-sm leading-relaxed text-[var(--base)] whitespace-pre-wrap break-words">
                      {item.message.content}
                    </div>
                    {item.message.reactions.length > 0 && (
                      <span
                        aria-label={`Reação do Bot Loja: ${item.message.reactions.join(" ")}`}
                        className="absolute -bottom-2.5 -left-2 rounded-full border border-[var(--border)] bg-[var(--base)] px-1.5 py-0.5 text-xs leading-none shadow"
                      >
                        {item.message.reactions.join("")}
                      </span>
                    )}
                    <p className="mt-1 text-right text-xs font-mono text-[var(--text-muted)]">
                      {formatWhen(item.message.createdAt)}
                      {item.message.id === pendingLocalId && sending
                        ? " · enviando…"
                        : ""}
                    </p>
                  </div>
                </div>
              ) : (
                <div key={item.message.id} className="plutao-stagger-in max-w-[92%]">
                  <p className="text-xs font-mono font-semibold text-[var(--text-muted)]">
                    BOT LOJA · {formatWhen(item.message.createdAt)}
                  </p>
                  <p className="mt-0.5 text-sm leading-relaxed whitespace-pre-wrap break-words">
                    {item.message.content}
                  </p>
                  {item.message.reactions.length > 0 && (
                    <p className="mt-1 text-xs" aria-label="Reações">
                      {item.message.reactions.join("")}
                    </p>
                  )}
                </div>
              )
            ) : (
              <article
                key={`card-${item.card.runKey}`}
                aria-label={`Trabalho do Bot Loja: ${SLOT_LABELS[item.card.slot] ?? item.card.slot}`}
                className="plutao-stagger-in rounded-2xl border border-[var(--selo)]/40 bg-[var(--base)] p-3 space-y-2 sm:p-4"
              >
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <h3 className="text-sm font-semibold">
                    {SLOT_LABELS[item.card.slot] ?? item.card.slot}
                  </h3>
                  <span
                    className={
                      item.card.status === "running"
                        ? "text-xs font-semibold text-[var(--selo)]"
                        : item.card.status === "done"
                          ? "text-xs font-semibold text-[var(--success)]"
                          : "text-xs font-semibold text-[var(--danger)]"
                    }
                  >
                    {item.card.status === "running"
                      ? "● rodando"
                      : item.card.status === "done"
                        ? "✓ concluído"
                        : "✕ falhou"}
                  </span>
                  <span className="text-xs font-mono text-[var(--text-muted)]">
                    {formatWhen(item.card.startedAt)}
                    {item.card.finishedAt
                      ? ` → ${formatWhen(item.card.finishedAt)}`
                      : ""}
                  </span>
                </div>
                {item.card.summary && (
                  <p className="text-xs text-[var(--text-muted)] leading-relaxed whitespace-pre-wrap break-words">
                    {item.card.summary}
                  </p>
                )}
                {item.card.screenshotDataUrl && (
                  // Screenshot do worker (data URL): img simples, sem otimizador.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={item.card.screenshotDataUrl}
                    alt={`Screenshot da rodada ${SLOT_LABELS[item.card.slot] ?? item.card.slot}`}
                    loading="lazy"
                    className="max-h-40 w-auto max-w-full rounded-xl border border-[var(--border)]"
                  />
                )}
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => onOpenTab("computador")}
                    className="min-h-11 px-4 py-2 rounded-xl border border-[var(--selo)]/50 bg-[var(--selo)]/10 text-xs font-semibold text-[var(--selo)] cursor-pointer"
                  >
                    Ver no Computador
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenTab("fila")}
                    className="min-h-11 px-4 py-2 rounded-xl border border-[var(--border)] text-xs font-medium cursor-pointer"
                  >
                    Ver na Fila
                  </button>
                </div>
              </article>
            )
          )
        )}
        {sending && (
          <p className="text-xs text-[var(--text-muted)]" aria-live="polite">
            Bot Loja está pensando…
          </p>
        )}
        <div ref={endRef} />
      </div>

      {sendError && (
        <div
          role="alert"
          className="rounded-xl border border-[var(--danger)] bg-[var(--surface)] p-3 space-y-2"
        >
          <p className="text-xs text-[var(--danger)]">
            {sendError} Sua mensagem ficou na tela — nada foi perdido.
          </p>
          <button
            type="button"
            disabled={sending || !pendingLocalId}
            onClick={retry}
            className="min-h-11 rounded-lg border border-[var(--danger)] px-4 py-2 text-xs font-semibold text-[var(--danger)] cursor-pointer disabled:opacity-50"
          >
            Tentar de novo
          </button>
        </div>
      )}

      {/* Barra é a única entrada: Analisar abre a folha de revisão da
          caixa de aprovações do espaço (card nunca fica solto aqui). */}
      {/* Card seguro: bot parou numa tela de login, pede o método aqui. */}
      {conversationId && (
        <>
          <SecureCredentialCard conversationId={conversationId} preferredBotId={botId} />
          {/* Assumir presente ao lado do card seguro: login manual
              (ex.: Mercado Livre) se faz assumindo o navegador aqui. */}
          <ComputerInterventionCard conversationId={conversationId} preferredBotId={botId} />
        </>
      )}

      <PendingApprovalBar
        count={pendingApprovals}
        onAnalyze={() =>
          window.dispatchEvent(new Event(OPEN_APPROVAL_REVIEW_EVENT))
        }
      />

      <div className="sticky bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-20 -mx-1 flex items-end gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-2 shadow-lg sm:bottom-4">
        <label className="sr-only" htmlFor="store-chat-input">
          Mensagem para o Bot Loja
        </label>
        <textarea
          id="store-chat-input"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              send();
            }
          }}
          rows={2}
          placeholder="Mensagem para o Bot Loja…"
          className="min-h-12 min-w-0 flex-1 resize-none rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2.5 text-base placeholder:text-[var(--text-muted)] focus:border-[var(--selo)]/60 focus:outline-none sm:text-sm"
        />
        <button
          type="button"
          disabled={sending || !draft.trim()}
          onClick={send}
          aria-label="Enviar mensagem"
          className="min-h-12 shrink-0 rounded-xl bg-[var(--selo)] px-5 py-3 text-sm font-semibold text-[var(--base)] cursor-pointer disabled:opacity-40"
        >
          {sending ? "Enviando…" : "Enviar"}
        </button>
      </div>
    </section>
  );
}
