"use client";

/**
 * Aba Computador do espaço do Bot Loja (F2).
 *
 * Consome GET /api/bots/store/activity: eventos da rodada (coleta,
 * ranking, roteiros, screenshots) e a próxima rodada agendada. Quando há
 * rodada ativa, atualiza a cada 3s — é "ao vivo com atraso de poucos
 * segundos", não streaming: o worker grava eventos e esta tela lê.
 * Sem rodada ativa, atualiza a cada 30s (e pelo botão Atualizar).
 * Estados honestos: tabela ainda não migrada, nenhuma sessão e ausência
 * de screenshot (a coleta via scraper não abre navegador) aparecem como
 * são, sem dado inventado.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { EmptyState, SkeletonList } from "@/components/ui/foundation";
import { RollingNumber } from "@/components/bots/store/StoreSpaceUi";

type ActivityEventKind =
  | "round_started"
  | "niche_collected"
  | "ranking_ready"
  | "script_generated"
  | "screenshot"
  | "round_finished"
  | "round_failed"
  | "round_skipped"
  | "video_render_started"
  | "video_render_finished"
  | "video_render_failed"
  | "instagram_publish_started"
  | "instagram_publish_finished"
  | "instagram_publish_failed"
  | "youtube_publish_started"
  | "youtube_publish_finished"
  | "youtube_publish_failed";

type ActivityEvent = {
  id: string;
  runKey: string;
  slot: string;
  kind: ActivityEventKind;
  title: string;
  detail: Record<string, unknown>;
  createdAt: string;
  screenshotDataUrl: string | null;
};

type ActivityPayload = {
  ok: true;
  tableExists: boolean;
  activeRunKey: string | null;
  events: ActivityEvent[];
  nextSlot: { slotId: string; label: string; atIso: string };
};

const SLOT_LABELS: Record<string, string> = {
  triage: "Triagem (9h)",
  ranking: "Ranking + roteiros (14h)",
  closing: "Fechamento (19h)",
  instagram: "Publicação Instagram",
  youtube: "Publicação YouTube",
};

function slotLabel(slot: string): string {
  return SLOT_LABELS[slot] ?? slot;
}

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

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleTimeString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function formatNextSlot(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Resumo curto do detail: só valores primitivos, poucos campos. */
function summarizeDetail(detail: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(detail)) {
    if (parts.length >= 4) break;
    if (typeof value === "string" && value.trim()) {
      parts.push(`${key}: ${value.length > 80 ? `${value.slice(0, 80)}…` : value}`);
    } else if (typeof value === "number" || typeof value === "boolean") {
      parts.push(`${key}: ${value}`);
    } else if (Array.isArray(value)) {
      parts.push(`${key}: ${value.length}`);
    }
  }
  return parts.join(" · ");
}

function kindDotClass(kind: ActivityEventKind): string {
  switch (kind) {
    case "round_failed":
      return "bg-[var(--danger)]";
    case "round_finished":
      return "bg-[var(--success)]";
    case "round_skipped":
      return "bg-[var(--warning)]";
    case "screenshot":
      return "bg-[var(--cyan)]";
    default:
      return "bg-[var(--selo)]";
  }
}

type RunGroup = {
  runKey: string;
  slot: string;
  events: ActivityEvent[]; // ordem cronológica
  lastAt: string;
};

