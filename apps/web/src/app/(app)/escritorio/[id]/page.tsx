"use client";
/**
 * Sala individual do bot no Escritório Digital (/escritorio/[id]).
 *
 * Identidade do bot + computador individual (sessão real da conversa de chat
 * do bot, via BotMonitor) + ambiente de trabalho completo reutilizado da
 * PR #217 (chat, tarefas, workspace, memória, comunicação, integrações,
 * atividade). Nenhuma simulação: estados vêm das APIs reais.
 */
import { Component, useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Header } from "@/components/Header";
import { BotAvatar } from "@/components/bots/BotAvatar";
import { BotEnvironment } from "@/components/bots/BotEnvironment";
import { BotMonitor } from "@/components/office/BotMonitor";
import { fetchJson, type BotDetail } from "@/lib/bots/client";

type Toast = { id: string; message: string; type: "info" | "success" | "error" };

/**
 * Fronteira de erro por seção da sala: se o monitor ou o ambiente quebrar
 * ao renderizar, só aquela seção mostra o erro honesto com retry — a sala
 * inteira nunca mais vira "Application error".
 */
class RoomSectionBoundary extends Component<
  { label: string; children: ReactNode },
  { failed: boolean; attempt: number }
> {
  state = { failed: false, attempt: 0 };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error(`[sala do bot] seção "${this.props.label}" quebrou ao renderizar`, error);
  }

  render() {
    if (this.state.failed) {
      return (
        <div
          data-testid="room-section-error"
          className="rounded-2xl border border-rose-500/40 bg-rose-950/30 p-4 text-center"
        >
          <p className="text-sm text-rose-200">
            A seção {this.props.label} não conseguiu abrir. O resto da sala continua aqui.
          </p>
          <button
            type="button"
            onClick={() =>
              this.setState((prev) => ({ failed: false, attempt: prev.attempt + 1 }))
            }
            className="mt-3 min-h-11 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm text-[var(--text-primary)] hover:border-[var(--selo)]"
          >
            Tentar de novo
          </button>
        </div>
      );
    }
    return <div key={this.state.attempt}>{this.props.children}</div>;
  }
}

const AUTONOMY_LABELS: Record<string, string> = {
  standard: "Autonomia padrão",
  supervised: "Autonomia supervisionada",
  autonomous: "Autonomia ampla",
};

