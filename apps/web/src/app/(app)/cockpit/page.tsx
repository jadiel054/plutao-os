"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Activity,
  ArrowRight,
  CircleCheck,
  CircleX,
  Clock3,
  Cpu,
  Gauge,
  Loader2,
  Plus,
  Radar,
  RefreshCw,
  Search,
  Send,
  Target,
  TriangleAlert,
} from "lucide-react";
import { Header } from "@/components/Header";
import { MobileNav } from "@/components/MobileNav";
import { ToastContainer, ToastMessage, ToastType } from "@/components/Toast";
import { CockpitAgentFab } from "@/components/CockpitAgentFab";
import { CockpitComputerInterventionPanel } from "@/components/CockpitComputerInterventionPanel";
import { CockpitWorkerQueuePanel } from "@/components/CockpitWorkerQueuePanel";
import { runAutonomousMission } from "@/lib/cockpit/runAutonomousMission";
import { formatModelLabel } from "@/lib/runtime/model/label";
import { createMissionIntake } from "@/lib/missions/intakeClient";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  MissionStatusBadge,
  PageHeader,
  SectionHeader,
  StatCard,
} from "@/components/ui";
import { cn } from "@/lib/ui/cn";

type MissionRow = {
  id: string;
  objective: string;
  status: string;
  definitionOfDone: string | null;
  createdAt: string;
};

const FILTERS = [
  { id: "all", label: "Todas" },
  { id: "active", label: "Em execução" },
  { id: "done", label: "Concluídas" },
  { id: "attention", label: "Atenção" },
] as const;

