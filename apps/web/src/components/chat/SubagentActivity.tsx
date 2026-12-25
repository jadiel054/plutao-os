"use client";

/**
 * Cartões vivos dos subagentes no chat principal (referência Manus):
 * quando a tarefa delega a um bot, ele aparece AQUI, na conversa,
 * executando/ajudando — e continua visível ao concluir ou falhar,
 * com o resumo da evidência verificada.
 *
 * Honestidade: o cartão só existe com missão delegada real lida do
 * servidor (poll de 4s, mesmo padrão da presença/gate, pausado com
 * a aba oculta para não gastar cota à toa). Sem
 * delegação, nada renderiza. Trocar de conversa zera na hora — o
 * subagente da conversa anterior nunca vaza para a nova.
 *
 * Três superfícies: app/APK e navegador mobile = coluna única, alvo
 * de toque ≥44px, sem hover; desktop = grade de duas colunas quando
 * há espaço. O link abre o espaço do bot (toque/clique, mesmo alvo).
 */
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { BotAvatar } from "@/components/bots/BotAvatar";
import {
  normalizeSubagentActivityPayload,
  type SubagentActivityView,
  type SubagentState,
} from "@/lib/chat/subagentActivity";

export const SUBAGENT_POLL_MS = 4000;

export function useConversationSubagents(
  conversationId: string | null | undefined,
  enabled = true
): SubagentActivityView[] {
  const [subagents, setSubagents] = useState<SubagentActivityView[]>([]);
  const keyRef = useRef<string>("");

  useEffect(() => {
    const key = conversationId ?? "";
    if (keyRef.current !== key) {
      keyRef.current = key;
      setSubagents([]);
    }
    if (!enabled || !conversationId) {
      setSubagents([]);
      return;
    }
    let cancelled = false;
    const refresh = async () => {
      try {
        const res = await fetch(
          `/api/conversations/${encodeURIComponent(conversationId)}/subagents`,
          { cache: "no-store" }
        );
        if (cancelled || keyRef.current !== key) return;
        if (res.ok) {
          setSubagents(normalizeSubagentActivityPayload(await res.json()));
        }
      } catch {
        /* poll recupera; cartão antigo não vira verdade nova */
      }
    };
    void refresh();
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, SUBAGENT_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [conversationId, enabled]);

  return subagents;
}

const STATE_STYLES: Record<SubagentState, { dot: string; chip: string; avatar: "working" | "waiting" | "idle" }> = {
  executando: {
    dot: "animate-pulse bg-[var(--selo)]",
    chip: "bg-[var(--selo)]/15 text-[var(--selo)]",
    avatar: "working",
  },
  ajudando: {
    dot: "bg-amber-400",
    chip: "bg-amber-400/15 text-amber-300",
    avatar: "waiting",
  },
  "concluído": {
    dot: "bg-emerald-400",
    chip: "bg-emerald-400/15 text-emerald-300",
    avatar: "idle",
  },
  falhou: {
    dot: "bg-[var(--danger)]",
    chip: "bg-[var(--danger)]/15 text-[var(--danger)]",
    avatar: "idle",
  },
};

export function SubagentActivityCards({
  subagents,
}: {
  subagents: readonly SubagentActivityView[];
}) {
  if (subagents.length === 0) return null;
  const liveCount = subagents.filter(
    (s) => s.state === "executando" || s.state === "ajudando"
  ).length;
  return (
    <section
      aria-label="Quem está ajudando nesta tarefa"
      className="min-w-0 rounded-2xl border border-[var(--border)] bg-[var(--surface)]/70 px-3 py-3"
    >
      <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <h2 className="text-xs font-semibold text-[var(--text-primary)]">
          Ajudando nesta tarefa
        </h2>
        <span className="text-[11px] text-[var(--text-muted)]" role="status" aria-live="polite">
          {liveCount > 0
            ? `${liveCount} ${liveCount === 1 ? "subagente trabalhando" : "subagentes trabalhando"} agora`
            : "nenhum subagente trabalhando agora"}
        </span>
      </div>
      <ul className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
        {subagents.map((subagent) => {
          const style = STATE_STYLES[subagent.state];
          return (
            <li
              key={subagent.id}
              data-subagent-state={subagent.state}
              className="min-w-0 rounded-xl border border-[var(--border)] bg-[var(--base)]/60 px-3 py-2.5"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <BotAvatar
                  name={subagent.botName}
                  avatar={subagent.botAvatar}
                  avatarUrl={subagent.botAvatarUrl}
                  size={32}
                  state={style.avatar}
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-[var(--text-primary)]">
                    {subagent.botName}
                  </p>
                  <p className="truncate text-[11px] text-[var(--text-muted)]">
                    {subagent.detail}
                  </p>
                </div>
                <span
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-1 text-[11px] font-semibold ${style.chip}`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} aria-hidden />
                  {subagent.state}
                </span>
              </div>
              {subagent.task ? (
                <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)] [overflow-wrap:anywhere]">
                  {subagent.task}
                </p>
              ) : null}
              {subagent.evidenceSummary ? (
                <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-muted)] [overflow-wrap:anywhere]">
                  {subagent.evidenceSummary}
                </p>
              ) : null}
              {subagent.resultSummary ? (
                <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-muted)] [overflow-wrap:anywhere]">
                  {subagent.resultSummary}
                </p>
              ) : null}
              <Link
                href={`/bots/${encodeURIComponent(subagent.botId)}`}
                className="mt-1 inline-flex min-h-11 items-center text-xs font-medium text-[var(--selo)] underline-offset-2 hover:underline focus-visible:underline"
              >
                Abrir o espaço de {subagent.botName}
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function SubagentActivity({
  conversationId,
  enabled = true,
}: {
  conversationId: string | null | undefined;
  enabled?: boolean;
}) {
  const subagents = useConversationSubagents(conversationId, enabled);
  return <SubagentActivityCards subagents={subagents} />;
}
