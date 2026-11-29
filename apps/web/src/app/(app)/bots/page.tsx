"use client";

/**
 * Hub de bots personalizados (/bots).
 *
 * Bots são assistentes independentes do agente principal Nix: cada um tem
 * instruções, ferramentas permitidas, conhecimento, modelo, memória e abertura
 * próprios. Aqui ficam busca, favoritos, ativos e arquivados.
 */
import { FormEvent, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Archive,
  ArrowRight,
  Bot,
  Copy,
  MessageSquare,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Star,
  Wrench,
  X,
} from "lucide-react";
import { Header } from "@/components/Header";
import { BotAvatar } from "@/components/bots/BotAvatar";
import { Badge, Button, Card, EmptyState, PageHeader, StatCard } from "@/components/ui";
import { BOT_TOOL_CATALOG, botToolLabel } from "@/lib/bots/constants";
import { fetchJson, modelLabel, statusLabel, type BotListItem } from "@/lib/bots/client";
import { cn } from "@/lib/ui/cn";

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
      const data = await fetchJson<{ bots: BotListItem[] }>("/api/bots");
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
        const haystack = `${bot.name} ${bot.description ?? ""} ${bot.tools.map(botToolLabel).join(" ")}`.toLowerCase();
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
    <div className="min-h-dvh pb-24 text-[var(--text-primary)] sm:pb-8">
      <Header />
      <main className="mx-auto w-full max-w-6xl space-y-7 px-4 py-7 sm:px-6 lg:px-8">
        <PageHeader
          eyebrow="Agentes personalizados"
          icon={<Bot size={13} />}
          title="Seus bots"
          description="Assistentes independentes do Nix. Cada um tem instruções, ferramentas, conhecimento, modelo e histórico próprios — com escopo isolado."
          actions={
            <Button variant="primary" icon={<Plus size={15} />} onClick={() => setIsCreateOpen(true)}>
              Criar bot
            </Button>
          }
        />

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard label="Bots ativos" value={activeCount} icon={<Bot size={15} />} tone="accent" />
          <StatCard label="Favoritos" value={favoriteCount} icon={<Star size={15} />} />
          <StatCard label="Arquivados" value={archivedCount} icon={<Archive size={15} />} />
          <StatCard
            label="Ferramentas"
            value={BOT_TOOL_CATALOG.length}
            hint="allowlist por bot"
            icon={<Wrench size={15} />}
          />
        </div>

        <section className="space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative w-full sm:max-w-sm">
              <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--v2-text-3)]" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar por nome, descrição ou ferramenta…"
                aria-label="Buscar bots"
                className="field field-icon"
              />
            </div>
            <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Filtrar bots">
              {(Object.keys(TAB_LABELS) as Tab[]).map((key) => {
                const count = key === "active" ? activeCount : key === "favorites" ? favoriteCount : archivedCount;
                return (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={tab === key}
                    data-active={tab === key}
                    onClick={() => setTab(key)}
                    className="chip cursor-pointer px-3 py-1.5 text-[11.5px]"
                  >
                    {TAB_LABELS[key]}
                    <span className="font-mono text-[9.5px] opacity-70">{count}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {error ? (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/[0.06] p-4 text-[12px] text-rose-300">
              {error}
            </div>
          ) : null}

          {loading ? (
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {[0, 1, 2].map((index) => (
                <div key={index} className="panel space-y-3 p-5">
                  <div className="skeleton h-11 w-11 rounded-xl" />
                  <div className="skeleton h-3.5 w-2/3" />
                  <div className="skeleton h-3 w-full" />
                  <div className="skeleton h-3 w-4/5" />
                  <div className="skeleton h-8 w-full rounded-lg" />
                </div>
              ))}
            </div>
          ) : visible.length === 0 ? (
            <EmptyState
              icon={<Bot size={22} />}
              title={bots.length === 0 ? "Nenhum bot ainda" : "Nenhum bot neste filtro"}
              description={
                bots.length === 0
                  ? "Crie o primeiro bot: dê um nome, um propósito e escolha as ferramentas que ele pode usar."
                  : "Ajuste a busca ou troque de aba para ver outros bots."
              }
              action={
                bots.length === 0 ? (
                  <Button variant="primary" icon={<Plus size={15} />} onClick={() => setIsCreateOpen(true)}>
                    Criar meu primeiro bot
                  </Button>
                ) : null
              }
            />
          ) : (
            <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {visible.map((bot) => {
                const busy = busyId === bot.id;
                return (
                  <li key={bot.id}>
                    <Card
                      interactive
                      className={cn(
                        "group relative flex h-full flex-col overflow-hidden p-5",
                        busy && "opacity-60"
                      )}
                    >
                      <div className="pointer-events-none absolute -right-10 -top-12 h-32 w-32 rounded-full bg-[var(--selo)]/[0.07] blur-2xl transition-opacity group-hover:opacity-100" />

                      <div className="flex items-start gap-3">
                        <BotAvatar name={bot.name} avatar={bot.avatar} size={46} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-start justify-between gap-2">
                            <h2 className="truncate text-[14.5px] font-semibold text-[var(--v2-text)]">
                              {bot.name}
                            </h2>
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
                              className={cn(
                                "icon-btn h-7 w-7 shrink-0",
                                bot.isFavorite ? "text-amber-300" : "text-[var(--v2-text-3)]"
                              )}
                            >
                              <Star size={14} fill={bot.isFavorite ? "currentColor" : "none"} />
                            </button>
                          </div>
                          <div className="mt-1 flex items-center gap-2">
                            <Badge tone={bot.isArchived ? "warning" : "success"} dot>
                              {statusLabel(bot)}
                            </Badge>
                            <span className="font-mono text-[9.5px] text-[var(--v2-text-3)]">
                              {modelLabel(bot.model)}
                            </span>
                          </div>
                        </div>
                      </div>

                      <p className="mt-3 line-clamp-2 min-h-[34px] text-[12px] leading-relaxed text-[var(--v2-text-2)]">
                        {bot.description || "Sem descrição. Abra o editor para definir o propósito deste bot."}
                      </p>

                      <div className="mt-3 flex flex-wrap gap-1">
                        {bot.tools.length === 0 ? (
                          <span className="rounded-md border border-[var(--v2-line)] px-1.5 py-0.5 text-[10px] text-[var(--v2-text-3)]">
                            Somente conversa
                          </span>
                        ) : (
                          bot.tools.slice(0, 3).map((toolId) => (
                            <span
                              key={toolId}
                              className="rounded-md border border-[var(--selo)]/15 bg-[var(--selo)]/[0.07] px-1.5 py-0.5 text-[10px] text-[#9dfbc6]"
                            >
                              {botToolLabel(toolId)}
                            </span>
                          ))
                        )}
                        {bot.tools.length > 3 ? (
                          <span className="px-1 py-0.5 text-[10px] text-[var(--v2-text-3)]">
                            +{bot.tools.length - 3}
                          </span>
                        ) : null}
                        <span className="rounded-md border border-[var(--v2-line)] px-1.5 py-0.5 text-[10px] text-[var(--v2-text-3)]">
                          {bot.memoryEnabled ? "Memória on" : "Memória off"}
                        </span>
                      </div>

                      <div className="mt-auto flex items-center gap-1.5 border-t border-[var(--v2-line)] pt-3">
                        {bot.isArchived ? (
                          <Button
                            size="sm"
                            variant="primary"
                            icon={<RotateCcw size={13} />}
                            disabled={busy}
                            onClick={() => void patchBot(bot.id, { isArchived: false }, "Bot restaurado")}
                          >
                            Restaurar
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="primary"
                            icon={<MessageSquare size={13} />}
                            onClick={() => router.push(`/chat?bot=${encodeURIComponent(bot.id)}`)}
                          >
                            Abrir no Chat
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={<Pencil size={13} />}
                          onClick={() => router.push(`/bots/${bot.id}`)}
                        >
                          Editar
                        </Button>
                        <div className="ml-auto flex items-center gap-1">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void duplicateBot(bot.id)}
                            className="icon-btn h-8 w-8"
                            aria-label="Duplicar bot"
                            title="Duplicar"
                          >
                            <Copy size={14} />
                          </button>
                          {!bot.isArchived ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void patchBot(bot.id, { isArchived: true }, "Bot arquivado")}
                              className="icon-btn h-8 w-8 hover:text-rose-300"
                              aria-label="Arquivar bot"
                              title="Arquivar"
                            >
                              <Archive size={14} />
                            </button>
                          ) : null}
                        </div>
                      </div>
                    </Card>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <Card className="flex flex-col gap-3 p-5 sm:flex-row sm:items-start">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--selo)]/20 bg-[var(--selo)]/[0.08] text-[var(--selo)]">
            <ShieldCheck size={17} />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-[13px] font-semibold text-[var(--v2-text)]">Ferramentas com escopo explícito</h2>
            <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--v2-text-3)]">
              Só as ferramentas marcadas no editor são executadas. As demais ficam desligadas — o bot explica a
              limitação em vez de simular a ação. Escritas em conectores continuam passando pelo Write Gate.
            </p>
            <div className="mt-2.5 flex flex-wrap gap-1">
              {BOT_TOOL_CATALOG.map((tool) => (
                <span
                  key={tool.id}
                  title={tool.description}
                  className="rounded-md border border-[var(--v2-line)] px-1.5 py-0.5 text-[10px] text-[var(--v2-text-2)]"
                >
                  {tool.label}
                  {tool.risk === "high" ? " · risco alto" : ""}
                </span>
              ))}
            </div>
          </div>
          <a href="/ajuda" className="btn btn-ghost btn-sm shrink-0">
            Como funcionam
            <ArrowRight size={13} />
          </a>
        </Card>
      </main>

      {isCreateOpen ? (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <form
            onSubmit={(e) => void createBot(e)}
            className="w-full max-w-md overflow-hidden rounded-2xl border border-[var(--v2-line-strong)] bg-[var(--v2-panel)] shadow-[var(--shadow-2)]"
          >
            <div className="flex items-start justify-between border-b border-[var(--v2-line)] p-5">
              <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--selo)]/20 bg-[var(--selo)]/[0.08] text-[var(--selo)]">
                  <Sparkles size={18} />
                </span>
                <div>
                  <h2 className="text-[15px] font-semibold text-[var(--v2-text)]">Novo bot</h2>
                  <p className="mt-0.5 text-[11px] text-[var(--v2-text-3)]">
                    Começa com notas, arquivos e exportação habilitados.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsCreateOpen(false)}
                className="icon-btn h-8 w-8"
                aria-label="Fechar"
              >
                <X size={16} />
              </button>
            </div>

            <div className="space-y-4 p-5">
              <div className="space-y-1.5">
                <label htmlFor="bot-name" className="eyebrow">
                  Nome
                </label>
                <input
                  id="bot-name"
                  type="text"
                  value={createName}
                  onChange={(e) => setCreateName(e.target.value)}
                  maxLength={60}
                  required
                  autoFocus
                  placeholder="Ex.: Revisor de contratos"
                  className="field"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="bot-description" className="eyebrow">
                  Descrição
                </label>
                <textarea
                  id="bot-description"
                  value={createDescription}
                  onChange={(e) => setCreateDescription(e.target.value)}
                  maxLength={280}
                  rows={3}
                  placeholder="O que este bot faz e para quem?"
                  className="field resize-none"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="bot-avatar" className="eyebrow">
                  Avatar
                </label>
                <div className="flex items-center gap-3">
                  <BotAvatar name={createName || "Bot"} avatar={createAvatar} size={44} />
                  <input
                    id="bot-avatar"
                    type="text"
                    value={createAvatar}
                    onChange={(e) => setCreateAvatar(e.target.value)}
                    maxLength={8}
                    placeholder="🧭 ou iniciais"
                    className="field max-w-[180px]"
                  />
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-[var(--v2-line)] p-4">
              <Button variant="ghost" onClick={() => setIsCreateOpen(false)}>
                Cancelar
              </Button>
              <Button
                type="submit"
                variant="primary"
                loading={creating}
                disabled={creating || !createName.trim()}
                icon={<Plus size={14} />}
              >
                Criar bot
              </Button>
            </div>
          </form>
        </div>
      ) : null}

      <div className="pointer-events-none fixed bottom-24 right-4 z-[110] space-y-2 sm:bottom-4">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            role="status"
            className={cn(
              "pointer-events-auto rounded-xl border px-3 py-2 text-xs shadow-lg backdrop-blur-md",
              toast.type === "error"
                ? "border-rose-500/30 bg-rose-950/90 text-rose-200"
                : toast.type === "success"
                  ? "border-emerald-500/30 bg-emerald-950/90 text-emerald-200"
                  : "border-[var(--v2-line)] bg-[var(--v2-panel)] text-[var(--v2-text)]"
            )}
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
