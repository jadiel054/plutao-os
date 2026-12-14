"use client";

/**
 * Aba Executores (fatias E1+E2 do estudo ARTEMIS, 2026-12-14).
 * E1: alcançável pela navegação (menu Mais), nunca trava em
 * "Carregando…" (erro nomeado + tentar de novo), resultado visível
 * (summary/trace), detalhe ao tocar, cancelar com confirmação
 * detalhada, estado vazio útil, skeleton.
 * E2: configuração/health sem expor segredo e criação pela tela —
 * o disparo cai no Write Gate e a barra "Uma tarefa precisa de
 * análise" é a única entrada do card (padrão PR #277). Executor
 * indisponível aparece desabilitado com o motivo.
 * Três superfícies: app/APK e navegador mobile — cards, detalhe como
 * folha inferior, toque ≥44px, 320px sem corte; desktop — grade e
 * modal centrado. Cores só por tokens da paleta.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Header } from "@/components/Header";
import { ConfirmDialog, EmptyState, SkeletonList } from "@/components/ui/foundation";
import { PendingApprovalBar } from "@/components/PendingApprovalBar";
import { ApprovalReviewSheet, useApprovalReview, type ApprovalReviewGate } from "@/components/ApprovalReview";
import { EXECUTOR_LABELS, taskStatusLabel, type ExecutorStatus, type ExecutorsHealth } from "@/lib/artemis/status";

type Task = {
  id: string; executor: string; prompt: string; deviceSerial: string; status: string;
  githubRunId: string | null; gateId: string | null; traceUrl: string | null;
  summary: string | null; error: string | null; createdAt: string; updatedAt: string;
};
type StatusPayload = {
  executors: ExecutorStatus[]; health: ExecutorsHealth;
  poller: { registered: boolean; note: string };
};

const EXECUTOR_IDS = Object.keys(EXECUTOR_LABELS);
const GATE_PROVIDERS = new Set(EXECUTOR_IDS);

function formatWhen(iso: string | null): string {
  if (!iso) return "nunca";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "nunca" : date.toLocaleString("pt-BR");
}
function executorLabel(id: string): string {
  return EXECUTOR_LABELS[id as keyof typeof EXECUTOR_LABELS] ?? id;
}

export default function ArtemisPage() {
  const router = useRouter();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [filter, setFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [status, setStatus] = useState<StatusPayload | null>(null);
  const [statusError, setStatusError] = useState("");
  const [gates, setGates] = useState<ApprovalReviewGate[]>([]);
  const [detail, setDetail] = useState<Task | null>(null);
  const [cancelTarget, setCancelTarget] = useState<Task | null>(null);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [formExecutor, setFormExecutor] = useState("playwright");
  const [formPrompt, setFormPrompt] = useState("");
  const [formUrl, setFormUrl] = useState("");
  const [formFlow, setFormFlow] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");
  const createRef = useRef<HTMLDivElement | null>(null);
  const review = useApprovalReview(gates);

  const load = useCallback(async () => {
    try {
      const me = await fetch("/api/auth/me", { cache: "no-store" });
      if (!me.ok) { router.replace("/login"); return; }
      const [tasksRes, statusRes, gatesRes] = await Promise.all([
        fetch(`/api/automation/tasks${filter === "all" ? "" : `?executor=${filter}`}`, { cache: "no-store" }),
        fetch("/api/artemis/status", { cache: "no-store" }),
        fetch("/api/gates", { cache: "no-store" }),
      ]);
      if (!tasksRes.ok) {
        setError(tasksRes.status === 503
          ? "A lista de execuções está indisponível no servidor agora (503). Nada foi perdido — tente de novo."
          : `Não foi possível carregar as execuções (erro ${tasksRes.status}).`);
      } else {
        setTasks(((await tasksRes.json()) as { tasks?: Task[] }).tasks ?? []);
        setError("");
        setUpdatedAt(new Date());
      }
      if (statusRes.ok) { setStatus((await statusRes.json()) as StatusPayload); setStatusError(""); }
      else setStatusError("Não foi possível ler a configuração dos executores agora.");
      if (gatesRes.ok) {
        const payload = (await gatesRes.json()) as { gates?: ApprovalReviewGate[] };
        setGates((payload.gates ?? []).filter((gate) => GATE_PROVIDERS.has(gate.provider)));
      }
    } catch {
      setError("Sem conexão com o servidor para carregar as execuções. Verifique a internet e tente de novo.");
    } finally {
      setLoading(false);
    }
  }, [filter, router]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 10_000);
    return () => clearInterval(timer);
  }, [load]);

  const selectedStatus = useMemo(
    () => status?.executors.find((executor) => executor.id === formExecutor) ?? null,
    [status, formExecutor],
  );

  async function create() {
    if (!selectedStatus?.creatable || creating) return;
    setCreating(true); setCreateError(""); setNotice("");
    try {
      const body: Record<string, unknown> = { nonce: crypto.randomUUID(), prompt: formPrompt.trim() };
      let url = "/api/automation/tasks";
      if (formExecutor === "artemis") url = "/api/artemis/tasks";
      else {
        body.executor = formExecutor;
        if (formExecutor === "playwright") { body.url = formUrl.trim(); body.actions = []; }
        if (formExecutor === "maestro") body.flow = formFlow;
        if (formExecutor === "appium") body.actions = [];
      }
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const payload = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; gatePending?: boolean; output?: string };
      if (!res.ok || payload.ok === false) {
        setCreateError(payload.error ?? `Não foi possível criar a execução (erro ${res.status}).`);
        return;
      }
      const gatePending = payload.gatePending || (payload.output ?? "").includes("GATE_PENDING");
      setNotice(gatePending
        ? "Execução aguardando sua análise — use a barra de aprovação abaixo. Nada roda antes do seu sim."
        : "Execução criada e despachada. O resultado aparece aqui quando o reconciliador confirmar.");
      setFormPrompt(""); setFormUrl(""); setFormFlow("");
      await load();
    } catch {
      setCreateError("Sem conexão para criar a execução. Nada foi disparado.");
    } finally { setCreating(false); }
  }

  async function confirmCancel() {
    if (!cancelTarget || cancelBusy) return;
    setCancelBusy(true);
    try {
      const res = await fetch(`/api/artemis/tasks/${cancelTarget.id}/cancel`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Cancelada no painel de Executores" }),
      });
      if (!res.ok) setError(`Não foi possível cancelar (erro ${res.status}). A execução continua como estava.`);
      else { setNotice("Execução cancelada."); setDetail(null); }
    } catch {
      setError("Sem conexão para cancelar. A execução continua como estava.");
    } finally {
      setCancelBusy(false); setCancelTarget(null);
      await load();
    }
  }

  const inputClass = "min-h-11 w-full min-w-0 rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-base text-[var(--text-primary)]";

  return (
    <div className="min-h-dvh bg-[var(--base)] pb-24 text-[var(--text-primary)] sm:pb-8">
      <Header />
      <main className="mx-auto w-full max-w-5xl px-4 py-6 sm:py-8">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs uppercase tracking-[0.2em] text-[var(--selo)]">Executores</p>
            <h1 className="mt-1 text-2xl font-semibold">ARTEMIS e automação</h1>
            <p className="mt-2 max-w-2xl text-sm text-[var(--text-muted)]">
              Máquinas que executam pela Nix: Android, web e benchmarks. Toda escrita passa pelo seu card de aprovação antes de rodar.
            </p>
            {updatedAt ? <p className="mt-1 text-xs text-[var(--text-muted)]">Atualizado às {updatedAt.toLocaleTimeString("pt-BR")}</p> : null}
          </div>
          <label className="flex min-w-0 flex-col gap-1 text-xs text-[var(--text-muted)]">
            Filtrar executor
            <select aria-label="Filtrar executor" value={filter} onChange={(e) => setFilter(e.target.value)}
              className="min-h-11 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-sm text-[var(--text-primary)]">
              <option value="all">Todos</option>
              {EXECUTOR_IDS.map((id) => <option key={id} value={id}>{executorLabel(id)}</option>)}
            </select>
          </label>
        </div>

        <div className="mb-4"><PendingApprovalBar count={gates.length} onAnalyze={() => review.open()} /></div>
        {notice ? <div role="status" className="mb-4 rounded-xl border border-[var(--selo)]/40 bg-[var(--selo)]/10 p-4 text-sm">{notice}</div> : null}

        <section aria-label="Configuração dos executores" className="mb-6">
          <h2 className="mb-3 text-base font-semibold">Configuração</h2>
          {statusError ? (
            <div className="rounded-xl border border-[var(--danger)]/40 bg-[var(--danger)]/10 p-4 text-sm">
              {statusError}{" "}
              <button type="button" onClick={() => void load()} className="plutao-press min-h-11 font-semibold underline">Tentar de novo</button>
            </div>
          ) : !status ? <SkeletonList rows={2} /> : (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                {status.executors.map((executor) => (
                  <article key={executor.id} className="min-w-0 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="font-medium">{executor.label}</h3>
                      <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${executor.creatable ? "bg-[var(--selo)]/15 text-[var(--selo)]" : "bg-[var(--base)] text-[var(--text-muted)]"}`}>
                        {executor.creatable ? "Pronto" : executor.available ? "Configurado" : "Indisponível"}
                      </span>
                    </div>
                    <ul className="mt-3 space-y-1.5 text-xs">
                      {executor.pieces.map((piece) => (
                        <li key={piece.label} className="flex min-w-0 gap-2">
                          <span aria-hidden="true">{piece.present ? "✓" : "✕"}</span>
                          <span className="min-w-0">
                            <span className={piece.present ? "text-[var(--text-secondary)]" : "font-medium"}>{piece.label}</span>
                            {!piece.present ? <span className="block text-[var(--text-muted)]">{piece.hint}</span> : null}
                          </span>
                        </li>
                      ))}
                    </ul>
                    {executor.reason ? <p className="mt-3 text-xs leading-relaxed text-[var(--text-muted)]">{executor.reason}</p> : null}
                  </article>
                ))}
              </div>
              <p className="mt-3 text-xs leading-relaxed text-[var(--text-muted)]">
                Último disparo confirmado: {formatWhen(status.health.lastDispatchAt)} · última atividade: {formatWhen(status.health.lastActivityAt)} · ativas agora: {status.health.activeCount}. {status.poller.note}
              </p>
            </>
          )}
        </section>

        <section aria-label="Nova execução" className="mb-6" ref={createRef}>
          <h2 className="mb-3 text-base font-semibold">Nova execução</h2>
          <div className="grid gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <label className="flex min-w-0 flex-col gap-1 text-xs text-[var(--text-muted)]">
              Executor
              <select aria-label="Executor da nova execução" value={formExecutor} onChange={(e) => setFormExecutor(e.target.value)}
                className="min-h-11 w-full min-w-0 rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 text-sm text-[var(--text-primary)]">
                {(status?.executors ?? []).map((executor) => (
                  <option key={executor.id} value={executor.id} disabled={!executor.creatable}>
                    {executor.label}{executor.creatable ? "" : " — indisponível"}
                  </option>
                ))}
              </select>
            </label>
            {selectedStatus && !selectedStatus.creatable ? (
              <p className="text-xs leading-relaxed text-[var(--text-muted)]">{selectedStatus.reason ?? "Este executor não está disponível agora."}</p>
            ) : null}
            {formExecutor === "playwright" ? (
              <label className="flex min-w-0 flex-col gap-1 text-xs text-[var(--text-muted)]">
                Endereço da página (https)
                <input aria-label="Endereço da página" value={formUrl} onChange={(e) => setFormUrl(e.target.value)}
                  placeholder="https://exemplo.com" inputMode="url" className={inputClass} />
              </label>
            ) : null}
            {formExecutor === "maestro" ? (
              <label className="flex min-w-0 flex-col gap-1 text-xs text-[var(--text-muted)]">
                Fluxo Maestro (YAML)
                <textarea aria-label="Fluxo Maestro" value={formFlow} onChange={(e) => setFormFlow(e.target.value)} rows={5} className={`${inputClass} font-mono text-sm`} />
              </label>
            ) : null}
            <label className="flex min-w-0 flex-col gap-1 text-xs text-[var(--text-muted)]">
              Objetivo da execução
              <textarea aria-label="Objetivo da execução" value={formPrompt} onChange={(e) => setFormPrompt(e.target.value)} rows={3}
                placeholder="O que o executor deve fazer, em uma frase clara" className={inputClass} />
            </label>
            {createError ? <p role="alert" className="text-sm text-[var(--danger)]">{createError}</p> : null}
            <button type="button" disabled={!selectedStatus?.creatable || creating} onClick={() => void create()}
              className="plutao-press min-h-11 rounded-xl bg-[var(--selo)] px-4 text-sm font-semibold text-[var(--base)] disabled:cursor-not-allowed disabled:opacity-40">
              {creating ? "Enviando para análise…" : "Criar execução (pede sua aprovação)"}
            </button>
            <p className="text-xs text-[var(--text-muted)]">Nada roda direto: a criação vira um card de aprovação e só dispara depois do seu sim.</p>
          </div>
        </section>

        <section aria-label="Execuções">
          <h2 className="mb-3 text-base font-semibold">Execuções</h2>
          {error ? (
            <div role="alert" className="mb-4 rounded-xl border border-[var(--danger)]/40 bg-[var(--danger)]/10 p-4 text-sm">
              {error}{" "}
              <button type="button" onClick={() => void load()} className="plutao-press min-h-11 font-semibold underline">Tentar de novo</button>
            </div>
          ) : null}
          {loading ? <SkeletonList rows={3} /> : tasks.length === 0 && !error ? (
            <EmptyState title="Nenhuma execução ainda"
              description="Uma execução nasce quando você cria uma acima ou quando a Nix pede um executor numa missão. Toda escrita espera o seu card de aprovação."
              action={<button type="button" onClick={() => createRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
                className="plutao-press min-h-11 rounded-xl border border-[var(--border-strong)] px-4 text-sm font-semibold">Criar a primeira execução</button>} />
          ) : (
            <div className="grid gap-3">
              {tasks.map((task) => (
                <article key={task.id} className="min-w-0 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="font-medium">{executorLabel(task.executor)}</span>
                      <span className="rounded-full bg-[var(--base)] px-2 py-0.5 text-xs font-semibold text-[var(--selo)]">{taskStatusLabel(task.status)}</span>
                    </div>
                    <div className="flex shrink-0 gap-2">
                      <button type="button" onClick={() => setDetail(task)}
                        className="plutao-press min-h-11 rounded-xl border border-[var(--border-strong)] px-3 text-xs font-semibold">Detalhes</button>
                      {["pending", "running"].includes(task.status) ? (
                        <button type="button" onClick={() => setCancelTarget(task)}
                          className="plutao-press min-h-11 rounded-xl border border-[var(--danger)]/40 px-3 text-xs font-semibold text-[var(--danger)]">Cancelar</button>
                      ) : null}
                    </div>
                  </div>
                  <p className="mt-3 line-clamp-2 break-words text-sm text-[var(--text-secondary)]">{task.prompt}</p>
                  {task.summary ? <p className="mt-2 break-words rounded-xl bg-[var(--base)] p-3 text-sm">{task.summary}</p> : null}
                  {task.error ? <p className="mt-2 break-words text-xs text-[var(--danger)]">{task.error}</p> : null}
                  <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--text-muted)]">
                    <span className="break-all">Device: {task.deviceSerial}</span>
                    <span>{formatWhen(task.createdAt)}</span>
                    {task.githubRunId ? <span>Run: {task.githubRunId}</span> : null}
                    {task.traceUrl ? <a href={task.traceUrl} target="_blank" rel="noreferrer" className="font-semibold text-[var(--selo)] underline">Ver trace/evidence</a> : null}
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      </main>

      {detail ? (
        <div role="dialog" aria-modal="true" aria-label="Detalhe da execução"
          className="fixed inset-0 z-[100] flex items-end justify-center p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:items-center sm:p-4">
          <button type="button" aria-label="Fechar detalhe" onClick={() => setDetail(null)} className="absolute inset-0 bg-black/60 backdrop-blur-sm" />
          <div className="plutao-sheet-up relative max-h-[calc(100dvh-1.5rem)] w-full max-w-lg overflow-y-auto rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] p-4 shadow-2xl">
            <div className="mb-3 flex min-w-0 items-center justify-between gap-3">
              <h2 className="min-w-0 text-sm font-semibold">{executorLabel(detail.executor)} · {taskStatusLabel(detail.status)}</h2>
              <button type="button" onClick={() => setDetail(null)} aria-label="Fechar"
                className="plutao-press flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] text-sm">✕</button>
            </div>
            <dl className="space-y-3 text-sm">
              <div><dt className="text-xs font-semibold text-[var(--text-muted)]">Objetivo</dt><dd className="break-words">{detail.prompt}</dd></div>
              <div>
                <dt className="text-xs font-semibold text-[var(--text-muted)]">Resultado</dt>
                <dd className="break-words">{detail.summary ?? "Ainda sem resultado — ele chega quando o reconciliador confirmar o fim da execução."}</dd>
              </div>
              {detail.error ? <div><dt className="text-xs font-semibold text-[var(--text-muted)]">Erro</dt><dd className="break-words text-[var(--danger)]">{detail.error}</dd></div> : null}
              <div><dt className="text-xs font-semibold text-[var(--text-muted)]">Device</dt><dd className="break-all">{detail.deviceSerial}</dd></div>
              <div><dt className="text-xs font-semibold text-[var(--text-muted)]">Criada em</dt><dd>{formatWhen(detail.createdAt)}</dd></div>
              <div><dt className="text-xs font-semibold text-[var(--text-muted)]">Última atualização</dt><dd>{formatWhen(detail.updatedAt)}</dd></div>
              {detail.githubRunId ? <div><dt className="text-xs font-semibold text-[var(--text-muted)]">Run no GitHub</dt><dd>{detail.githubRunId}</dd></div> : null}
              {detail.gateId ? <div><dt className="text-xs font-semibold text-[var(--text-muted)]">Aprovação</dt><dd className="break-all">Card {detail.gateId}</dd></div> : null}
              {detail.traceUrl ? (
                <div><dt className="text-xs font-semibold text-[var(--text-muted)]">Trace/evidence</dt>
                  <dd><a href={detail.traceUrl} target="_blank" rel="noreferrer" className="font-semibold text-[var(--selo)] underline">Abrir trace</a></dd></div>
              ) : null}
            </dl>
          </div>
        </div>
      ) : null}

      <ConfirmDialog open={Boolean(cancelTarget)} title="Cancelar esta execução?"
        detail={{
          does: "Cancela a execução no GitHub Actions e marca como cancelada aqui. O executor para o que estiver fazendo.",
          doesNot: "Não desfaz o que o executor já fez no aparelho ou na página até agora.",
          target: cancelTarget ? `${executorLabel(cancelTarget.executor)} · ${cancelTarget.deviceSerial}` : undefined,
          reversible: false, reversibleNote: "para rodar de novo, crie uma nova execução",
          requestedBy: "Você, no painel de Executores",
        }}
        confirmLabel="Cancelar execução" cancelLabel="Manter rodando" busy={cancelBusy}
        onConfirm={() => void confirmCancel()} onCancel={() => setCancelTarget(null)} />

      <ApprovalReviewSheet gate={review.reviewGate} position={review.position} total={review.total} onClose={review.close}
        onResolved={(gate, result) => {
          review.advanceAfter(gate.id);
          setNotice(result.status === "executed"
            ? "Aprovado e despachado. A execução aparece na lista abaixo."
            : result.status === "rejected" ? "Recusado. Nada foi executado." : "Decisão registrada.");
          void load();
        }} />
    </div>
  );
}