function groupByRun(events: ActivityEvent[]): RunGroup[] {
  const byKey = new Map<string, ActivityEvent[]>();
  for (const event of events) {
    const list = byKey.get(event.runKey);
    if (list) list.push(event);
    else byKey.set(event.runKey, [event]);
  }
  const groups: RunGroup[] = [];
  for (const [runKey, list] of byKey) {
    const sorted = [...list].sort(
      (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
    );
    groups.push({
      runKey,
      slot: sorted[0]?.slot ?? "",
      events: sorted,
      lastAt: sorted[sorted.length - 1]?.createdAt ?? "",
    });
  }
  // Rodada mais recente primeiro.
  return groups.sort(
    (a, b) => new Date(b.lastAt).getTime() - new Date(a.lastAt).getTime()
  );
}

function runOutcome(group: RunGroup): string {
  const kinds = new Set(group.events.map((event) => event.kind));
  if (kinds.has("round_failed")) return "falhou";
  if (kinds.has("round_skipped")) return "pulada";
  if (kinds.has("round_finished")) return "concluída";
  return "em andamento ou interrompida";
}

export function ComputerTab() {
  const [payload, setPayload] = useState<ActivityPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/bots/store/activity", { cache: "no-store" });
      const body = (await res.json().catch(() => null)) as ActivityPayload | null;
      if (!mountedRef.current) return;
      if (!res.ok || !body || body.ok !== true || !Array.isArray(body.events)) {
        setLoadError("Não consegui ler a atividade do computador agora.");
        return;
      }
      setLoadError(null);
      setPayload(body);
    } catch {
      if (mountedRef.current) {
        setLoadError("Sem resposta do servidor ao ler a atividade do computador.");
      }
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void refresh();
    return () => {
      mountedRef.current = false;
    };
  }, [refresh]);

  const isActive = payload?.activeRunKey != null;
  useEffect(() => {
    if (!payload) return;
    const id = setInterval(() => void refresh(), isActive ? 3_000 : 30_000);
    return () => clearInterval(id);
  }, [payload, isActive, refresh]);

  const groups = useMemo(
    () => (payload ? groupByRun(payload.events) : []),
    [payload]
  );
  // A rodada ativa manda na linha do tempo, mesmo se o relógio dos
  // eventos ordenar outra rodada na frente.
  const latestGroup =
    groups.find((group) => group.runKey === payload?.activeRunKey) ??
    groups[0] ??
    null;
  const previousGroups = groups.filter((group) => group !== latestGroup);
  const latestScreenshot = useMemo(() => {
    if (!payload) return null;
    const withShot = payload.events.filter((event) => event.screenshotDataUrl);
    if (withShot.length === 0) return null;
    return [...withShot].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    )[0];
  }, [payload]);

  if (loading && !payload) {
    return (
      <section aria-label="Carregando o computador do Bot Loja">
        <SkeletonList rows={3} />
      </section>
    );
  }

  return (
    <div className="space-y-4">
      <section
        aria-label="Estado do computador do Bot Loja"
        className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3 sm:p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className={`h-2.5 w-2.5 rounded-full ${
                isActive ? "bg-[var(--selo)] animate-pulse" : "bg-[var(--text-muted)]"
              }`}
            />
            <h2 className="text-base font-bold">
              {isActive
                ? "Rodando agora"
                : latestGroup
                  ? "Última sessão"
                  : "Nenhuma sessão ainda"}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => void refresh()}
            className="min-h-11 px-3 py-2 rounded-xl border border-[var(--border)] text-xs font-medium cursor-pointer hover:border-[var(--selo)]/50"
          >
            Atualizar
          </button>
        </div>

        {isActive && (
          <p className="text-xs text-[var(--text-muted)]">
            Ao vivo com atraso de poucos segundos — a tela atualiza a cada 3 segundos
            enquanto a rodada trabalha.
          </p>
        )}
        {!isActive && latestGroup && (
          <p className="text-xs text-[var(--text-muted)]">
            {slotLabel(latestGroup.slot)} · {formatWhen(latestGroup.lastAt)} ·{" "}
            {runOutcome(latestGroup)}
          </p>
        )}
        {payload?.nextSlot && (
          <p className="text-xs text-[var(--text-muted)]">
            Próxima rodada:{" "}
            <span className="font-semibold text-[var(--text-primary)]">
              {payload.nextSlot.label}
            </span>{" "}
            · {formatNextSlot(payload.nextSlot.atIso)}
          </p>
        )}

        {/* Honestidade de superfície: esta aba é a atividade das rodadas
            agendadas (coleta sem navegador). O computador ao vivo do bot,
            com ligar/desligar e tela em tempo real, fica na sala dele. */}
        <p className="text-xs text-[var(--text-muted)]">
          Esta aba mostra a atividade das rodadas agendadas. O computador ao vivo do
          bot — ligar, ver a tela e encerrar — fica na{" "}
          <Link
            href="/escritorio"
            className="font-semibold text-[var(--selo)] underline underline-offset-2"
          >
            sala do bot no Escritório
          </Link>
          .
        </p>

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

        {payload && !payload.tableExists && (
          <div className="rounded-xl border border-[var(--warning)] bg-[var(--surface)] p-4 space-y-1">
            <p className="text-sm font-semibold text-[var(--warning)]">
              Computador ainda não ativado (migration pendente)
            </p>
            <p className="text-xs text-[var(--text-muted)] leading-relaxed">
              A tabela de atividade ainda não foi aplicada no banco. As rodadas seguem
              nos horários (9h/14h/19h) e o resultado continua na aba Fila — assim que a
              migration for aplicada, cada passo da rodada aparece aqui.
            </p>
          </div>
        )}
      </section>

      {payload?.tableExists && (
        <>
          <section
            aria-label="Tela do computador"
            className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3 sm:p-5"
          >
            <div className="text-xs font-mono font-semibold text-[var(--text-muted)]">
              TELA
            </div>
            {latestScreenshot?.screenshotDataUrl ? (
              <figure className="space-y-2">
                {/* Screenshot do worker (data URL): img simples, sem otimizador. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={latestScreenshot.screenshotDataUrl}
                  alt={`Screenshot do computador do Bot Loja às ${formatTime(latestScreenshot.createdAt)} — ${latestScreenshot.title}`}
                  loading="lazy"
                  className="w-full max-w-full rounded-xl border border-[var(--border)]"
                />
                <figcaption className="text-xs font-mono text-[var(--text-muted)]">
                  {latestScreenshot.title} · {formatWhen(latestScreenshot.createdAt)}{" "}
                  {formatTime(latestScreenshot.createdAt)}
                </figcaption>
              </figure>
            ) : (
              <EmptyState
                title="Nenhum screenshot ainda"
                description="A coleta de produtos roda via scraper e não abre navegador — o screenshot aparece aqui quando o navegador do bot trabalhar de verdade."
              />
            )}
          </section>

          {latestGroup ? (
            <section
              aria-label="Linha do tempo da rodada mais recente"
              className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3 sm:p-5"
            >
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <h3 className="text-sm font-semibold">
                  {isActive ? "Rodada em andamento" : "Rodada mais recente"} —{" "}
                  {slotLabel(latestGroup.slot)}
                </h3>
                <span className="text-xs font-mono text-[var(--text-muted)]">
                  {runOutcome(latestGroup)}
                </span>
              </div>
              <ol className="space-y-3">
                {latestGroup.events.map((event, eventIndex) => {
                  const detail = summarizeDetail(event.detail ?? {});
                  return (
                    <li
                      key={event.id}
                      className="plutao-stagger-in flex gap-3"
                      style={{
                        animationDelay: `${Math.min(eventIndex, 10) * 50}ms`,
                      }}
                    >
                      <span
                        aria-hidden="true"
                        className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${kindDotClass(event.kind)}`}
                      />
                      <div className="min-w-0">
                        <p className="text-sm leading-snug">
                          <span className="font-mono text-xs text-[var(--text-muted)]">
                            {formatTime(event.createdAt)}{" "}
                          </span>
                          {event.title}
                        </p>
                        {detail && (
                          <p className="text-xs text-[var(--text-muted)] break-words">
                            {detail}
                          </p>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </section>
          ) : (
            <EmptyState
              title="Nenhuma sessão registrada ainda"
              description="Quando a próxima rodada começar (9h, 14h ou 19h), cada passo dela aparece aqui em tempo quase real."
            />
          )}

          {previousGroups.length > 0 && (
            <section
              aria-label="Rodadas anteriores"
              className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3 sm:p-5"
            >
              <div className="text-xs font-mono font-semibold text-[var(--text-muted)]">
                RODADAS ANTERIORES
              </div>
              <ul className="space-y-2">
                {previousGroups.map((group) => (
                  <li
                    key={group.runKey}
                    className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-[var(--border)] bg-[var(--base)] p-3 text-xs"
                  >
                    <span className="font-semibold">{slotLabel(group.slot)}</span>
                    <span className="font-mono text-[var(--text-muted)]">
                      {formatWhen(group.lastAt)}
                    </span>
                    <span
                      className={
                        runOutcome(group) === "falhou"
                          ? "text-[var(--danger)] font-semibold"
                          : runOutcome(group) === "concluída"
                            ? "text-[var(--success)] font-semibold"
                            : "text-[var(--warning)] font-semibold"
                      }
                    >
                      {runOutcome(group)}
                    </span>
                    <span className="font-mono text-[var(--text-muted)]">
                      <RollingNumber value={group.events.length} /> evento(s)
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