function formatDate(value: string): string {
  try {
    return new Date(value).toLocaleString("pt-BR", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "—";
  }
}

export default function CockpitPage() {
  const router = useRouter();
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const [userEmail, setUserEmail] = useState("");
  const [missions, setMissions] = useState<MissionRow[]>([]);
  const [objective, setObjective] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [modelConfigured, setModelConfigured] = useState(false);
  const [modelInfo, setModelInfo] = useState("");
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["id"]>("all");
  const [query, setQuery] = useState("");

  const addToast = useCallback((message: string, type: ToastType = "info", title?: string) => {
    setToasts((prev) => [...prev, { id: crypto.randomUUID(), message, type, title }]);
  }, []);
  const dismissToast = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  const loadMissions = useCallback(async () => {
    try {
      const res = await fetch("/api/missions", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        setMissions(data.missions ?? []);
      }
    } catch {
      setError("Erro de rede ao carregar missões");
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
        await loadMissions();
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
        /* status opcional */
      }
    })();
  }, [router, loadMissions]);

  const counts = useMemo(() => {
    const active = missions.filter((m) =>
      ["EXECUTING", "RUNNING", "PLANNING", "UNDERSTANDING", "VERIFYING", "PENDING", "WAITING"].includes(
        m.status?.toUpperCase()
      )
    ).length;
    const done = missions.filter((m) => m.status?.toUpperCase() === "COMPLETED").length;
    const attention = missions.filter((m) =>
      ["FAILED", "BLOCKED", "NEEDS_INPUT", "CANCELLED"].includes(m.status?.toUpperCase())
    ).length;
    return { active, done, attention };
  }, [missions]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return missions.filter((mission) => {
      const status = mission.status?.toUpperCase() ?? "";
      if (filter === "active" && !["EXECUTING", "RUNNING", "PLANNING", "UNDERSTANDING", "VERIFYING", "PENDING", "WAITING"].includes(status)) {
        return false;
      }
      if (filter === "done" && status !== "COMPLETED") return false;
      if (filter === "attention" && !["FAILED", "BLOCKED", "NEEDS_INPUT", "CANCELLED"].includes(status)) {
        return false;
      }
      if (term && !mission.objective.toLowerCase().includes(term)) return false;
      return true;
    });
  }, [missions, filter, query]);

  const createMission = async () => {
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
      await loadMissions();
    } catch {
      addToast("Erro de rede", "error");
    } finally {
      setActionBusy(null);
    }
  };

  if (loading) {
    return (
      <div className="min-h-dvh">
        <Header />
        <div className="mx-auto max-w-6xl space-y-4 px-4 py-8">
          <div className="skeleton h-9 w-64" />
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[0, 1, 2, 3].map((index) => (
              <div key={index} className="skeleton h-28 rounded-2xl" />
            ))}
          </div>
          <div className="skeleton h-56 rounded-2xl" />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-dvh pb-24 text-[var(--text-primary)] sm:pb-8">
      <Header userEmail={userEmail} onNotify={(msg, type) => addToast(msg, type)} />
      <main className="mx-auto w-full max-w-6xl space-y-7 px-4 py-7 sm:px-6 lg:px-8">
        <PageHeader
          eyebrow="Operações"
          icon={<Radar size={13} />}
          title="Cockpit de missões"
          description="Fila do worker, execução e evidências. A mesma verdade que o Chat e o banco — sem conclusão sem prova."
          actions={
            <>
              <Button variant="secondary" icon={<RefreshCw size={14} />} onClick={() => void loadMissions()}>
                Atualizar
              </Button>
              <Button
                variant="primary"
                icon={<Plus size={15} />}
                onClick={() => composerRef.current?.focus()}
              >
                Nova missão
              </Button>
            </>
          }
        />

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard label="Missões" value={missions.length} icon={<Target size={15} />} tone="accent" />
          <StatCard label="Em andamento" value={counts.active} icon={<Activity size={15} />} tone="accent" />
          <StatCard label="Concluídas" value={counts.done} icon={<CircleCheck size={15} />} tone="success" />
          <StatCard
            label="Atenção"
            value={counts.attention}
            icon={<TriangleAlert size={15} />}
            tone={counts.attention > 0 ? "warning" : "neutral"}
          />
        </div>

        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_330px]">
          <div className="space-y-5">
            <Card glow className="overflow-hidden">
              <div className="border-b border-[var(--v2-line)] p-5">
                <SectionHeader
                  icon={<Plus size={15} />}
                  title="Nova missão"
                  description="Descreva o objetivo. A Nix conduz o alinhamento e o plano antes de executar."
                />
              </div>
              <div className="space-y-3 p-5">
                <textarea
                  ref={composerRef}
                  value={objective}
                  onChange={(e) => setObjective(e.target.value)}
                  placeholder="Ex.: Construir um sistema de agendamento para a barbearia, com login, painel do dia e confirmação por WhatsApp…"
                  className="field min-h-[96px] resize-y text-[13.5px]"
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                      e.preventDefault();
                      void createMission();
                    }
                  }}
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[10.5px] text-[var(--v2-text-3)]">
                    ⌘↵ para criar · uma aprovação libera a execução
                  </p>
                  <Button
                    variant="primary"
                    icon={actionBusy === "create_mission" ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                    disabled={!!actionBusy || !objective.trim()}
                    onClick={() => void createMission()}
                  >
                    {actionBusy === "create_mission" ? "Criando…" : "Criar missão"}
                  </Button>
                </div>
              </div>
            </Card>

            <section className="space-y-3">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <SectionHeader title={`Missões (${missions.length})`} description="Estado real, sem simulação." />
                <div className="flex flex-wrap items-center gap-1.5">
                  {FILTERS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      data-active={filter === item.id}
                      onClick={() => setFilter(item.id)}
                      className="chip cursor-pointer px-2.5 py-1 text-[10.5px]"
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              {missions.length > 6 ? (
                <div className="relative">
                  <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--v2-text-3)]" />
                  <input
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Buscar missão por objetivo…"
                    className="field field-icon text-[12.5px]"
                    aria-label="Buscar missão"
                  />
                </div>
              ) : null}

              {filtered.length === 0 ? (
                <EmptyState
                  icon={<Target size={22} />}
                  title={missions.length === 0 ? "Nenhuma missão ainda" : "Nenhuma missão neste filtro"}
                  description={
                    missions.length === 0
                      ? "Descreva um objetivo acima para abrir a primeira missão com plano, execução e evidência."
                      : "Troque o filtro ou ajuste a busca para ver outras missões."
                  }
                  action={
                    missions.length === 0 ? (
                      <Button variant="primary" icon={<Plus size={15} />} onClick={() => composerRef.current?.focus()}>
                        Criar primeira missão
                      </Button>
                    ) : null
                  }
                />
              ) : (
                <ul className="space-y-2.5">
                  {filtered.map((mission) => {
                    const isRunning = actionBusy === `run_${mission.id}`;
                    const status = mission.status?.toUpperCase() ?? "PENDING";
                    const canRun = !["COMPLETED", "CANCELLED"].includes(status);
                    return (
                      <li key={mission.id}>
                        <Card interactive className="group p-4">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <MissionStatusBadge status={mission.status} />
                                <span className="flex items-center gap-1 font-mono text-[9.5px] text-[var(--v2-text-3)]">
                                  <Clock3 size={10} />
                                  {formatDate(mission.createdAt)}
                                </span>
                              </div>
                              <p className="mt-2.5 line-clamp-2 text-[13.5px] font-medium leading-snug text-[var(--v2-text)]">
                                {mission.objective}
                              </p>
                              {mission.definitionOfDone ? (
                                <p className="mt-1 line-clamp-1 text-[11px] text-[var(--v2-text-3)]">
                                  DoD: {mission.definitionOfDone}
                                </p>
                              ) : null}
                            </div>
                            <ArrowRight
                              size={15}
                              className="mt-1 shrink-0 text-[var(--v2-text-3)] transition-transform group-hover:translate-x-0.5"
                            />
                          </div>

                          <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-[var(--v2-line)] pt-3">
                            {canRun ? (
                              <Button
                                size="sm"
                                variant="secondary"
                                icon={isRunning ? <Loader2 size={12} className="animate-spin" /> : <Activity size={12} />}
                                disabled={!!actionBusy}
                                onClick={() => {
                                  setActionBusy(`run_${mission.id}`);
                                  void runAutonomousMission({
                                    missionId: mission.id,
                                    status: mission.status,
                                    execution: null,
                                    taskId: null,
                                    modelConfigured,
                                    onStatus: () => void loadMissions(),
                                    onExecution: () => {},
                                    onEvidence: () => {},
                                    onError: (msg) => addToast(msg, "error"),
                                    onToast: addToast,
                                  }).finally(() => {
                                    setActionBusy(null);
                                    void loadMissions();
                                  });
                                }}
                              >
                                Executar
                              </Button>
                            ) : null}
                            <Button
                              size="sm"
                              variant="primary"
                              icon={<ArrowRight size={12} />}
                              onClick={() => router.push(`/cockpit/missions/${mission.id}`)}
                            >
                              Abrir console
                            </Button>
                            <span className="ml-auto font-mono text-[9px] text-[var(--v2-text-3)]">
                              {mission.id.slice(0, 8)}
                            </span>
                          </div>
                        </Card>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>

          <aside className="space-y-4">
            <Card className="p-4">
              <SectionHeader title="Runtime" description="Fila durável desta conta" icon={<Gauge size={15} />} />
              <div className="mt-4">
                <CockpitWorkerQueuePanel onNotify={addToast} />
              </div>
            </Card>

            <Card className="p-4">
              <SectionHeader title="Modelo ativo" description="Execução do agente" icon={<Cpu size={15} />} />
              <div className="mt-4 rounded-xl border border-[var(--v2-line)] bg-white/[0.02] p-3">
                <div className="flex items-center gap-2">
                  <span
                    className={cn(
                      "status-dot",
                      modelConfigured ? "text-emerald-400" : "text-amber-400"
                    )}
                  />
                  <p className="text-[12px] font-medium text-[var(--v2-text)]">
                    {modelConfigured ? modelInfo || "Configurado" : "Não configurado"}
                  </p>
                </div>
                <p className="mt-1.5 text-[10.5px] leading-relaxed text-[var(--v2-text-3)]">
                  {modelConfigured
                    ? "O runtime pode executar planos com o provedor atual."
                    : "Defina MODEL_API_KEY ou escolha um modelo local para executar missões."}
                </p>
                <Button
                  size="sm"
                  variant="ghost"
                  className="mt-2 px-0"
                  icon={<ArrowRight size={12} />}
                  onClick={() => router.push("/modelos")}
                >
                  Gerenciar modelos
                </Button>
              </div>
            </Card>

            <Card className="p-4">
              <SectionHeader
                title="Intervenções"
                description="Decisões que precisam de você"
                icon={<TriangleAlert size={15} />}
              />
              <div className="mt-3">
                <CockpitComputerInterventionPanel />
              </div>
            </Card>

            <div className="rounded-2xl border border-[var(--selo)]/20 bg-[linear-gradient(135deg,rgba(61,190,130,0.12),rgba(61,190,130,0.02))] p-4">
              <div className="flex items-center gap-2 text-[11.5px] font-semibold text-[#c9ffdf]">
                <Badge tone="accent" dot>
                  Ao vivo
                </Badge>
              </div>
              <p className="mt-2 text-[11px] leading-relaxed text-[var(--v2-text-2)]">
                O Cockpit mostra jobs, leases e retomadas do worker. Falhas aparecem com código e ação de
                recuperação — nunca como um erro genérico.
              </p>
            </div>
          </aside>
        </div>

        {error ? (
          <p className="rounded-xl border border-rose-500/30 bg-rose-500/[0.06] p-3 font-mono text-[11px] text-rose-300">
            {error}
          </p>
        ) : null}
      </main>
      <MobileNav />
      <CockpitAgentFab missionId={null} />
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
