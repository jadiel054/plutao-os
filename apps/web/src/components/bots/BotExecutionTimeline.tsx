"use client";
/** Aba Execução (PR3): timeline humana — missão, etapas, computador e
 * ações do bot com evidência. Nunca JSON cru. */
import { useEffect, useState } from "react";
import { buildExecutionTimeline, type TimelineItem } from "@/lib/bots/executionTimeline";
import { humanizeActivityText } from "@/lib/chat/humanizeActivity";

export function BotExecutionTimeline({ botId }: { botId: string }) {
  const [items, setItems] = useState<TimelineItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const base = `/api/bots/${encodeURIComponent(botId)}`;
    const load = async () => {
      try {
        const [tasksRes, computerRes] = await Promise.all([
          fetch(`${base}/tasks`, { cache: "no-store" }),
          fetch(`${base}/computer`, { cache: "no-store" }),
        ]);
        const tasks = tasksRes.ok ? await tasksRes.json() : {};
        const computer = computerRes.ok ? await computerRes.json() : {};
        let messages: Array<{ role: string; content: string }> = [];
        let events: Array<{ source: string; type: string; payload: Record<string, unknown>; createdAt?: string | null }> = [];
        let superseded: { objective: string; finishedAt?: string | null } | null = null;
        let presence: Parameters<typeof buildExecutionTimeline>[0]["presence"] = null;
        let presenceKnown = true;
        const chatId = computer?.chat?.id ?? computer?.computer?.conversationId;
        if (chatId) {
          const [msgRes, evRes] = await Promise.all([
            fetch(`/api/conversations/${encodeURIComponent(chatId)}/messages`, { cache: "no-store" }),
            fetch(`/api/conversations/${encodeURIComponent(chatId)}/events?limit=50&latest=1`, { cache: "no-store" }),
          ]);
          if (msgRes.ok) messages = (await msgRes.json()).messages ?? [];
          if (evRes.ok) events = (await evRes.json()).events ?? [];
          const gateRes = await fetch(
            `/api/computer/${encodeURIComponent(chatId)}/gate?botId=${encodeURIComponent(botId)}`,
            { cache: "no-store" }
          ).catch(() => null);
          if (!gateRes?.ok) presenceKnown = false;
          if (gateRes?.ok) {
            const dto = await gateRes.json();
            superseded = dto.superseded ?? null;
            presence = {
              runStatus: dto.run?.status ?? null,
              waitingLogin: Boolean(dto.gate),
              gateKind: dto.gate?.kind ?? null,
              gatePlatform: dto.gate?.platform ?? null,
              objective: dto.run?.objective ?? null,
              since: dto.gate?.createdAt ?? dto.run?.updatedAt ?? null,
              lastGateClosed: dto.lastGateClosed ?? null,
            };
          }
        }
        if (!alive) return;
        setItems(buildExecutionTimeline({
          missions: tasks.tasks ?? [], graphTasks: tasks.graphTasks ?? [],
          computerStatus: computer?.computer?.status ?? null, messages, events, superseded, presence, presenceKnown,
        }));
      } catch {
        if (alive) setError("Não consegui carregar a execução agora. Tente de novo.");
      } finally { if (alive) setLoading(false); }
    };
    void load();
    // Atualiza durante/depois da execução — aba aberta não congela
    // em estado da rodada anterior.
    const interval = window.setInterval(() => void load(), 5000);
    return () => { alive = false; window.clearInterval(interval); };
  }, [botId]);

  return (
    <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4" data-testid="bot-execution-timeline">
      <h2 className="text-sm font-semibold text-[var(--text-primary)]">O que o bot está fazendo</h2>
      <p className="mt-1 text-xs text-[var(--text-muted)]">Missão, etapas, computador e evidências — em linguagem simples.</p>
      {loading ? <p className="mt-3 text-xs text-[var(--text-muted)]">Carregando…</p> : null}
      {error ? <p className="mt-3 text-xs text-rose-300">{error}</p> : null}
      {!loading && !error && items.length === 0 ? (
        <p className="mt-3 text-xs text-[var(--text-muted)]">Nenhuma execução ainda. Peça uma tarefa na aba Chat.</p>
      ) : null}
      <ol className="mt-3 space-y-2">
        {items.map((item, i) => (
          <li key={i} className="flex items-start gap-2 rounded-xl border border-[var(--border)] bg-[var(--base)]/40 p-3 text-xs">
            <span className="mt-0.5 shrink-0 rounded-full bg-[var(--selo)]/10 px-2 py-0.5 text-[11px] font-semibold text-[var(--selo)]">{humanizeActivityText(item.label)}</span>
            <span className="min-w-0 [overflow-wrap:anywhere] text-[var(--text-secondary)]">{humanizeActivityText(item.detail)}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