export default function BotRoomPage() {
  const params = useParams<{ id: string }>();
  const botId = typeof params?.id === "string" ? params.id : "";

  const [bot, setBot] = useState<BotDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);

  const notify = useCallback((message: string, type: Toast["type"] = "info") => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setToasts((prev) => [...prev, { id, message, type }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4000);
  }, []);

  const loadBot = useCallback(async () => {
    if (!botId) return;
    setLoading(true);
    setError(null);
    setNotFound(false);
    try {
      // A API responde `{ bot: {...} }` (mesmo contrato de /bots/[id]).
      // Tratar a resposta como o bot direto deixava name/id undefined e o
      // BotAvatar quebrava no .trim() — era o crash da sala inteira.
      const data = await fetchJson<{ bot?: BotDetail | null }>(
        `/api/bots/${encodeURIComponent(botId)}`
      );
      const detail = data?.bot;
      if (!detail || typeof detail.id !== "string" || typeof detail.name !== "string") {
        throw new Error("Resposta inesperada ao carregar o bot. Tente novamente.");
      }
      setBot(detail);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Falha ao carregar o bot";
      if (message.includes("404") || message.toLowerCase().includes("not found")) {
        setNotFound(true);
      } else {
        setError(message);
      }
    } finally {
      setLoading(false);
    }
  }, [botId]);

  useEffect(() => {
    void loadBot();
  }, [loadBot]);

  const autonomyLabel = (level: string | undefined) =>
    AUTONOMY_LABELS[level ?? "standard"] ?? AUTONOMY_LABELS.standard;

  return (
    <main className="min-h-screen bg-[var(--base)] pb-24 md:pb-8">
      <Header />

      {loading ? (
        <div className="mx-auto w-full max-w-6xl px-4 py-16 text-center text-sm text-[var(--text-muted)]" data-testid="room-loading">
          Abrindo a sala…
        </div>
      ) : null}

      {notFound && !loading ? (
        <div className="mx-auto w-full max-w-6xl px-4 py-16 text-center" data-testid="room-not-found">
          <p className="text-lg font-medium text-[var(--text-primary)]">Sala não encontrada</p>
          <p className="mt-2 text-sm text-[var(--text-muted)]">
            Este bot não existe ou pertence a outra conta.
          </p>
          <Link
            href="/escritorio"
            className="mt-6 inline-flex items-center rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm text-[var(--text-primary)] hover:border-[var(--selo)]"
          >
            ← Voltar ao Escritório
          </Link>
        </div>
      ) : null}

      {error && !loading && !notFound ? (
        <div className="mx-auto w-full max-w-6xl px-4 py-16 text-center" data-testid="room-error">
          <p className="text-sm text-rose-400">{error}</p>
          <button
            type="button"
            onClick={() => void loadBot()}
            className="mt-6 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm text-[var(--text-primary)] hover:border-[var(--selo)]"
          >
            Tentar novamente
          </button>
        </div>
      ) : null}

      {bot && !loading ? (
        <div className="mx-auto w-full max-w-6xl px-4 py-6 space-y-6">
          {/* Cabeçalho da sala: identidade persistida do bot. */}
          <div className="flex flex-col gap-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-4 min-w-0">
              <BotAvatar
                name={bot.name}
                avatar={bot.avatar}
                avatarUrl={bot.avatarUrl ?? null}
                size={56}
              />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="truncate text-xl font-semibold text-[var(--text-primary)]">
                    {bot.name}
                  </h1>
                  {bot.handle ? (
                    <span className="rounded-md border border-[var(--border)] px-2 py-0.5 font-mono text-[11px] text-[var(--selo)]">
                      {bot.handle}
                    </span>
                  ) : null}
                  {bot.isArchived ? (
                    <span className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] uppercase tracking-wide text-amber-300">
                      Arquivado
                    </span>
                  ) : null}
                </div>
                {bot.description ? (
                  <p className="mt-1 line-clamp-2 text-sm text-[var(--text-secondary)]">
                    {bot.description}
                  </p>
                ) : null}
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  {autonomyLabel(bot.autonomyLevel)}
                  {bot.memoryEnabled ? "" : " · Memória desativada"}
                </p>
              </div>
            </div>
            <Link
              href="/escritorio"
              className="inline-flex shrink-0 items-center rounded-xl border border-[var(--border)] px-3 py-2 text-sm text-[var(--text-secondary)] hover:border-[var(--selo)] hover:text-[var(--text-primary)]"
            >
              ← Escritório
            </Link>
          </div>

          {/* Computador individual: sessão real da conversa de chat do bot. */}
          <RoomSectionBoundary label="do computador">
            <BotMonitor bot={bot} />
          </RoomSectionBoundary>

          {/* Ambiente completo do bot (reutilizado da PR #217). */}
          <RoomSectionBoundary label="do ambiente de trabalho">
            <BotEnvironment bot={bot} onBotChanged={() => void loadBot()} notify={notify} />
          </RoomSectionBoundary>
        </div>
      ) : null}

      {/* Toasts da sala (ações do ambiente, uploads, erros reais). */}
      <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex flex-col gap-2" aria-live="polite">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            data-testid="room-toast"
            className={`pointer-events-auto rounded-xl border px-4 py-2 text-sm shadow-lg backdrop-blur ${
              toast.type === "error"
                ? "border-rose-500/40 bg-rose-950/80 text-rose-200"
                : toast.type === "success"
                  ? "border-emerald-500/40 bg-emerald-950/80 text-emerald-200"
                  : "border-[var(--border)] bg-[var(--surface)] text-[var(--text-primary)]"
            }`}
          >
            {toast.message}
          </div>
        ))}
      </div>
    </main>
  );
}
