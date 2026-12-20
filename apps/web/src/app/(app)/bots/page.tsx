"use client";
/**
 * Hub de bots personalizados (/bots).
 *
 * Bots são assistentes independentes do agente principal Nix: cada um tem
 * instruções, ferramentas permitidas, conhecimento, modelo, memória e abertura
 * próprios. Aqui ficam busca, favoritos, ativos e arquivados.
 */
import { FormEvent, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Header } from "@/components/Header";
import { BotAvatar } from "@/components/bots/BotAvatar";
import { BOT_TOOL_CATALOG } from "@/lib/bots/constants";
import { deriveBotToolSummary } from "@/lib/bots/toolSummary";
import { fetchJson, modelLabel, statusLabel, type BotListItem } from "@/lib/bots/client";
import { displayBotHandle } from "@/lib/bots/handle";

type Tab = "active" | "favorites" | "archived";
type Toast = { id: string; message: string; type: "info" | "success" | "error" };

const TAB_LABELS: Record<Tab, string> = {
  active: "Ativos",
  favorites: "Favoritos",
  archived: "Arquivados",
};

function BotsPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [bots, setBots] = useState<BotListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<Tab>("active");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [isCreateOpen, setIsCreateOpen] = useState(searchParams.get("novo") === "1");
  const [createName, setCreateName] = useState("");
  const [createDescription, setCreateDescription] = useState("");
  const [createAvatar, setCreateAvatar] = useState("");
  const [creating, setCreating] = useState(false);

  const notify = useCallback((message: string, type: Toast["type"] = "info") => {
    const id = crypto.randomUUID();
    setToasts((prev) => [...prev, { id, message, type }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4000);
  }, []);

  const loadBots = useCallback(async () => {
    setError(null);
    try {
      const data = await fetchJson<{ bots: BotListItem[] }>("/api/bots?withStatus=1");
      setBots(data.bots ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao carregar bots.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBots();
  }, [loadBots]);

  const activeCount = bots.filter((b) => !b.isArchived).length;
  const favoriteCount = bots.filter((b) => b.isFavorite && !b.isArchived).length;
  const archivedCount = bots.filter((b) => b.isArchived).length;

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    return bots
      .filter((bot) => {
        if (tab === "archived") return bot.isArchived;
        if (bot.isArchived) return false;
        if (tab === "favorites") return bot.isFavorite;
        return true;
      })
      .filter((bot) => {
        if (!term) return true;
        const haystack = `${bot.name} ${bot.description ?? ""} ${(bot.toolSummary ?? deriveBotToolSummary(bot)).labels.join(" ")}`.toLowerCase();
        return haystack.includes(term);
      })
      .sort((a, b) => Number(b.isFavorite) - Number(a.isFavorite));
  }, [bots, tab, query]);

  const patchBot = async (id: string, body: Record<string, unknown>, successMessage: string) => {
    setBusyId(id);
    try {
      await fetchJson(`/api/bots/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      await loadBots();
      notify(successMessage, "success");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Falha ao atualizar bot.", "error");
    } finally {
      setBusyId(null);
    }
  };

  const duplicateBot = async (id: string) => {
    setBusyId(id);
    try {
      const data = await fetchJson<{ bot: { id: string; name: string } }>(
        `/api/bots/${encodeURIComponent(id)}/duplicate`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }
      );
      await loadBots();
      notify(`Bot duplicado: ${data.bot?.name ?? "cópia"}`, "success");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Falha ao duplicar bot.", "error");
    } finally {
      setBusyId(null);
    }
  };

  const createBot = async (event: FormEvent) => {
    event.preventDefault();
    if (!createName.trim()) return;
    setCreating(true);
    try {
      const data = await fetchJson<{ bot: { id: string } }>("/api/bots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: createName.trim(),
          description: createDescription.trim() || null,
          avatar: createAvatar.trim() || null,
        }),
      });
      notify("Bot criado. Complete as instruções no editor.", "success");
      router.push(`/bots/${data.bot.id}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Falha ao criar bot.", "error");
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="min-h-screen bg-[var(--base)] pb-24 text-[var(--text-primary)]">
      <Header />
      <main className="mx-auto max-w-6xl space-y-7 px-4 py-8 sm:px-8">
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[10px] font-mono uppercase tracking-[0.22em] text-[var(--selo)]">
              BOTS · ASSISTENTES PERSONALIZADOS
            </span>
            <button
              type="button"
              onClick={() => setIsCreateOpen(true)}
              className="rounded-xl border border-[var(--selo)]/50 bg-[var(--selo)]/10 px-3 py-1.5 text-xs font-mono font-semibold text-[var(--selo)] hover:bg-[var(--selo)]/20 cursor-pointer"
            >
              + Criar bot
            </button>
          </div>
          <h1 className="text-3xl font-black tracking-tight sm:text-4xl">Bots</h1>
          <p className="max-w-3xl text-sm leading-relaxed text-[var(--text-muted)]">
            Bots são assistentes independentes do Nix: cada um tem instruções, ferramentas permitidas,
            conhecimento, modelo, memória e abertura próprios. Abra um bot para conduzir uma conversa no Chat,
            duplique para criar variações ou arquive o que não usa mais.
          </p>
        </section>

        <Link
          href="/bots/loja"
          className="block rounded-2xl border border-[var(--selo)]/40 bg-[var(--selo)]/5 p-5 space-y-1 hover:bg-[var(--selo)]/10 transition-colors"
        >
          <span className="text-[10px] font-mono uppercase tracking-[0.22em] text-[var(--selo)]">
            BOT LOJA · AFILIADO MERCADO LIVRE
          </span>
          <span className="block text-base font-bold">Painel do Bot Loja →</span>
          <span className="block text-xs text-[var(--text-muted)] leading-relaxed">
            Rodadas das 9h/14h/19h com top 5 e roteiros, histórico completo e ações: rodar agora,
            escolher produto, salvar link de afiliado e marcar vídeo postado.
          </span>
        </Link>

        <section className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative w-full sm:max-w-sm">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar por nome, descrição ou ferramenta…"
              aria-label="Buscar bots"
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--selo)]/60 focus:outline-none"
            />
          </div>
          <div className="flex flex-wrap gap-1" role="tablist" aria-label="Filtrar bots">
            {(Object.keys(TAB_LABELS) as Tab[]).map((key) => {
              const count = key === "active" ? activeCount : key === "favorites" ? favoriteCount : archivedCount;
              return (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={tab === key}
                  onClick={() => setTab(key)}
                  className={`rounded-xl border px-3 py-1.5 text-xs font-mono transition-colors cursor-pointer ${
                    tab === key
                      ? "border-[var(--selo)]/60 bg-[var(--selo)]/15 text-[var(--selo)]"
                      : "border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {TAB_LABELS[key]} ({count})
                </button>
              );
            })}
          </div>
        </section>

        {error ? (
          <div className="rounded-2xl border border-rose-500/40 bg-rose-500/5 p-4 text-sm text-rose-300">
            {error}
          </div>
        ) : null}

        {loading ? (
          <p className="text-sm text-[var(--text-muted)]">Carregando bots…</p>
        ) : visible.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface)]/50 p-8 text-center">
            <p className="text-sm font-semibold text-[var(--text-primary)]">
              {bots.length === 0 ? "Nenhum bot ainda" : "Nenhum bot neste filtro"}
            </p>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              {bots.length === 0
                ? "Crie o primeiro bot: dê um nome, um propósito e escolha as ferramentas que ele pode usar."
                : "Ajuste a busca ou troque de aba para ver outros bots."}
            </p>
            {bots.length === 0 ? (
              <button
                type="button"
                onClick={() => setIsCreateOpen(true)}
                className="mt-4 rounded-xl bg-[var(--selo)] px-4 py-2 text-xs font-semibold text-[var(--base)] cursor-pointer"
              >
                Criar meu primeiro bot
              </button>
            ) : null}
          </div>
        ) : (
          <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {visible.map((bot) => {
              const busy = busyId === bot.id;
              return (
                <li
                  key={bot.id}
                  className="flex flex-col gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-sm"
                >
                  <div className="flex items-start gap-3">
                    <BotAvatar name={bot.name} avatar={bot.avatar} avatarUrl={bot.avatarUrl} size={44} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <h2 className="truncate text-sm font-bold text-[var(--text-primary)]">{bot.name}</h2>
                        {bot.isFavorite ? (
                          <span title="Favorito" aria-label="Favorito" className="text-amber-400">
                            ★
                          </span>
                        ) : null}
                      </div>
                      {bot.handle ? (
                        <p className="mt-0.5 truncate font-mono text-[10px] text-[var(--text-muted)]">{displayBotHandle(bot.handle)}</p>
                      ) : null}
                      <p className="mt-0.5 line-clamp-2 text-xs text-[var(--text-muted)]">
                        {bot.description || "Sem descrição."}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-1 text-[10px] font-mono">
                    {bot.operationalStatus ? (
                      <span
                        className={`rounded-md border px-1.5 py-0.5 ${
                          bot.operationalStatus.availability === "busy"
                            ? "border-amber-500/40 text-amber-300"
                            : "border-emerald-500/40 text-emerald-300"
                        }`}
                        title={
                          bot.operationalStatus.availability === "busy"
                            ? `${bot.operationalStatus.activeExecutions ?? bot.operationalStatus.runningMissions} em execução`
                            : "Sem execução agora"
                        }
                      >
                        {bot.operationalStatus.presence &&
                        (bot.operationalStatus.presence.waitingLogin ||
                          bot.operationalStatus.presence.cancelledWait ||
                          bot.operationalStatus.availability === "busy")
                          ? bot.operationalStatus.presence.label.charAt(0).toUpperCase() +
                            bot.operationalStatus.presence.label.slice(1) +
                            ((bot.operationalStatus.activeExecutions ?? 0) > 1
                              ? ` (${bot.operationalStatus.activeExecutions} em execução)`
                              : "")
                          : "Disponível"}
                      </span>
                    ) : null}
                    {bot.operationalStatus && bot.operationalStatus.failedMissions > 0 ? (
                      <span
                        className="rounded-md border border-rose-500/40 px-1.5 py-0.5 text-rose-300"
                        title={`${bot.operationalStatus.failedMissions} missão(ões) falharam`}
                      >
                        {bot.operationalStatus.failedMissions} falha(s)
                      </span>
                    ) : null}
                    <span className="rounded-md border border-[var(--border)] px-1.5 py-0.5 text-[var(--text-secondary)]">
                      {modelLabel(bot.model)}
                    </span>
                    <span className="rounded-md border border-[var(--border)] px-1.5 py-0.5 text-[var(--text-secondary)]">
                      {bot.memoryEnabled ? "Memória on" : "Memória off"}
                    </span>
                    <span
                      className={`rounded-md border px-1.5 py-0.5 ${
                        bot.isArchived
                          ? "border-amber-500/40 text-amber-300"
                          : "border-emerald-500/40 text-emerald-300"
                      }`}
                    >
                      {statusLabel(bot)}
                    </span>
                  </div>

                  {(() => {
                    // Ferramentas reais (allowlist + executor): o Bot Loja
                    // executa coleta/roteiros/fila mesmo sem allowlist —
                    // nunca "Somente conversa" com ferramenta contada.
                    const summary = bot.toolSummary ?? deriveBotToolSummary(bot);
                    return (
                      <div className="flex flex-wrap items-center gap-1">
                        {summary.onlyConversation ? (
                          <span className="text-[10px] text-[var(--text-muted)]">Somente conversa</span>
                        ) : (
                          <>
                            {summary.labels.slice(0, 4).map((label) => (
                              <span
                                key={label}
                                className="rounded-md bg-[var(--selo)]/10 px-1.5 py-0.5 text-[10px] text-[var(--selo)]"
                              >
                                {label}
                              </span>
                            ))}
                            {summary.count > 4 ? (
                              <span className="text-[10px] text-[var(--text-muted)]">+{summary.count - 4}</span>
                            ) : null}
                            <span className="text-[10px] text-[var(--text-muted)]">
                              · {summary.summaryLabel}
                            </span>
                          </>
                        )}
                      </div>
                    );
                  })()}

                  <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-1">
                    {bot.isArchived ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void patchBot(bot.id, { isArchived: false }, "Bot restaurado")}
                        className="rounded-lg bg-[var(--selo)] px-2.5 py-1 text-[11px] font-semibold text-[var(--base)] disabled:opacity-40 cursor-pointer"
                      >
                        Restaurar
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => router.push(`/chat?bot=${encodeURIComponent(bot.id)}`)}
                        className="rounded-lg bg-[var(--selo)] px-2.5 py-1 text-[11px] font-semibold text-[var(--base)] cursor-pointer"
                      >
                        Abrir no Chat
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => router.push(`/bots/${bot.id}`)}
                      className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      Editar
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void duplicateBot(bot.id)}
                      className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40 cursor-pointer"
                    >
                      Duplicar
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void patchBot(
                          bot.id,
                          { isFavorite: !bot.isFavorite },
                          bot.isFavorite ? "Removido dos favoritos" : "Bot favoritado"
                        )
                      }
                      aria-label={bot.isFavorite ? "Remover dos favoritos" : "Favoritar"}
                      className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-[11px] text-amber-300 hover:text-amber-200 disabled:opacity-40 cursor-pointer"
                    >
                      {bot.isFavorite ? "★" : "☆"}
                    </button>
                    {!bot.isArchived ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void patchBot(bot.id, { isArchived: true }, "Bot arquivado")}
                        className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-[11px] text-rose-300 hover:text-rose-200 disabled:opacity-40 cursor-pointer"
                      >
                        Arquivar
                      </button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)]/60 p-4">
          <h2 className="text-xs font-mono uppercase tracking-[0.16em] text-[var(--text-muted)]">
            Ferramentas que um bot pode receber
          </h2>
          <p className="mt-1 text-[11px] text-[var(--text-muted)]">
            Só as ferramentas marcadas no editor são executadas. As demais ficam desligadas — o bot explica a
            limitação em vez de simular a ação. Escritas em conectores pedem sua confirmação antes de gravar.
          </p>
          <div className="mt-2 flex flex-wrap gap-1">
            {BOT_TOOL_CATALOG.map((tool) => (
              <span
                key={tool.id}
                title={tool.description}
                className="rounded-md border border-[var(--border)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]"
              >
                {tool.label}
                {tool.risk === "high" ? " · risco alto" : ""}
              </span>
            ))}
          </div>
        </section>
      </main>

      {isCreateOpen ? (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
          <form
            onSubmit={(e) => void createBot(e)}
            className="w-full max-w-md space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-2xl"
          >
            <div>
              <h2 className="text-sm font-bold text-[var(--text-primary)]">Novo bot</h2>
              <p className="mt-1 text-xs text-[var(--text-muted)]">
                Começa com notas, arquivos e exportação habilitados. Depois de criar, no editor você
                envia arquivos de contexto (PDF, planilha, texto) e liga skills prontas do Plutão.
              </p>
            </div>
            <label className="block space-y-1">
              <span className="text-[11px] font-mono uppercase tracking-wider text-[var(--text-muted)]">Nome</span>
              <input
                type="text"
                value={createName}
                onChange={(e) => setCreateName(e.target.value)}
                maxLength={60}
                required
                autoFocus
                placeholder="Ex.: Revisor de contratos"
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--selo)] focus:outline-none"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] font-mono uppercase tracking-wider text-[var(--text-muted)]">
                Descrição
              </span>
              <textarea
                value={createDescription}
                onChange={(e) => setCreateDescription(e.target.value)}
                maxLength={280}
                rows={2}
                placeholder="O que este bot faz e para quem?"
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--selo)] focus:outline-none"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] font-mono uppercase tracking-wider text-[var(--text-muted)]">
                Avatar (emoji ou iniciais)
              </span>
              <input
                type="text"
                value={createAvatar}
                onChange={(e) => setCreateAvatar(e.target.value)}
                maxLength={8}
                placeholder="🧭"
                className="w-24 rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--selo)] focus:outline-none"
              />
            </label>
            <div className="flex justify-end gap-2 text-xs font-mono">
              <button
                type="button"
                onClick={() => setIsCreateOpen(false)}
                className="rounded-xl border border-[var(--border)] px-3 py-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={creating || !createName.trim()}
                className="rounded-xl bg-[var(--selo)] px-4 py-1.5 font-semibold text-[var(--base)] disabled:opacity-40 cursor-pointer"
              >
                {creating ? "Criando…" : "Criar bot"}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      <div className="pointer-events-none fixed bottom-4 right-4 z-[110] space-y-2">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            role="status"
            className={`pointer-events-auto rounded-xl border px-3 py-2 text-xs shadow-lg ${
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
    </div>
  );
}

export default function BotsPage() {
  return (
    <Suspense fallback={<div className="min-h-dvh bg-[var(--base)]" />}>
      <BotsPageInner />
    </Suspense>
  );
}
