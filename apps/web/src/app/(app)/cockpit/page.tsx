"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Header } from "@/components/Header";
import { ToastContainer, ToastMessage, ToastType } from "@/components/Toast";
import { CockpitAgentFab } from "@/components/CockpitAgentFab";
import { CockpitComputerInterventionPanel } from "@/components/CockpitComputerInterventionPanel";
import { ApprovalHistory } from "@/components/ApprovalHistory";
import { runAutonomousMission } from "@/lib/cockpit/runAutonomousMission";
import { formatModelLabel } from "@/lib/runtime/model/label";
import { createMissionIntake } from "@/lib/missions/intakeClient";
import { ConfirmDialog, EmptyState, SkeletonList } from "@/components/ui/foundation";
import { RollingNumber } from "@/components/bots/store/StoreSpaceUi";
import { BlurSwapText, PullToRefresh } from "@/components/ui/micro";
import {
  canCancelMission,
  canRunMission,
  countMissions,
  missionNeedsAttention,
  missionStatusLabel,
  missionToneClass,
} from "@/lib/cockpit/missionView";

type MissionRow = {
  id: string;
  objective: string;
  status: string;
  definitionOfDone: string | null;
  createdAt: string;
};

export default function CockpitPage() {
  const router = useRouter();
  const [userEmail, setUserEmail] = useState("");
  const [missions, setMissions] = useState<MissionRow[]>([]);
  const [objective, setObjective] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [modelConfigured, setModelConfigured] = useState(false);
  const [modelInfo, setModelInfo] = useState("");
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [cancelTarget, setCancelTarget] = useState<MissionRow | null>(null);

  const addToast = (message: string, type: ToastType = "info", title?: string) => {
    setToasts((prev) => [...prev, { id: crypto.randomUUID(), message, type, title }]);
  };
  const dismissToast = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  const refreshMissions = useCallback(async () => {
    const res = await fetch("/api/missions", { cache: "no-store" });
    if (res.ok) {
      const data = await res.json();
      setMissions(data.missions ?? []);
    }
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const me = await fetch("/api/auth/me", { cache: "no-store" });
        if (!me.ok) {
          router.replace("/login");
          return;
        }
        const meData = await me.json();
        setUserEmail(meData.user?.email ?? "");
        await refreshMissions();
      } catch {
        setError("Erro de rede ao carregar cockpit");
      } finally {
        setLoading(false);
      }
    })();
    void (async () => {
      try {
        const s = await fetch("/api/model/status", { cache: "no-store" });
        if (s.ok) {
          const d = await s.json();
          setModelConfigured(!!d.configured);
          if (d.configured) setModelInfo(d.label ?? formatModelLabel(d.provider, d.model));
        }
      } catch {
        /* ignore */
      }
    })();
  }, [router, refreshMissions]);

  if (loading) {
    return (
      <div className="min-h-dvh bg-[var(--base)] px-4 py-8">
        <div className="mx-auto w-full max-w-4xl space-y-4">
          <p className="text-sm font-semibold text-[var(--text-primary)]">Cockpit de Operações</p>
          <SkeletonList rows={4} />
        </div>
      </div>
    );
  }

  const counts = countMissions(missions);
  const attention = missions.filter((m) => missionNeedsAttention(m.status));

  async function cancelMission(mission: MissionRow) {
    setActionBusy(`cancel:${mission.id}`);
    try {
      const res = await fetch(`/api/missions/${mission.id}/stop`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!res.ok) {
        addToast("Não foi possível cancelar a missão", "error");
        return;
      }
      addToast("Missão cancelada", "success");
      setCancelTarget(null);
      const list = await fetch("/api/missions", { cache: "no-store" });
      if (list.ok) setMissions((await list.json()).missions ?? []);
    } catch {
      addToast("Erro de rede ao cancelar", "error");
    } finally {
      setActionBusy(null);
    }
  }

  return (
    <div className="min-h-dvh flex flex-col bg-[var(--base)] text-[var(--text-primary)] pb-20 sm:pb-8">
      <Header userEmail={userEmail} onNotify={(msg, type) => addToast(msg, type)} />
      <PullToRefresh onRefresh={refreshMissions}>
      <main className="flex-1 mx-auto max-w-4xl w-full min-w-0 px-3 py-5 space-y-5 sm:px-4 sm:py-8 sm:space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[var(--border)] pb-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Cockpit de Operações</h1>
            <p className="text-xs text-[var(--text-muted)]">
              Fila do worker, missões e execução autônoma
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[
            ["Missões", counts.total],
            ["Rodando", counts.running],
            ["Precisa de você", counts.attention],
            ["Concluídas", counts.completed],
          ].map(([label, value]) => (
            <div
              key={label}
              className={`min-w-0 rounded-xl border p-3 ${
                label === "Precisa de você" && counts.attention > 0
                  ? "border-[var(--warning)]/60 bg-[var(--warning)]/10"
                  : "border-[var(--border)] bg-[var(--surface)]"
              }`}
            >
              <p className="break-words text-[11px] uppercase leading-tight tracking-wide text-[var(--text-muted)] sm:text-xs">{label}</p>
              <p className="mt-1 text-xl font-bold text-[var(--text-primary)]">
                <RollingNumber value={Number(value)} />
              </p>
            </div>
          ))}
        </div>

        {attention.length > 0 ? (
          <section className="rounded-2xl border border-[var(--warning)]/60 bg-[var(--warning)]/10 p-4 space-y-2">
            <h2 className="text-sm font-semibold text-[var(--warning)]">
              {attention.length === 1
                ? "1 missão precisa de você"
                : `${attention.length} missões precisam de você`}
            </h2>
            <ul className="space-y-1.5">
              {attention.slice(0, 3).map((m) => (
                <li key={m.id}>
                  <button
                    type="button"
                    onClick={() => router.push(`/cockpit/missions/${m.id}`)}
                    className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-left text-sm"
                  >
                    <span className="min-w-0 break-words">{m.objective}</span>
                    <span className={`shrink-0 rounded-full border px-2 py-1 text-xs ${missionToneClass(m.status)}`}>
                      <BlurSwapText text={missionStatusLabel(m.status)} />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {/* SUPERFÍCIE DE ORIGEM: intervenções de missões criadas aqui são
            resolvidas aqui, sem navegar até o Chat. */}
        <CockpitComputerInterventionPanel />

        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3 shadow-xs">
          <div className="text-xs font-mono font-semibold text-[var(--text-muted)]">MODELO</div>
          <p className="break-all text-xs font-mono text-[var(--selo)]">
            {modelConfigured ? modelInfo || "configurado" : "não configurado — defina MODEL_API_KEY"}
          </p>
        </section>

        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
          <h2 className="text-sm font-semibold">Nova missão</h2>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void (async () => {
                if (!objective.trim()) return;
                setActionBusy("create_mission");
                try {
                  const res = await createMissionIntake({
                    objective: objective.trim(),
                    source: "cockpit",
                    idempotencyKey: crypto.randomUUID(),
                  });
                  if (!res.ok) {
                    addToast("Falha ao criar missão", "error");
                    return;
                  }
                  setObjective("");
                  addToast("Missão criada", "success");
                  const list = await fetch("/api/missions", { cache: "no-store" });
                  if (list.ok) {
                    const data = await list.json();
                    setMissions(data.missions ?? []);
                  }
                } catch {
                  addToast("Erro de rede", "error");
                } finally {
                  setActionBusy(null);
                }
              })();
            }}
            className="space-y-3"
          >
            <textarea
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-base min-h-[80px]"
              value={objective}
              onChange={(e) => setObjective(e.target.value)}
              placeholder="Objetivo da missão…"
            />
            <button
              type="submit"
              disabled={!!actionBusy || !objective.trim()}
              className="min-h-11 px-4 py-2 rounded-xl bg-[var(--accent)] text-[var(--base)] text-sm font-semibold disabled:opacity-50"
            >
              Criar missão
            </button>
          </form>
        </section>

        <section className="space-y-3">
          <h2 className="text-sm font-semibold">Missões ({missions.length})</h2>
          {missions.length === 0 ? (
            <EmptyState
              title="Nenhuma missão ainda"
              description="Descreva um objetivo no formulário acima e a Nix planeja, executa e prova a entrega aqui."
            />
          ) : (
            <ul className="space-y-2">
              {missions.map((m, index) => (
                <li
                  key={m.id}
                  style={{ "--chat-enter-delay": `${Math.min(index, 8) * 40}ms` } as React.CSSProperties}
                  className="chat-bubble rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="min-w-0 break-words text-sm font-medium">{m.objective}</p>
                    <span className={`shrink-0 rounded-full border px-2 py-1 text-xs ${missionToneClass(m.status)}`}>
                      <BlurSwapText text={missionStatusLabel(m.status)} />
                    </span>
                  </div>
                  <p className="break-all text-xs font-mono text-[var(--text-muted)]">
                    {new Date(m.createdAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })} · ID {m.id.slice(0, 8)}…
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="min-h-11 rounded-xl bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--base)]"
                      onClick={() => router.push(`/cockpit/missions/${m.id}`)}
                    >
                      Abrir console
                    </button>
                    {canRunMission(m.status) ? (
                      <button
                        type="button"
                        disabled={!!actionBusy}
                        className="min-h-11 rounded-xl border border-[var(--border)] px-4 py-2 text-sm disabled:opacity-50"
                        onClick={() =>
                          void runAutonomousMission({
                            missionId: m.id,
                            status: m.status,
                            execution: null,
                            taskId: null,
                            modelConfigured,
                            onStatus: () => {},
                            onExecution: () => {},
                            onEvidence: () => {},
                            onError: (msg) => addToast(msg, "error"),
                            onToast: addToast,
                          })
                        }
                      >
                        ▶ Executar
                      </button>
                    ) : null}
                    {canCancelMission(m.status) ? (
                      <button
                        type="button"
                        disabled={!!actionBusy}
                        className="min-h-11 rounded-xl border border-[var(--danger)]/50 px-4 py-2 text-sm text-[var(--danger)] disabled:opacity-50"
                        onClick={() => setCancelTarget(m)}
                      >
                        Cancelar
                      </button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <ApprovalHistory />

        {error && <p className="rounded-xl border border-[var(--danger)]/40 bg-[var(--danger)]/10 p-3 text-sm text-[var(--danger)]">{error}</p>}
      </main>
      </PullToRefresh>
      
      <ConfirmDialog
        open={!!cancelTarget}
        title="Cancelar esta missão?"
        detail={{
          does: "Para a execução e marca a missão como cancelada.",
          doesNot: "Não apaga evidências, artefatos nem o histórico já registrado.",
          target: cancelTarget?.objective,
          reversible: false,
          reversibleNote: "Para retomar, crie uma nova missão com o mesmo objetivo.",
          requestedBy: "Você",
        }}
        confirmLabel="Cancelar missão"
        cancelLabel="Voltar"
        busy={!!actionBusy}
        onConfirm={() => cancelTarget && void cancelMission(cancelTarget)}
        onCancel={() => setCancelTarget(null)}
      />
      <CockpitAgentFab missionId={null} />
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
