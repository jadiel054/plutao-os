"use client";

import { humanizeActivityText, humanizeStateLabel, humanizeToolName } from "@/lib/chat/humanizeActivity";
import { useState } from "react";
import type { MissionEvent, MissionPlanV1, MissionStep } from "@plutao/domain";
import { isStepInFailureLoop } from "@plutao/domain";
import { MissionGraphView } from "@/components/MissionGraphView";

function formatAt(at: string): string {
  try {
    const d = new Date(at);
    if (Number.isNaN(d.getTime())) return at;
    return d.toLocaleTimeString("pt-BR", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return at;
  }
}

export function MissionExecutionView({
  plan,
  onInspect,
  onFix,
  onTest,
  onStop,
  busy,
  graph,
  graphRuntime,
  jobStatus,
  specialistProfiles,
  specialistsEditable,
  onSpecialistChange,
}: {
  plan: MissionPlanV1;
  onInspect?: (step: MissionStep) => void;
  onFix?: (step: MissionStep) => void;
  onTest?: (step: MissionStep) => void;
  onStop?: () => void;
  busy?: boolean;
  graph?: unknown;
  graphRuntime?: unknown;
  jobStatus?: string | null;
  specialistProfiles?: Array<{ id: string; label: string }>;
  specialistsEditable?: boolean;
  onSpecialistChange?: (nodeId: string, specialistProfileId: string | null) => void;
}) {
  const [open, setOpen] = useState(true);
  const events = [...plan.events].reverse().slice(0, 40);
  const active =
    plan.steps.find((s) => s.id === plan.steps[plan.currentStepIndex]?.id) ??
    plan.steps.find((s) => isStepInFailureLoop(s.status) || s.status === "RUNNING");

  const toolCount = plan.events.filter((e) => e.kind === "tool").length;
  const failCount = plan.events.filter((e) => e.kind === "step_failed").length;
  const stopped = plan.events.some((e) => e.kind === "stopped");
  const inFailure = active && isStepInFailureLoop(active.status);

  return (
    <div
      className={`rounded-2xl border bg-[var(--surface)]/60 overflow-hidden ${
        inFailure
          ? "border-amber-500/35 mission-motion mission-motion--failed"
          : "border-[var(--border)]"
      }`}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-2 px-3 py-2.5 text-left relative z-[1]"
      >
        <div className="min-w-0">
          <p className="text-xs font-mono uppercase tracking-wide text-[var(--text-muted)]">
            Execução
          </p>
          <p className="text-xs text-[var(--text-secondary)] truncate">
            {stopped
              ? "Parada pelo usuário"
              : active
                ? `${active.title} · ${humanizeStateLabel(active.status)}`
                : "Aguardando execução"}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0 text-xs font-mono text-[var(--text-muted)]">
          <span>{toolCount} ferramentas</span>
          {failCount > 0 ? (
            <span className="text-[var(--warning)]">{failCount} falhas</span>
          ) : null}
          <span>{open ? "▾" : "▸"}</span>
        </div>
      </button>

      {open ? (
        <div className="border-t border-[var(--border)]/60 px-3 pb-3 pt-2 space-y-3 relative z-[1]">
          <div className="flex flex-wrap gap-2">
            {onStop ? (
              <button
                type="button"
                disabled={busy || stopped}
                onClick={onStop}
                className="px-2.5 py-1 rounded-lg border border-[var(--danger)]/40 text-[var(--danger)] text-xs disabled:opacity-40"
              >
                Parar missão
              </button>
            ) : null}
          </div>

          {inFailure ? (
            <div className="rounded-xl border border-[var(--warning)]/50 bg-[var(--warning)]/10 px-3 py-2 space-y-2">
              <p className="text-xs text-amber-200 font-medium">
                Passo bloqueado — ciclo de correção obrigatório
              </p>
              {active.failureCause ? (
                <p className="text-xs text-amber-100/85">
                  Causa: {humanizeActivityText(active.failureCause)}
                </p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                {active.status === "FAILED" && onInspect ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onInspect(active)}
                    className="px-2.5 py-1 rounded-lg border border-[var(--border)] text-xs disabled:opacity-40"
                  >
                    Inspecionar
                  </button>
                ) : null}
                {active.status === "INSPECTING" && onFix ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onFix(active)}
                    className="px-2.5 py-1 rounded-lg border border-[var(--border)] text-xs disabled:opacity-40"
                  >
                    Corrigir
                  </button>
                ) : null}
                {active.status === "FIXING" && onTest ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onTest(active)}
                    className="px-2.5 py-1 rounded-lg bg-[var(--selo)] text-[var(--base)] text-xs font-semibold disabled:opacity-40"
                  >
                    Testar
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}

          {graph ? (
            <MissionGraphView
              graph={graph}
              runtime={graphRuntime}
              jobStatus={jobStatus}
              specialistProfiles={specialistProfiles}
              specialistsEditable={specialistsEditable}
              specialistsBusy={busy}
              onSpecialistChange={onSpecialistChange}
            />
          ) : null}

          {events.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)] italic py-1">
              Nenhuma ação registrada ainda.
            </p>
          ) : (
            <ul className="max-h-40 overflow-y-auto space-y-1.5">
              {events.map((ev: MissionEvent) => (
                <li
                  key={ev.id}
                  className="flex gap-2 text-xs leading-snug"
                >
                  <span className="font-mono text-[var(--text-muted)] shrink-0 w-14">
                    {formatAt(ev.at)}
                  </span>
                  <span className="text-[var(--text-primary)] min-w-0">
                    <span className="text-[var(--text-muted)] font-mono mr-1">
                      {humanizeToolName(ev.kind)}
                    </span>
                    {humanizeActivityText(ev.label)}
                    {ev.detail ? (
                      <span className="block text-[var(--text-secondary)] truncate">
                        {humanizeActivityText(ev.detail)}
                      </span>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
