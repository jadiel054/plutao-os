"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Activity,
  Ban,
  CheckCircle2,
  Cpu,
  GitBranch,
  Loader2,
  Smartphone,
  Timer,
  TriangleAlert,
} from "lucide-react";
import { Header } from "@/components/Header";
import { MobileNav } from "@/components/MobileNav";
import { Badge, Button, EmptyState, PageHeader, StatCard } from "@/components/ui";
import { cn } from "@/lib/ui/cn";

type Task = {
  id: string;
  executor: string;
  prompt: string;
  deviceSerial: string;
  status: string;
  githubRunId: string | null;
  summary: string | null;
  error: string | null;
  createdAt: string;
};

const LABELS: Record<string, string> = {
  artemis: "ARTEMIS",
  maestro: "Maestro",
  appium: "Appium",
  playwright: "Playwright",
  androidworld: "AndroidWorld",
};

const FILTERS = [{ id: "all", label: "Todos" }, ...Object.entries(LABELS).map(([id, label]) => ({ id, label }))];

function toneFor(status: string): "success" | "info" | "warning" | "danger" | "neutral" {
  if (["completed", "passed", "success"].includes(status)) return "success";
  if (["running", "executing", "in_progress"].includes(status)) return "info";
  if (["pending", "queued", "waiting"].includes(status)) return "warning";
  if (["failed", "error", "cancelled"].includes(status)) return "danger";
  return "neutral";
}

function formatWhen(value: string): string {
  try {
    return new Date(value).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
  } catch {
    return "—";
  }
}

export default function ArtemisPage() {
  const router = useRouter();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [filter, setFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const me = await fetch("/api/auth/me", { cache: "no-store" });
    if (!me.ok) {
      router.replace("/login");
      return;
    }
    const res = await fetch(`/api/automation/tasks${filter === "all" ? "" : `?executor=${filter}`}`, {
      cache: "no-store",
    });
    if (!res.ok) {
      setError("Não foi possível carregar os executores.");
      setLoading(false);
      return;
    }
    setError("");
    setTasks((await res.json()).tasks ?? []);
    setLoading(false);
  }, [filter, router]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 10_000);
    return () => clearInterval(timer);
  }, [load]);

  const cancel = async (id: string) => {
    await fetch(`/api/artemis/tasks/${id}/cancel`, {
      method: "POST",
      body: JSON.stringify({ reason: "Cancelada no painel" }),
    });
    await load();
  };

  const stats = useMemo(() => {
    const running = tasks.filter((t) => ["running", "executing", "in_progress"].includes(t.status)).length;
    const done = tasks.filter((t) => ["completed", "passed", "success"].includes(t.status)).length;
    const failed = tasks.filter((t) => ["failed", "error"].includes(t.status)).length;
    return { running, done, failed };
  }, [tasks]);

  return (
    <div className="min-h-dvh pb-24 text-[var(--text-primary)] sm:pb-8">
      <Header />
      <main className="mx-auto w-full max-w-6xl space-y-6 px-4 py-7 sm:px-6 lg:px-8">
        <PageHeader
          eyebrow="Automação"
          icon={<Cpu size={13} />}
          title="Executores"
          description="ARTEMIS, Maestro, Appium, Playwright e AndroidWorld. Cada execução é assíncrona, auditável e entrega evidência ao poller — nada é simulado."
          actions={
            <Button variant="secondary" size="sm" onClick={() => void load()} icon={<Activity size={14} />}>
              Atualizar
            </Button>
          }
        />

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard label="Execuções" value={tasks.length} icon={<Cpu size={15} />} />
          <StatCard label="Em andamento" value={stats.running} tone="accent" icon={<Loader2 size={15} className={stats.running ? "animate-spin" : ""} />} />
          <StatCard label="Concluídas" value={stats.done} tone="success" icon={<CheckCircle2 size={15} />} />
          <StatCard label="Com falha" value={stats.failed} tone={stats.failed ? "danger" : "neutral"} icon={<TriangleAlert size={15} />} />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setFilter(item.id)}
              className="chip"
              data-active={filter === item.id}
            >
              {item.label}
            </button>
          ))}
        </div>

        {error ? (
          <p className="rounded-xl border border-rose-500/30 bg-rose-500/[0.06] px-4 py-3 text-xs text-rose-300">{error}</p>
        ) : null}

        {loading ? (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="skeleton h-24 rounded-2xl" />
            ))}
          </div>
        ) : tasks.length === 0 ? (
          <EmptyState
            icon={<Cpu size={20} />}
            title="Nenhuma execução por aqui"
            description="Peça uma missão ao Nix no Chat ou dispare um teste pelo Maestro. O resultado aparecerá nesta fila com status e evidências."
          />
        ) : (
          <div className="space-y-2.5">
            {tasks.map((task) => {
              const live = ["pending", "running", "queued", "executing"].includes(task.status);
              return (
                <article key={task.id} className="panel panel-interactive p-4 sm:p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--v2-line)] bg-white/[0.03] text-[var(--selo)]">
                        <Smartphone size={15} />
                      </span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[13.5px] font-semibold">{LABELS[task.executor] ?? task.executor}</span>
                          <Badge tone={toneFor(task.status)} dot={live}>
                            {task.status.replaceAll("_", " ")}
                          </Badge>
                        </div>
                        <p className="mt-1 line-clamp-2 text-[12.5px] leading-relaxed text-[var(--v2-text-2)]">{task.prompt}</p>
                      </div>
                    </div>
                    {live ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-rose-300 hover:text-rose-200"
                        onClick={() => void cancel(task.id)}
                        icon={<Ban size={13} />}
                      >
                        Cancelar
                      </Button>
                    ) : null}
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-[var(--v2-line)] pt-3 text-[11px] text-[var(--v2-text-3)]">
                    <span className="inline-flex items-center gap-1.5">
                      <Smartphone size={11} /> {task.deviceSerial || "sem device"}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <Timer size={11} /> {formatWhen(task.createdAt)}
                    </span>
                    {task.githubRunId ? (
                      <span className="inline-flex items-center gap-1.5">
                        <GitBranch size={11} /> run {task.githubRunId}
                      </span>
                    ) : null}
                  </div>
                  {task.summary ? (
                    <p className="mt-2 rounded-lg bg-white/[0.02] px-3 py-2 text-[11.5px] text-[var(--v2-text-2)]">{task.summary}</p>
                  ) : null}
                  {task.error ? (
                    <p className={cn("mt-2 rounded-lg border border-rose-500/20 bg-rose-500/[0.05] px-3 py-2 text-[11.5px] text-rose-300")}>
                      {task.error}
                    </p>
                  ) : null}
                </article>
              );
            })}
          </div>
        )}
      </main>
      <MobileNav />
    </div>
  );
}
