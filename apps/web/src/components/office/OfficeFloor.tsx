"use client";
/**
 * Andar do Escritório Digital — visão geral da equipe (frente 0040).
 *
 * Cada "sala" é um bot real do usuário com o estado operacional DERIVADO de
 * dados persistidos (missões, delegações, relatórios — `/api/escritorio`).
 * Atualização em tempo real via SSE (`/api/escritorio/stream`), com fallback
 * honesto para polling quando o stream falha. Nenhum estado fabricado.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { BotAvatar } from "@/components/bots/BotAvatar";
import { fetchJson } from "@/lib/bots/client";
import { humanizeActivityText, humanizeStateLabel } from "@/lib/chat/humanizeActivity";
import { displayBotHandle } from "@/lib/bots/handle";

export type OfficeBotDTO = {
  id: string;
  name: string;
  description: string | null;
  avatar: string | null;
  avatarUrl: string | null;
  handle: string | null;
  autonomyLevel: string;
  memoryEnabled: boolean;
  isArchived: boolean;
  officeStatus: string;
  presenceLabel?: string;
  presenceTone?: string;
  presenceObjective?: string | null;
  waitingLogin?: boolean;
  cancelledWait?: boolean;
  availability: "busy" | "available";
  runningMissions: number;
  activeExecutions?: number;
  pendingApprovalMissions: number;
  failedMissions: number;
  completedMissions: number;
  totalMissions: number;
  currentMission: { id: string; objective: string; currentState: string; delegationRole: string | null } | null;
  delegatedMissions: number;
  delegationsMade: number;
  lastReport: { id: string; body: string; missionId: string | null; createdAt: string | null } | null;
};

export type OfficeOverviewDTO = {
  generatedAt: string;
  bots: OfficeBotDTO[];
  nix: { runningMissions: number; pendingApprovalMissions: number; failedMissions: number };
  team: { total: number; active: number; archived: number; busy: number; withProblems: number; activeDelegations: number };
  needsAttention: Array<{ botId: string; name: string; reason: string }>;
};

const STATUS_STYLE: Record<string, { label: string; className: string; pulse?: boolean }> = {
  disponivel: { label: "Disponível", className: "bg-emerald-500/15 text-emerald-400" },
  trabalhando: { label: "Trabalhando", className: "bg-[var(--selo)]/15 text-[var(--selo)]", pulse: true },
  colaborando: { label: "Colaborando", className: "bg-indigo-500/15 text-indigo-300", pulse: true },
  aguardando_aprovacao: { label: "Aguardando você", className: "bg-amber-500/15 text-amber-400" },
  aguardando_login: { label: "Esperando seu login", className: "bg-amber-500/15 text-amber-400", pulse: true },
  problema: { label: "Com problema", className: "bg-red-500/15 text-red-400" },
  concluiu: { label: "Concluiu", className: "bg-emerald-500/10 text-emerald-300" },
  arquivado: { label: "Arquivado", className: "bg-white/5 text-[var(--text-muted)]" },
};

const ATTENTION_LABEL: Record<string, string> = {
  aguardando_aprovacao: "aguardando sua aprovação",
  aguardando_login: "esperando seu login no card seguro",
  falha_recente: "falha recente — pode precisar de intervenção",
};

function StatusBadge({ bot }: { bot: OfficeBotDTO }) {
  const style = STATUS_STYLE[bot.officeStatus] ?? STATUS_STYLE.disponivel;
  // Selo = projeção única de presença quando ela diz algo acionável
  // (esperando login nomeado, trabalhando, espera cancelada); o
  // officeStatus só nomeia o resto (disponível/problema/concluiu).
  const presenceWins =
    !bot.isArchived &&
    Boolean(bot.presenceLabel) &&
    (bot.waitingLogin ||
      bot.cancelledWait ||
      bot.presenceTone === "working" ||
      bot.presenceTone === "human" ||
      bot.presenceTone === "waiting" ||
      bot.presenceLabel!.startsWith("verificando"));
  const label = presenceWins
    ? bot.presenceLabel!.charAt(0).toUpperCase() + bot.presenceLabel!.slice(1)
    : style.label;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${style.className}`}
      data-testid="office-bot-status"
    >
      <span
        aria-hidden
        className={`inline-block h-1.5 w-1.5 rounded-full bg-current ${style.pulse ? "animate-pulse" : ""}`}
      />
      {label}
    </span>
  );
}

export function OfficeFloor() {
  const [overview, setOverview] = useState<OfficeOverviewDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const esRef = useRef<EventSource | null>(null);

  const loadOnce = useCallback(async () => {
    setError(null);
    try {
      const data = await fetchJson<OfficeOverviewDTO>("/api/escritorio");
      setOverview(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao carregar o escritório.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOnce();
  }, [loadOnce]);

  // Tempo real honesto: SSE do servidor (poll leve com diff de snapshot);
  // se o stream falhar, o fallback é polling do endpoint — nunca silêncio.
  useEffect(() => {
    let fallback: ReturnType<typeof setInterval> | null = null;
    try {
      const es = new EventSource("/api/escritorio/stream");
      esRef.current = es;
      es.addEventListener("escritorio", (msg) => {
        try {
          setOverview(JSON.parse((msg as MessageEvent).data) as OfficeOverviewDTO);
          setError(null);
          setLoading(false);
        } catch {
          /* frame corrompido: aguarda o próximo */
        }
      });
      es.addEventListener("erro", () => setError("Falha temporária ao atualizar o escritório."));
      es.onerror = () => {
        setLive(false);
        if (!fallback) fallback = setInterval(() => void loadOnce(), 20_000);
      };
      es.onopen = () => {
        setLive(true);
        if (fallback) {
          clearInterval(fallback);
          fallback = null;
        }
      };
    } catch {
      fallback = setInterval(() => void loadOnce(), 20_000);
    }
    return () => {
      esRef.current?.close();
      if (fallback) clearInterval(fallback);
    };
  }, [loadOnce]);

  if (loading && !overview) {
    return (
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" data-testid="office-loading">
        {[0, 1, 2].map((index) => (
          <div key={index} className="h-44 animate-pulse rounded-2xl border border-[var(--border)] bg-[var(--surface)]" />
        ))}
      </div>
    );
  }

  if (error && !overview) {
    return (
      <div
        className="flex flex-col items-center gap-3 rounded-2xl border border-[var(--border)] p-10 text-center text-sm text-[var(--text-secondary)]"
        data-testid="office-error"
      >
        <span>{error}</span>
        <button
          type="button"
          onClick={() => void loadOnce()}
          className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs hover:border-[var(--selo)] cursor-pointer"
        >
          Recarregar
        </button>
      </div>
    );
  }

  const data = overview!;
  const activeBots = data.bots.filter((bot) => !bot.isArchived);
  const archivedBots = data.bots.filter((bot) => bot.isArchived);

  return (
    <div className="space-y-6" data-testid="office-floor">
      {/* Supervisão geral — resumo real da equipe. */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="office-summary">
        {[
          { label: "Profissionais ativos", value: `${data.team.active}` },
          { label: "Trabalhando agora", value: `${data.team.busy}` },
          { label: "Delegações ativas", value: `${data.team.activeDelegations}` },
          { label: "Com problemas", value: `${data.team.withProblems}` },
        ].map((stat) => (
          <div key={stat.label} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
            <div className="text-xl font-semibold text-[var(--text-primary)]">{stat.value}</div>
            <div className="text-xs text-[var(--text-secondary)]">{stat.label}</div>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
        <span>
          {live ? "Atualizando em tempo real" : "Atualizando periodicamente"} · Nix: {data.nix.runningMissions} missão(ões)
          própria(s) em execução
        </span>
        {error ? <span className="text-red-400">{error}</span> : null}
      </div>

      {data.needsAttention.length ? (
        <div className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm" data-testid="office-attention">
          <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-amber-400">
            Precisam da sua atenção
          </div>
          <ul className="space-y-1">
            {data.needsAttention.map((entry) => (
              <li key={`${entry.botId}-${entry.reason}`} className="flex items-center justify-between gap-2">
                <span className="text-[var(--text-primary)]">
                  {entry.name} — {ATTENTION_LABEL[entry.reason] ?? humanizeActivityText(entry.reason)}
                </span>
                <Link
                  href={`/escritorio/${entry.botId}`}
                  className="text-xs text-[var(--selo)] hover:underline cursor-pointer"
                >
                  abrir sala →
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Salas — cada card leva à sala do bot. */}
      {activeBots.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--border)] p-10 text-center text-sm text-[var(--text-secondary)]">
          Nenhum profissional na equipe ainda. Crie um bot na página Bots e ele ganhará uma sala aqui.
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" data-testid="office-rooms">
          {activeBots.map((bot) => (
            <Link
              key={bot.id}
              href={`/escritorio/${bot.id}`}
              className="group rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 transition-colors hover:border-[var(--selo)]"
              data-testid="office-room"
            >
              <div className="flex items-start gap-3">
                <BotAvatar name={bot.name} avatar={bot.avatar} avatarUrl={bot.avatarUrl} size={44} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate font-medium text-[var(--text-primary)]">{bot.name}</span>
                    <StatusBadge bot={bot} />
                  </div>
                  <div className="mt-0.5 truncate text-xs text-[var(--text-secondary)]">
                    {bot.description?.slice(0, 90) || displayBotHandle(bot.handle) || "Sem especialidade definida"}
                  </div>
                </div>
              </div>
              <div className="mt-3 space-y-1 text-xs text-[var(--text-secondary)]">
                {bot.currentMission ? (
                  <div className="truncate">
                    <span className="text-[var(--text-primary)]">Missão:</span>{" "}
                    {humanizeActivityText(bot.currentMission.objective).slice(0, 80)}
                    {bot.currentMission.delegationRole ? ` · ${humanizeStateLabel(bot.currentMission.delegationRole)}` : ""}
                  </div>
                ) : (bot.activeExecutions ?? bot.runningMissions) > 0 ||
                  bot.waitingLogin ||
                  bot.cancelledWait ||
                  bot.presenceTone === "working" ||
                  bot.presenceTone === "waiting" ||
                  bot.presenceTone === "human" ? (
                  // Tarefa do run sem missão: nomeia a tarefa/espera,
                  // nunca "Sem missão" contradizendo o selo.
                  <div className="truncate">
                    <span className="text-[var(--text-primary)]">Tarefa:</span>{" "}
                    {bot.presenceObjective
                      ? humanizeActivityText(bot.presenceObjective).slice(0, 80)
                      : bot.presenceLabel
                        ? bot.presenceLabel.charAt(0).toUpperCase() + bot.presenceLabel.slice(1)
                        : "em andamento no navegador"}
                  </div>
                ) : (
                  <div>Sem missão em execução</div>
                )}
                <div className="flex flex-wrap gap-x-3">
                  <span>{bot.activeExecutions ?? bot.runningMissions} em execução</span>
                  <span>{bot.delegatedMissions} recebidas por delegação</span>
                  {bot.delegationsMade > 0 ? <span>{bot.delegationsMade} delegações feitas</span> : null}
                </div>
                <div className="flex flex-wrap gap-x-3">
                  <span>{bot.completedMissions}/{bot.totalMissions} concluídas</span>
                  {bot.failedMissions > 0 ? <span className="text-red-400">{bot.failedMissions} falhas</span> : null}
                  {bot.lastReport?.createdAt ? (
                    <span>último relatório: {new Date(bot.lastReport.createdAt).toLocaleString("pt-BR")}</span>
                  ) : null}
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}

      {archivedBots.length ? (
        <div>
          <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
            Arquivados
          </div>
          <div className="flex flex-wrap gap-2" data-testid="office-archived">
            {archivedBots.map((bot) => (
              <Link
                key={bot.id}
                href={`/escritorio/${bot.id}`}
                className="flex items-center gap-2 rounded-full border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--text-secondary)] hover:border-[var(--selo)]"
              >
                <BotAvatar name={bot.name} avatar={bot.avatar} avatarUrl={bot.avatarUrl} size={20} />
                {bot.name}
              </Link>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
