"use client";

import Link from "next/link";
import { useEffect, useState, useRef } from "react";
import { BrandMark } from "@/components/BrandMark";
import { filterHistory } from "@/lib/chat/historySearch";
import { ConfirmDialog, EmptyState } from "@/components/ui/foundation";
import { UserAvatar } from "@/components/UserAvatar";
import { userDisplayName } from "@/lib/auth/identity";
import { MODE_CONTROL_EVENT } from "@/components/ModeControlModal";

export type ChatHistoryItem = {
  id: string;
  title: string;
  subtitle?: string;
  at?: string;
  isPinned?: boolean;
  projectId?: string | null;
  projectName?: string | null;
  shareToken?: string | null;
  /** Bot que conduz a conversa (null = agente principal Nix). */
  botId?: string | null;
  botName?: string | null;
  waitingLogin?: boolean;
};

/** Filtro do histórico por bot: "all" | "primary" (Nix) | id de bot. */
export type HistoryBotFilter = { id: string; name: string; avatar?: string | null };

export type ProjectItem = {
  id: string;
  name: string;
};

type Props = {
  open: boolean;
  onClose: () => void;
  userEmail?: string;
  userName?: string | null;
  avatarUrl?: string | null;
  history: ChatHistoryItem[];
  onNewChat: () => void;
  onSelectHistory?: (id: string) => void;
  onRename?: (id: string, newTitle: string) => Promise<void>;
  onPin?: (id: string, isPinned: boolean) => Promise<void>;
  onMoveProject?: (id: string, projectId: string | null) => Promise<void>;
  onShare?: (id: string, enable: boolean) => Promise<string | null>;
  onDelete?: (id: string) => Promise<void>;
  projectsList?: ProjectItem[];
  /** Bots do usuário para o filtro do histórico (sem bots = só Nix). */
  bots?: HistoryBotFilter[];
  onNotify?: (msg: string, type?: "info" | "success" | "error" | "warning") => void;
};

export function ChatHistoryDrawer({
  open,
  onClose,
  userEmail,
  userName,
  avatarUrl,
  history,
  onNewChat,
  onSelectHistory,
  onRename,
  onPin,
  onMoveProject,
  onShare,
  onDelete,
  projectsList = [],
  bots = [],
  onNotify,
}: Props) {
  const [activeMenuId, setActiveMenuId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [botFilter, setBotFilter] = useState<string>("all");

  // Pesquisa: a caixa é limpa quando o drawer é fechado.
  useEffect(() => {
    if (!open) {
      setQuery("");
      setBotFilter("all");
    }
  }, [open]);

  // Modal states
  const [renameTarget, setRenameTarget] = useState<ChatHistoryItem | null>(null);
  const [renameTitle, setRenameTitle] = useState("");

  const [projectTarget, setProjectTarget] = useState<ChatHistoryItem | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);

  const [shareTarget, setShareTarget] = useState<ChatHistoryItem | null>(null);
  const [shareLink, setShareLink] = useState<string | null>(null);
  const [sharingBusy, setSharingBusy] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<ChatHistoryItem | null>(null);

  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setActiveMenuId(null);
        onClose();
      }
    };
    const onClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setActiveMenuId(null);
      }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClickOutside);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClickOutside);
      document.body.style.overflow = "";
    };
  }, [open, onClose]);

  const botFiltered =
    botFilter === "all"
      ? history
      : botFilter === "primary"
        ? history.filter((h) => !h.botId)
        : history.filter((h) => h.botId === botFilter);
  const filtered = filterHistory(botFiltered, query);
  const pinnedItems = filtered.filter((h) => h.isPinned);
  const unpinnedItems = filtered.filter((h) => !h.isPinned);

  const handleOpenRename = (h: ChatHistoryItem) => {
    setActiveMenuId(null);
    setRenameTarget(h);
    setRenameTitle(h.title);
  };

  const handleSaveRename = async () => {
    if (!renameTarget || !renameTitle.trim()) return;
    try {
      await onRename?.(renameTarget.id, renameTitle.trim());
      onNotify?.("Conversa renomeada com sucesso", "success");
    } catch {
      onNotify?.("Erro ao renomear conversa", "error");
    } finally {
      setRenameTarget(null);
    }
  };

  const handleTogglePin = async (h: ChatHistoryItem) => {
    setActiveMenuId(null);
    try {
      await onPin?.(h.id, !h.isPinned);
      onNotify?.(
        !h.isPinned ? "Conversa fixada no topo" : "Conversa desafixada",
        "info"
      );
    } catch {
      onNotify?.("Erro ao alterar fixação da conversa", "error");
    }
  };

  const handleOpenMoveProject = (h: ChatHistoryItem) => {
    setActiveMenuId(null);
    setProjectTarget(h);
    setSelectedProjectId(h.projectId ?? null);
  };

  const handleSaveMoveProject = async () => {
    if (!projectTarget) return;
    try {
      await onMoveProject?.(projectTarget.id, selectedProjectId);
      onNotify?.("Projeto atualizado", "success");
    } catch {
      onNotify?.("Erro ao mover para projeto", "error");
    } finally {
      setProjectTarget(null);
    }
  };

  const handleOpenShare = async (h: ChatHistoryItem) => {
    setActiveMenuId(null);
    setShareTarget(h);
    setSharingBusy(true);

    try {
      if (h.shareToken) {
        const origin = typeof window !== "undefined" ? window.location.origin : "";
        setShareLink(`${origin}/share/${h.shareToken}`);
      } else {
        const token = await onShare?.(h.id, true);
        if (token) {
          const origin = typeof window !== "undefined" ? window.location.origin : "";
          setShareLink(`${origin}/share/${token}`);
        } else {
          setShareLink(null);
        }
      }
    } catch {
      onNotify?.("Erro ao gerar link de compartilhamento", "error");
    } finally {
      setSharingBusy(false);
    }
  };

  const handleToggleShare = async (enable: boolean) => {
    if (!shareTarget) return;
    setSharingBusy(true);
    try {
      const token = await onShare?.(shareTarget.id, enable);
      if (enable && token) {
        const origin = typeof window !== "undefined" ? window.location.origin : "";
        setShareLink(`${origin}/share/${token}`);
        onNotify?.("Link de compartilhamento ativado", "success");
      } else {
        setShareLink(null);
        onNotify?.("Compartilhamento desativado", "info");
      }
    } catch {
      onNotify?.("Erro ao atualizar compartilhamento", "error");
    } finally {
      setSharingBusy(false);
    }
  };

  const handleCopyShareLink = () => {
    if (!shareLink) return;
    navigator.clipboard.writeText(shareLink);
    onNotify?.("Link público copiado para a área de transferência!", "success");
  };

  const handleOpenDelete = (h: ChatHistoryItem) => {
    setActiveMenuId(null);
    setDeleteTarget(h);
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      await onDelete?.(deleteTarget.id);
      onNotify?.("Conversa excluída.", "success");
      onNotify?.("Conversa excluída", "info");
    } catch {
      onNotify?.("Erro ao excluir conversa", "error");
    } finally {
      setDeleteTarget(null);
    }
  };

  const renderHistoryList = (items: ChatHistoryItem[]) => {
    return items.map((h) => (
      <div
        key={h.id}
        className="group relative flex items-center justify-between rounded-xl hover:bg-[var(--base)]/80 transition-colors pr-1"
      >
        <button
          type="button"
          onClick={() => {
            onSelectHistory?.(h.id);
            onClose();
          }}
          className="flex-1 min-w-0 text-left px-3 py-2.5"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            {h.isPinned && (
              <span className="text-[11px] shrink-0" title="Conversa fixada">
                📌
              </span>
            )}
            <span className="block text-sm text-[var(--text-primary)] truncate font-medium">
              {h.title}
            </span>
          </div>
          {(h.subtitle || h.projectName || h.at || h.botName || h.waitingLogin) && (
            <span className="block text-[11px] text-[var(--text-muted)] truncate mt-0.5">
              {[
                h.waitingLogin ? "🔐 esperando login" : null,
                h.botName ? `🤖 ${h.botName}` : null,
                h.projectName ? `📂 ${h.projectName}` : null,
                h.subtitle,
                h.at,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          )}
        </button>

        <div className="relative shrink-0">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setActiveMenuId(activeMenuId === h.id ? null : h.id);
            }}
            className="h-11 w-11 rounded-lg flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface)] opacity-80 hover:opacity-100 focus:opacity-100 transition-opacity cursor-pointer"
            aria-label={`Opções da conversa ${h.title}`}
            aria-haspopup="menu"
            aria-expanded={activeMenuId === h.id}
          >
            •••
          </button>

          {activeMenuId === h.id && (
            <div
              ref={menuRef}
              className="absolute right-0 top-11 z-[80] w-52 max-w-[calc(100vw-2rem)] rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] p-1 shadow-2xl space-y-0.5 text-xs text-[var(--text-primary)]"
            >
              <button
                type="button"
                onClick={() => handleOpenRename(h)}
                className="flex min-h-11 w-full items-center gap-2 px-3 rounded-lg hover:bg-[var(--base)] text-left cursor-pointer"
              >
                ✏️ Renomear
              </button>
              <button
                type="button"
                onClick={() => void handleTogglePin(h)}
                className="flex min-h-11 w-full items-center gap-2 px-3 rounded-lg hover:bg-[var(--base)] text-left cursor-pointer"
              >
                📌 {h.isPinned ? "Desafixar" : "Fixar no topo"}
              </button>
              <button
                type="button"
                onClick={() => handleOpenMoveProject(h)}
                className="flex min-h-11 w-full items-center gap-2 px-3 rounded-lg hover:bg-[var(--base)] text-left cursor-pointer"
              >
                📂 Mover para projeto
              </button>
              <button
                type="button"
                onClick={() => void handleOpenShare(h)}
                className="flex min-h-11 w-full items-center gap-2 px-3 rounded-lg hover:bg-[var(--base)] text-left cursor-pointer"
              >
                🔗 Compartilhar
              </button>
              <div className="border-t border-[var(--border)]/60 my-0.5" />
              <button
                type="button"
                onClick={() => handleOpenDelete(h)}
                className="flex min-h-11 w-full items-center gap-2 px-3 rounded-lg hover:bg-[var(--danger)]/10 text-[var(--danger)] text-left cursor-pointer"
              >
                🗑 Excluir
              </button>
            </div>
          )}
        </div>
      </div>
    ));
  };

  return (
    <>
      <div
        className={`fixed inset-0 z-[60] bg-black/50 backdrop-blur-[2px] transition-opacity duration-300 ${
          open ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none"
        }`}
        onClick={onClose}
        aria-hidden={!open}
      />

      <aside
        className={`fixed top-0 left-0 z-[70] h-dvh max-h-dvh overflow-hidden w-[min(20rem,88vw)] flex flex-col pt-[env(safe-area-inset-top)]
          bg-[var(--surface)] border-r border-[var(--border)] shadow-2xl
          transition-transform duration-300 ease-out
          ${open ? "translate-x-0" : "-translate-x-full"}`}
        role="dialog"
        aria-modal="true"
        aria-label="Menu do chat"
      >
        <div className="flex shrink-0 items-center justify-between gap-2 px-4 h-14 border-b border-[var(--border)]">
          <div className="flex items-center gap-2 min-w-0">
            <BrandMark size={22} />
            <span className="text-sm font-semibold tracking-tight truncate">
              Plut<span className="text-[var(--selo)]">ão</span>
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-11 w-11 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--base)] hover:text-[var(--text-primary)] transition-colors"
            aria-label="Fechar menu"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M18 6L6 18M6 6l12 12" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain pb-[env(safe-area-inset-bottom)]">
        <div className="p-3">
          <button
            type="button"
            onClick={() => {
              onNewChat();
              onClose();
            }}
            className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--base)]/60 px-3 text-sm font-medium text-[var(--text-primary)] hover:border-[var(--selo)]/50 hover:bg-[var(--base)] transition-colors cursor-pointer"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <path d="M12 5v14M5 12h14" strokeLinecap="round" />
            </svg>
            Nova conversa
          </button>
        </div>

        <div className="px-3 pb-2">
          <div className="relative">
            <svg
              width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden
              className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] pointer-events-none"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="M21 21l-4.35-4.35" strokeLinecap="round" />
            </svg>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && query) {
                  e.stopPropagation();
                  setQuery("");
                }
              }}
              placeholder="Pesquisar conversas…"
              aria-label="Pesquisar conversas"
              className="min-h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--base)]/60 pl-8 pr-11 text-base sm:text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--selo)]/60 transition-colors"
            />
            {query ? (
              <button
                type="button"
                onClick={() => setQuery("")}
                className="absolute right-0 top-1/2 -translate-y-1/2 h-11 w-11 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                aria-label="Limpar pesquisa"
              >
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden>
                  <path d="M18 6L6 18M6 6l12 12" strokeLinecap="round" />
                </svg>
              </button>
            ) : null}
          </div>
        </div>

        {bots.length > 0 && (
          <div className="px-3 pb-2">
            <p className="mb-1 text-[10px] font-mono uppercase tracking-wider text-[var(--text-muted)]">
              Filtrar por bot
            </p>
            <div className="flex flex-wrap gap-1" role="group" aria-label="Filtrar conversas por bot">
              {[
                { id: "all", label: "Todos" },
                { id: "primary", label: "Nix" },
                ...bots.map((b) => ({ id: b.id, label: b.name })),
              ].map((option) => (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => setBotFilter(option.id)}
                  aria-pressed={botFilter === option.id}
                  className={`min-h-9 rounded-full border px-3 text-xs transition-colors cursor-pointer ${
                    botFilter === option.id
                      ? "border-[var(--selo)]/60 bg-[var(--selo)]/15 text-[var(--selo)]"
                      : "border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        )}
        {/* Seções rápidas no padrão Kimi: ferramentas, tarefas, espaços. */}
        <nav className="px-2 space-y-3" aria-label="Atalhos do Plutão">
          {[
            {
              title: "Ferramentas",
              items: [
                { href: "/conectores", label: "Conectores", hint: "Plugins e integrações oficiais" },
              ],
            },
            {
              title: "Central de tarefas",
              items: [
                { href: "/cockpit", label: "Missões", hint: "Planos, execução e evidência" },
              ],
            },
            {
              title: "Projetos e espaços",
              items: [
                { href: "/bots", label: "Bots", hint: "Espaço de cada assistente" },
              ],
            },
            {
              title: "Mais",
              items: [
                { href: "/planos", label: "Planos", hint: "Órbita e cota de uso" },
                { href: "/ajuda", label: "Ajuda", hint: "Central Plutão" },
              ],
            },
          ].map((section) => (
            <div key={section.title}>
              <p className="text-[10px] font-mono uppercase tracking-wider text-[var(--text-muted)] px-3 mb-1">
                {section.title}
              </p>
              <div className="space-y-0.5">
                {section.items.map((item) => (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={onClose}
                    className="flex min-h-11 flex-col justify-center px-3 py-2 rounded-xl text-left hover:bg-[var(--base)]/80 transition-colors motion-reduce:transition-none"
                  >
                    <span className="text-sm font-medium text-[var(--text-primary)]">{item.label}</span>
                    <span className="text-[11px] text-[var(--text-muted)]">{item.hint}</span>
                  </Link>
                ))}
              </div>
            </div>
          ))}
        </nav>

        <div className="px-2 pb-4 space-y-3 mt-2">
          {filtered.length === 0 ? (
            history.length === 0 ? (
              <EmptyState
                title="Nenhuma conversa ainda"
                description="Suas conversas com a Nix ficam salvas nesta conta e aparecem aqui. Comece uma nova para ver o histórico nascer."
                action={
                  <button type="button" onClick={() => { onNewChat(); onClose(); }} className="min-h-11 rounded-xl bg-[var(--selo)] px-4 text-xs font-semibold text-[var(--base)] cursor-pointer">
                    Nova conversa
                  </button>
                }
              />
            ) : (
              <EmptyState
                title="Nada encontrado"
                description={`Nenhuma conversa bate com “${query}”. Tente outra palavra do título ou limpe a pesquisa.`}
                action={
                  <button type="button" onClick={() => setQuery("")} className="min-h-11 rounded-xl border border-[var(--border)] px-4 text-xs font-semibold text-[var(--text-primary)] cursor-pointer">
                    Limpar pesquisa
                  </button>
                }
              />
            )
          ) : (
            <>
              {pinnedItems.length > 0 && (
                <div>
                  <p className="text-[10px] font-mono uppercase tracking-wider text-[var(--selo)] px-3 mb-1 font-semibold">
                    Fixadas ({pinnedItems.length})
                  </p>
                  <div className="space-y-0.5">{renderHistoryList(pinnedItems)}</div>
                </div>
              )}

              {unpinnedItems.length > 0 && (
                <div>
                  <p className="text-[10px] font-mono uppercase tracking-wider text-[var(--text-muted)] px-3 mb-1">
                    {pinnedItems.length > 0 ? "Outras conversas" : "Conversas"}
                  </p>
                  <div className="space-y-0.5">{renderHistoryList(unpinnedItems)}</div>
                </div>
              )}
            </>
          )}
        </div>

        </div>

        <div className="shrink-0 border-t border-[var(--border)] p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
          <div className="flex items-center gap-2">
          <UserAvatar identity={{ name: userName, email: userEmail, avatarUrl }} size={36} />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium text-[var(--text-primary)] truncate">
              {userDisplayName({ name: userName, email: userEmail })}
            </p>
            <p className="text-[10px] text-[var(--text-muted)] truncate">
              {userEmail && userEmail !== userDisplayName({ name: userName, email: userEmail })
                ? userEmail
                : "Operador"}
            </p>
          </div>
          <Link
            href="/configuracoes"
            onClick={onClose}
            className="w-9 h-9 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--base)] hover:text-[var(--text-primary)] transition-colors shrink-0"
            aria-label="Configurações"
            title="Configurações"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden>
              <circle cx="12" cy="12" r="3" />
              <path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42" strokeLinecap="round" />
            </svg>
          </Link>
          </div>
          {/* Migrado do topo do chat (menu "J" + pílula AUTO removidos
              em 2026-12-16): nada essencial se perdeu. */}
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={() => {
                onClose();
                window.dispatchEvent(new Event(MODE_CONTROL_EVENT));
              }}
              className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl border border-[var(--border)] text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--selo)]/40 hover:text-[var(--text-primary)]"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M13 2 4.5 13.5H11L9.5 22 19 10h-6.5L13 2z" />
              </svg>
              Modo de IA
            </button>
            <button
              type="button"
              onClick={() => {
                void fetch("/api/auth/logout", { method: "POST" }).finally(() => {
                  window.location.replace("/login");
                });
              }}
              className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl border border-[var(--border)] text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-red-400/40 hover:text-red-400"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                <path d="m16 17 5-5-5-5M21 12H9" />
              </svg>
              Sair da conta
            </button>
          </div>
        </div>
      </aside>

      {/* Rename Modal */}
      {renameTarget && (
        <div className="fixed inset-0 z-[100] bg-black/60 backdrop-blur-xs flex items-end justify-center p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:items-center">
          <div className="plutao-sheet-up max-h-[calc(100dvh-2rem)] w-full max-w-sm overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] p-5 space-y-4 shadow-2xl">
            <h3 className="text-sm font-bold text-[var(--text-primary)]">Renomear conversa</h3>
            <input
              type="text"
              value={renameTitle}
              onChange={(e) => setRenameTitle(e.target.value)}
              className="min-h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 text-base sm:text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--selo)]"
              placeholder="Nome da conversa"
              autoFocus
            />
            <div className="flex justify-end gap-2 text-xs font-mono">
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="min-h-11 px-4 rounded-xl border border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void handleSaveRename()}
                disabled={!renameTitle.trim()}
                className="min-h-11 px-4 rounded-xl bg-[var(--selo)] text-[var(--base)] font-semibold disabled:opacity-40 cursor-pointer"
              >
                Salvar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Move Project Modal */}
      {projectTarget && (
        <div className="fixed inset-0 z-[100] bg-black/60 backdrop-blur-xs flex items-end justify-center p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:items-center">
          <div className="plutao-sheet-up max-h-[calc(100dvh-2rem)] w-full max-w-sm overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] p-5 space-y-4 shadow-2xl">
            <h3 className="text-sm font-bold text-[var(--text-primary)]">Mover para projeto</h3>
            <div className="space-y-1.5 max-h-60 overflow-y-auto">
              <button
                type="button"
                onClick={() => setSelectedProjectId(null)}
                className={`w-full text-left px-3 py-2 rounded-xl border text-xs flex items-center justify-between cursor-pointer ${
                  selectedProjectId === null
                    ? "border-[var(--selo)] bg-[var(--selo)]/10 text-[var(--selo)] font-semibold"
                    : "border-[var(--border)] bg-[var(--base)]/50 text-[var(--text-secondary)]"
                }`}
              >
                <span>Sem projeto (Geral)</span>
                {selectedProjectId === null && <span>✓</span>}
              </button>
              {projectsList.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setSelectedProjectId(p.id)}
                  className={`w-full text-left px-3 py-2 rounded-xl border text-xs flex items-center justify-between cursor-pointer ${
                    selectedProjectId === p.id
                      ? "border-[var(--selo)] bg-[var(--selo)]/10 text-[var(--selo)] font-semibold"
                      : "border-[var(--border)] bg-[var(--base)]/50 text-[var(--text-secondary)]"
                  }`}
                >
                  <span className="truncate">📂 {p.name}</span>
                  {selectedProjectId === p.id && <span>✓</span>}
                </button>
              ))}
            </div>
            <div className="flex justify-end gap-2 text-xs font-mono">
              <button
                type="button"
                onClick={() => setProjectTarget(null)}
                className="min-h-11 px-4 rounded-xl border border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void handleSaveMoveProject()}
                className="min-h-11 px-4 rounded-xl bg-[var(--selo)] text-[var(--base)] font-semibold cursor-pointer"
              >
                Salvar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Share Modal */}
      {shareTarget && (
        <div className="fixed inset-0 z-[100] bg-black/60 backdrop-blur-xs flex items-end justify-center p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:items-center">
          <div className="plutao-sheet-up max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[var(--text-primary)]">Compartilhar conversa</h3>
              <button
                type="button"
                onClick={() => setShareTarget(null)}
                className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                ✕
              </button>
            </div>
            <p className="text-xs text-[var(--text-secondary)]">
              Qualquer pessoa com o link público poderá visualizar o objetivo e progresso desta conversa em modo apenas-leitura.
            </p>

            {sharingBusy ? (
              <p className="text-xs font-mono text-[var(--text-muted)]">Processando link…</p>
            ) : shareLink ? (
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={shareLink}
                    className="flex-1 rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-xs text-[var(--text-primary)] font-mono"
                  />
                  <button
                    type="button"
                    onClick={handleCopyShareLink}
                    className="px-3 py-2 rounded-xl bg-[var(--selo)] text-[var(--base)] text-xs font-semibold shrink-0 cursor-pointer"
                  >
                    Copiar
                  </button>
                </div>
                <div className="flex items-center justify-between pt-1 text-xs">
                  <span className="text-[var(--text-muted)]">Link público ativo</span>
                  <button
                    type="button"
                    onClick={() => void handleToggleShare(false)}
                    className="min-h-11 text-[var(--danger)] hover:underline font-mono text-xs cursor-pointer"
                  >
                    Desativar link
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-xs text-[var(--text-muted)] italic">Nenhum link ativo para esta conversa.</p>
                <button
                  type="button"
                  onClick={() => void handleToggleShare(true)}
                  className="w-full py-2 rounded-xl bg-[var(--selo)] text-[var(--base)] text-xs font-semibold cursor-pointer"
                >
                  Gerar link público
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Excluir conversa?"
        detail={{
          does: `Apaga a conversa “${deleteTarget?.title ?? ""}” e o histórico dela nesta conta.`,
          doesNot: "Não apaga missões, arquivos nem outras conversas.",
          target: deleteTarget?.title,
          reversible: false,
          requestedBy: "Você, no histórico do chat",
        }}
        confirmLabel="Excluir conversa"
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setDeleteTarget(null)}
      />
    </>
  );
}
