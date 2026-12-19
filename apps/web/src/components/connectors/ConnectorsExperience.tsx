"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { ConnectorManifest } from "@/lib/connectors/manifests/types";
import {
  CONNECTOR_DISPLAY_STATES,
  CONNECTOR_STATUS_LABEL,
  DISPLAY_STATE_LABEL,
  categoryLabel,
  countConnectorEntriesByState,
  filterConnectorEntries,
  groupConnectorEntries,
  listConnectorCategories,
  type CapabilityStatusMap,
  type ConnectorDisplayState,
  type ConnectorListingEntry,
} from "@/lib/connectors/listing";
import { ConfirmDialog, EmptyState, SkeletonList } from "@/components/ui/foundation";
import { resolveIntegrationState } from "@/lib/connectors/integrationState";
import { CustomMcpServers } from "@/components/connectors/CustomMcpServers";

type UserPlan = { id: string; label: string; connectorsMax: number };

type ConnectorsApiResponse = {
  connectors?: ConnectorListingEntry[];
  manifests?: ConnectorManifest[];
  capabilityStatus?: CapabilityStatusMap;
  userPlan?: UserPlan;
  oauth?: {
    providers?: Record<string, boolean>;
    tokenEncryptionReady?: boolean;
  };
  error?: string;
  detail?: string;
};

type Feedback = { message: string; type: "success" | "error" | "info" };

const STATE_STYLE: Record<ConnectorDisplayState, { dot: string; badge: string; label: string }> = {
  connected: {
    dot: "bg-emerald-400",
    badge: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
    label: "Conectado",
  },
  attention: {
    dot: "bg-amber-400",
    badge: "border-amber-500/40 bg-amber-500/10 text-amber-300",
    label: "Atenção",
  },
  expired: {
    dot: "bg-rose-400",
    badge: "border-rose-500/40 bg-rose-500/10 text-rose-300",
    label: "Expirado",
  },
  disconnected: {
    dot: "bg-neutral-500",
    badge: "border-[var(--border)] bg-[var(--base)]/60 text-[var(--text-muted)]",
    label: "Desconectado",
  },
};

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("pt-BR", { day: "2-digit", month: "short", year: "numeric" });
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function tokenExpiryLabel(entry: ConnectorListingEntry): string {
  if (!entry.tokenExpiresAt) return "Não informada pelo provedor";
  const date = new Date(entry.tokenExpiresAt);
  if (Number.isNaN(date.getTime())) return "Não informada pelo provedor";
  const suffix = entry.displayState === "expired" ? " (expirado)" : "";
  return `${formatDateTime(entry.tokenExpiresAt)}${suffix}`;
}

function authModeLabel(mode: ConnectorManifest["authMode"]): string {
  if (mode === "oauth") return "OAuth";
  if (mode === "token") return "Token / API Key";
  return "Interno";
}

/**
 * A única superfície de Conectores (página `/conectores`).
 * Configurações e a folha do chat apenas apontam para cá — ver
 * `lib/connectors/surface.ts`. Não embutir esta lista em outra tela:
 * uma lista, um estado, uma verdade.
 */
export function ConnectorsExperience({
  onNotify,
}: {
  onNotify?: (message: string, type?: "success" | "error" | "info" | "warning") => void;
}) {
  const onNotifyRef = useRef(onNotify);
  useEffect(() => {
    onNotifyRef.current = onNotify;
  });

  const [entries, setEntries] = useState<ConnectorListingEntry[]>([]);
  const [manifests, setManifests] = useState<ConnectorManifest[]>([]);
  const [userPlan, setUserPlan] = useState<UserPlan | null>(null);
  const [oauthProviders, setOauthProviders] = useState<Record<string, boolean>>({});
  const [tokenEncryptionReady, setTokenEncryptionReady] = useState<boolean | null>(null);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [actionError, setActionError] = useState<{ provider: string; message: string } | null>(null);

  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("todas");
  const [stateFilter, setStateFilter] = useState<ConnectorDisplayState | "todos">("todos");

  const [tokenProvider, setTokenProvider] = useState<string | null>(null);
  const [inputToken, setInputToken] = useState("");
  const [inputProjectUrl, setInputProjectUrl] = useState("");
  const [inputServiceRoleKey, setInputServiceRoleKey] = useState("");
  const [inputChatId, setInputChatId] = useState("");

  const [disconnectTarget, setDisconnectTarget] = useState<{ provider: string; displayName: string } | null>(null);
  // Grupos e cards recolhidos por padrão (pedido do Jadiel, estilo cards de
  // paleta); busca/filtro abre os grupos que têm resultado.
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [expandedCards, setExpandedCards] = useState<Set<string>>(new Set());
  const [testResults, setTestResults] = useState<
    Record<string, { ok: boolean; message: string; testedAt: string }>
  >({});

  function toggleIn(setter: typeof setExpandedGroups, key: string) {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function testConnection(entry: ConnectorListingEntry) {
    setBusy(`${entry.provider}-test`);
    setActionError(null);
    try {
      const res = await fetch(`/api/connectors/${entry.provider}/test`, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        accountLogin?: string | null;
        testedAt?: string;
      };
      const testedAt = data.testedAt ?? new Date().toISOString();
      if (!res.ok || data.ok !== true) {
        const message =
          typeof data.error === "string" ? data.error : `Teste do ${entry.displayName} falhou.`;
        setTestResults((prev) => ({ ...prev, [entry.provider]: { ok: false, message, testedAt } }));
        onNotifyRef.current?.(message, "error");
        return;
      }
      const message = `${entry.displayName} respondeu${data.accountLogin ? ` · ${data.accountLogin}` : ""}. Conexão provada.`;
      setTestResults((prev) => ({ ...prev, [entry.provider]: { ok: true, message, testedAt } }));
      onNotifyRef.current?.(message, "success");
    } catch {
      const message = `Erro de rede ao testar ${entry.displayName}.`;
      setTestResults((prev) => ({
        ...prev,
        [entry.provider]: { ok: false, message, testedAt: new Date().toISOString() },
      }));
      onNotifyRef.current?.(message, "error");
    } finally {
      setBusy(null);
    }
  }

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/connectors", { cache: "no-store" });
      const data = (await res.json().catch(() => ({}))) as ConnectorsApiResponse;
      if (!res.ok) {
        if (res.status === 503) {
          setInlineError(
            typeof data.error === "string"
              ? `${data.error}${data.detail ? ` (${data.detail})` : ""}`
              : "Tabela de conectores ainda não aplicada."
          );
          return;
        }
        setInlineError(
          typeof data.error === "string" ? data.error : "Falha ao carregar conectores."
        );
        return;
      }
      setInlineError(null);
      setEntries(Array.isArray(data.connectors) ? data.connectors : []);
      setManifests(Array.isArray(data.manifests) ? data.manifests.filter((m) => !m.runtimeOnly) : []);
      if (data.userPlan) setUserPlan(data.userPlan);
      setOauthProviders(data.oauth?.providers ?? {});
      setTokenEncryptionReady(
        typeof data.oauth?.tokenEncryptionReady === "boolean" ? data.oauth.tokenEncryptionReady : null
      );
    } catch {
      setInlineError("Erro de rede ao carregar conectores. Tente novamente.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Resultado do callback OAuth (?connector_ok / ?connector_error).
  useEffect(() => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    const ok = url.searchParams.get("connector_ok");
    const err = url.searchParams.get("connector_error");
    if (!ok && !err) return;

    url.searchParams.delete("connector_ok");
    url.searchParams.delete("connector_error");
    window.history.replaceState(null, "", url.pathname + (url.search ? url.search : "") + url.hash);

    if (ok) {
      const name = manifests.find((m) => m.provider === ok)?.displayName ?? ok;
      const message = `${name} conectado.`;
      setFeedback({ message, type: "success" });
      onNotifyRef.current?.(message, "success");
      void load();
    } else if (err) {
      const decoded = decodeURIComponent(err);
      const message = decoded.toLowerCase().startsWith("falha")
        ? decoded
        : `Falha ao conectar: ${decoded}`;
      setFeedback({ message, type: "error" });
      onNotifyRef.current?.(message, "error");
      void load();
    }
    // Nome amigável vem dos manifestos; o efeito não reexecuta a cada load.
  }, [load, manifests]);

  async function startOAuth(provider: string) {
    if (busy !== null) return;
    setBusy(provider);
    setActionError(null);
    try {
      const res = await fetch(`/api/connectors/${provider}/authorize`, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { authorizeUrl?: string; error?: string };
      if (!res.ok) {
        const message = typeof data.error === "string" ? data.error : "Falha ao iniciar OAuth.";
        setActionError({ provider, message });
        onNotifyRef.current?.(message, "error");
        return;
      }
      if (typeof data.authorizeUrl === "string") {
        window.location.href = data.authorizeUrl;
        return;
      }
      setActionError({ provider, message: "O provedor não devolveu a URL de autorização." });
    } catch {
      setActionError({ provider, message: "Erro de rede ao iniciar OAuth." });
    } finally {
      setBusy(null);
    }
  }

  function openTokenForm(provider: string) {
    setTokenProvider((prev) => (prev === provider ? null : provider));
    setInputToken("");
    setInputProjectUrl("");
    setInputServiceRoleKey("");
    setInputChatId("");
    setActionError(null);
  }

  async function connectToken(provider: string) {
    const token = inputToken.trim();
    if (token.length < 5) {
      setActionError({ provider, message: "Cole um token válido (mínimo de 5 caracteres)." });
      return;
    }
    setBusy(`${provider}-token`);
    setActionError(null);
    try {
      const body: Record<string, string> = { token };
      if (provider === "supabase") {
        if (inputProjectUrl.trim()) body.projectUrl = inputProjectUrl.trim();
        if (inputServiceRoleKey.trim()) body.serviceRoleKey = inputServiceRoleKey.trim();
      } else if (provider === "telegram") {
        if (inputChatId.trim()) body.chatId = inputChatId.trim();
      }
      const res = await fetch(`/api/connectors/${provider}/connect-token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as { accountLogin?: string; error?: string };
      if (!res.ok) {
        const message = typeof data.error === "string" ? data.error : "Falha ao validar o token.";
        setActionError({ provider, message });
        onNotifyRef.current?.(message, "error");
        return;
      }
      setInputToken("");
      setInputProjectUrl("");
      setInputServiceRoleKey("");
      setInputChatId("");
      setTokenProvider(null);
      const message = `Conector conectado${data.accountLogin ? ` · ${data.accountLogin}` : ""}.`;
      setFeedback({ message, type: "success" });
      onNotifyRef.current?.(message, "success");
      await load();
    } catch {
      setActionError({ provider, message: "Erro de rede ao validar o token." });
    } finally {
      setBusy(null);
    }
  }

  async function disconnect(provider: string) {
    setBusy(`${provider}-disc`);
    setActionError(null);
    try {
      const res = await fetch(`/api/connectors/${provider}/disconnect`, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        const message = typeof data.error === "string" ? data.error : "Falha ao desconectar.";
        setActionError({ provider, message });
        onNotifyRef.current?.(message, "error");
        return;
      }
      setFeedback({ message: "Conector desconectado. As credenciais foram removidas.", type: "success" });
      onNotifyRef.current?.("Conector desconectado.", "success");
      await load();
    } catch {
      setActionError({ provider, message: "Erro de rede ao desconectar." });
    } finally {
      setBusy(null);
    }
  }

  const filtered = useMemo(
    () => filterConnectorEntries(entries, { query, category, state: stateFilter }),
    [entries, query, category, stateFilter]
  );
  const counts = useMemo(() => countConnectorEntriesByState(entries), [entries]);
  const categories = useMemo(() => listConnectorCategories(entries), [entries]);
  const connectedCount = counts.connected;
  const planMax = userPlan?.connectorsMax ?? null;
  const hasFilters = query.trim().length > 0 || category !== "todas" || stateFilter !== "todos";

  const manifestByProvider = useMemo(() => {
    const map = new Map<string, ConnectorManifest>();
    for (const m of manifests) map.set(m.provider, m);
    return map;
  }, [manifests]);

  return (
    <section className="min-w-0 space-y-6">
      <header className="space-y-2">
        <p className="text-[10px] font-mono uppercase tracking-[0.22em] text-[var(--selo)]">
          Catálogo oficial · estado real
        </p>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl font-bold text-[var(--text-primary)]">Conectores</h1>
            <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)] max-w-2xl">
              O Executor só usa o que estiver conectado. Tokens ficam cifrados no servidor e nunca
              aparecem no chat. Ferramentas marcadas como <strong>requer configuração</strong> ainda
              não executam — nada é simulado.
            </p>
          </div>
          <div className="flex min-w-0 flex-col gap-1 text-[11px] font-mono break-words text-[var(--text-muted)] sm:items-end sm:text-right">
            <span>
              {connectedCount}
              {planMax !== null ? ` de ${planMax}` : ""} conectado{connectedCount === 1 ? "" : "s"}
              {userPlan ? ` · plano ${userPlan.label}` : ""}
            </span>
            {tokenEncryptionReady === false ? (
              <span className="text-amber-400">Cifra de tokens sem chave configurada</span>
            ) : null}
          </div>
        </div>
      </header>

      {inlineError ? (
        <div className="rounded-2xl border border-rose-500/40 bg-rose-500/10 p-4 text-xs text-rose-200 space-y-1">
          <p className="font-semibold">Não foi possível carregar o estado dos conectores</p>
          <p className="font-mono leading-relaxed break-words">{inlineError}</p>
          <button
            type="button"
            onClick={() => void load()}
            className="mt-1 min-h-11 rounded-lg border border-rose-400/40 px-3 text-[11px] font-semibold hover:bg-rose-500/10 motion-reduce:transition-none"
          >
            Tentar de novo
          </button>
        </div>
      ) : null}

      {feedback ? (
        <div
          role="status"
          className={`rounded-2xl border p-3 text-xs flex items-start justify-between gap-3 ${
            feedback.type === "success"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
              : feedback.type === "error"
                ? "border-rose-500/40 bg-rose-500/10 text-rose-200"
                : "border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)]"
          }`}
        >
          <span className="leading-relaxed break-words">{feedback.message}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="-my-2 -mr-2 flex min-h-11 min-w-11 shrink-0 items-center justify-center opacity-70 hover:opacity-100 motion-reduce:transition-none"
            aria-label="Fechar mensagem"
          >
            ✕
          </button>
        </div>
      ) : null}

      {!loading && entries.length > 0 && connectedCount === 0 ? (
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-xs text-[var(--text-secondary)]">
          Nenhum conector conectado ainda. Escolha um provedor abaixo, autorize no OAuth do
          fornecedor (ou cole um token, quando suportado) e o estado aparece aqui em tempo real.
        </div>
      ) : null}

      <div className="space-y-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <label className="sr-only" htmlFor="connector-search">
            Buscar conectores
          </label>
          <input
            id="connector-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar por provedor, ferramenta ou escopo…"
            className="min-h-11 w-full min-w-0 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--selo)]"
          />
          <label className="sr-only" htmlFor="connector-category">
            Filtrar por categoria
          </label>
          <select
            id="connector-category"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="min-h-11 w-full min-w-0 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-sm text-[var(--text-primary)] focus:outline-none focus:border-[var(--selo)] sm:w-auto"
          >
            <option value="todas">Todas as categorias</option>
            {categories.map((cat) => (
              <option key={cat} value={cat}>
                {categoryLabel(cat)}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap gap-2" role="group" aria-label="Filtrar por estado">
          <button
            type="button"
            onClick={() => setStateFilter("todos")}
            aria-pressed={stateFilter === "todos"}
            className={`min-h-11 rounded-full border px-3 text-[11px] font-semibold transition-colors motion-reduce:transition-none ${
              stateFilter === "todos"
                ? "border-[var(--selo)] bg-[var(--selo)]/10 text-[var(--selo)]"
                : "border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
            }`}
          >
            Todos · {entries.length}
          </button>
          {CONNECTOR_DISPLAY_STATES.map((state) => (
            <button
              key={state}
              type="button"
              onClick={() => setStateFilter((prev) => (prev === state ? "todos" : state))}
              aria-pressed={stateFilter === state}
              className={`inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-[11px] font-semibold transition-colors motion-reduce:transition-none ${
                stateFilter === state
                  ? STATE_STYLE[state].badge
                  : "border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${STATE_STYLE[state].dot}`} />
              {DISPLAY_STATE_LABEL[state]} · {counts[state]}
            </button>
          ))}
          {hasFilters ? (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setCategory("todas");
                setStateFilter("todos");
              }}
              className="min-h-11 rounded-full border border-[var(--border)] px-3 text-[11px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] motion-reduce:transition-none"
            >
              Limpar filtros
            </button>
          ) : null}
        </div>
      </div>

      {loading ? (
        <SkeletonList rows={4} />
      ) : entries.length === 0 && !inlineError ? (
        <EmptyState
          title="Nenhum conector no catálogo"
          description="O catálogo veio vazio. Verifique se a migration de conectores foi aplicada e recarregue a página."
          action={
            <button
              type="button"
              onClick={() => void load()}
              className="min-h-11 rounded-xl border border-[var(--border)] px-4 text-xs font-semibold hover:bg-[var(--surface-hover)]"
            >
              Recarregar
            </button>
          }
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          title="Nenhum conector corresponde aos filtros"
          description={`Ajuste a busca, a categoria ou o estado. Há ${entries.length} conectores no catálogo.`}
          action={
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setCategory("todas");
                setStateFilter("todos");
              }}
              className="min-h-11 rounded-xl border border-[var(--border)] px-4 text-xs font-semibold hover:bg-[var(--surface-hover)]"
            >
              Limpar filtros
            </button>
          }
        />
      ) : (
        <div className="space-y-3">
          {groupConnectorEntries(filtered).map((group, groupIndex) => {
            const groupOpen = hasFilters || expandedGroups.has(group.category);
            const groupConnected = group.entries.filter((e) => e.displayState === "connected").length;
            return (
              <section
                key={group.category}
                className="plutao-stagger-in overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)]"
                style={{ animationDelay: `${groupIndex * 60}ms` }}
              >
                <button
                  type="button"
                  aria-expanded={groupOpen}
                  onClick={() => toggleIn(setExpandedGroups, group.category)}
                  className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-3 text-left"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold text-[var(--text-primary)]">
                      {group.label}
                    </span>
                    <span className="block text-[11px] text-[var(--text-muted)]">
                      {group.entries.length} conector{group.entries.length === 1 ? "" : "es"}
                      {groupConnected > 0 ? ` · ${groupConnected} conectado${groupConnected === 1 ? "" : "s"}` : ""}
                    </span>
                  </span>
                  <span aria-hidden className="shrink-0 text-[var(--selo)]">{groupOpen ? "▾" : "▸"}</span>
                </button>
                {groupOpen ? (
                  <ul className="grid grid-cols-1 gap-3 border-t border-[var(--border)] p-3 lg:grid-cols-2">
          {group.entries.map((entry, entryIndex) => {
            const manifest = manifestByProvider.get(entry.provider);
            const integration = resolveIntegrationState(entry);
            const style = STATE_STYLE[integration.state];
            const isConnected = integration.connected;
            const oauthConfigured =
              entry.authMode === "oauth" ? oauthProviders[entry.provider] ?? null : null;
            const tokenOpen = tokenProvider === entry.provider;
            const providerError = actionError?.provider === entry.provider ? actionError.message : null;
            const supportsToken =
              entry.honesty.connectableHere &&
              (entry.authMode === "token" || Boolean(manifest?.tokenConfig));
            const cardOpen = expandedCards.has(entry.provider);
            const testResult = testResults[entry.provider];

            return (
              <li
                key={entry.provider}
                style={{ animationDelay: `${entryIndex * 50}ms` }}
                className={`plutao-stagger-in rounded-2xl border p-4 space-y-4 ${
                  entry.displayState === "attention" || entry.displayState === "expired"
                    ? "border-amber-500/40 bg-[var(--surface)]"
                    : "border-[var(--border)] bg-[var(--surface)]"
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="min-w-0 text-sm font-semibold break-words text-[var(--text-primary)]">
                        {entry.displayName}
                      </h2>
                      <span className="max-w-full break-all rounded-md border border-[var(--border)] bg-[var(--base)]/60 px-1.5 py-0.5 text-[10px] font-mono text-[var(--text-muted)]">
                        {categoryLabel(entry.category)}
                      </span>
                      <span className="rounded-md border border-[var(--border)] px-1.5 py-0.5 text-[10px] font-mono text-[var(--text-muted)]">
                        {authModeLabel(entry.authMode)}
                      </span>
                    </div>
                    <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                      {entry.description}
                    </p>
                  </div>
                  <span
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-bold ${style.badge}`}
                    title={entry.stateReason}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} />
                    {style.label}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-full border px-2.5 py-1 text-[10px] font-bold ${
                      entry.honesty.level === "full"
                        ? "border-[var(--success)]/40 text-[var(--success)]"
                        : entry.honesty.level === "partial"
                          ? "border-[var(--warning)]/40 text-[var(--warning)]"
                          : "border-[var(--danger)]/40 text-[var(--danger)]"
                    }`}
                  >
                    {entry.honesty.label}
                  </span>
                  <button
                    type="button"
                    aria-expanded={cardOpen}
                    onClick={() => toggleIn(setExpandedCards, entry.provider)}
                    className="ml-auto min-h-11 rounded-xl border border-[var(--border)] px-3 text-xs font-semibold text-[var(--text-secondary)]"
                  >
                    {cardOpen ? "Fechar detalhes" : "Detalhes e ações"}
                  </button>
                </div>

                {cardOpen ? (
                <>
                <p className="rounded-xl border border-[var(--border)] bg-[var(--base)]/40 p-3 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                  {entry.honesty.detail}
                </p>
                <div className="rounded-xl border border-[var(--border)] bg-[var(--base)]/40 p-3 space-y-2 text-[11px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono uppercase tracking-wider text-[10px] text-[var(--text-muted)]">
                      Conta conectada
                    </span>
                    <span className="font-mono text-[var(--text-secondary)] break-all">
                      {entry.accountLogin || entry.accountLabel
                        ? entry.accountLogin || entry.accountLabel
                        : "Nenhuma conta conectada"}
                    </span>
                  </div>
                  {entry.accountLabel && entry.accountLogin && entry.accountLabel !== entry.accountLogin ? (
                    <p className="text-[10px] text-[var(--text-muted)] break-all">{entry.accountLabel}</p>
                  ) : null}
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                    <div>
                      <span className="block text-[9px] font-mono uppercase text-[var(--text-muted)]">
                        Conectado em
                      </span>
                      <span className="text-[var(--text-secondary)]">{formatDate(entry.connectedAt)}</span>
                    </div>
                    <div>
                      <span className="block text-[9px] font-mono uppercase text-[var(--text-muted)]">
                        Token expira em
                      </span>
                      <span
                        className={
                          entry.displayState === "expired"
                            ? "text-rose-300"
                            : entry.displayState === "attention"
                              ? "text-amber-300"
                              : "text-[var(--text-secondary)]"
                        }
                      >
                        {tokenExpiryLabel(entry)}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[9px] font-mono uppercase text-[var(--text-muted)]">
                        Última atualização
                      </span>
                      <span className="text-[var(--text-secondary)]">{formatDate(entry.updatedAt)}</span>
                    </div>
                  </div>
                  <p className="text-[10px] leading-relaxed text-[var(--text-muted)]">
                    {entry.stateReason}
                    {entry.status !== "connected" && entry.status !== "disconnected"
                      ? ` · Estado interno: ${CONNECTOR_STATUS_LABEL[entry.status]}`
                      : ""}
                  </p>
                </div>

                <div className="space-y-1.5">
                  <p className="text-[10px] font-mono uppercase tracking-wider text-[var(--text-muted)]">
                    Permissões / escopos
                  </p>
                  {entry.scopes.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {entry.scopes.map((scope) => (
                        <span
                          key={scope}
                          className="rounded-md border border-[var(--border)] bg-[var(--base)]/60 px-1.5 py-0.5 text-[10px] font-mono text-[var(--text-secondary)]"
                        >
                          {scope}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[10px] text-[var(--text-muted)]">
                      {entry.displayState === "disconnected"
                        ? "Nenhum escopo concedido (conector desconectado)."
                        : "O provedor não devolveu escopos para esta conexão."}
                    </p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <p className="text-[10px] font-mono uppercase tracking-wider text-[var(--text-muted)]">
                    Ferramentas ({entry.capabilities.length})
                  </p>
                  {entry.capabilities.length > 0 ? (
                    <ul className="space-y-1">
                      {entry.capabilities.map((cap) => (
                        <li
                          key={cap.name}
                          className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--base)]/40 px-2 py-1.5"
                        >
                          <code className="min-w-0 break-all text-[11px] font-mono text-[var(--selo)]">{cap.name}</code>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[9px] font-mono font-semibold uppercase ${
                              cap.mode === "write"
                                ? "border border-amber-500/30 bg-amber-500/15 text-amber-400"
                                : "border border-sky-500/30 bg-sky-500/15 text-sky-400"
                            }`}
                          >
                            {cap.mode === "write" ? "escrita" : "leitura"}
                          </span>
                          {!cap.enabled ? (
                            <span
                              className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[9px] font-mono uppercase text-amber-300"
                              title={cap.blockedReason ?? "Requer configuração"}
                            >
                              requer configuração
                            </span>
                          ) : null}
                          {cap.description ? (
                            <span className="text-[10px] text-[var(--text-muted)]">{cap.description}</span>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-[10px] text-[var(--text-muted)]">Nenhuma ferramenta declarada.</p>
                  )}
                </div>

                {entry.requiresConfiguration ? (
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 space-y-1.5 text-[11px] text-amber-200">
                    <p className="font-semibold">Requer configuração</p>
                    <p className="leading-relaxed text-amber-200/90">
                      As ferramentas estão declaradas, mas a execução está bloqueada pelo registro de
                      capacidades. Nada é executado nem simulado até o runner dedicado existir.
                    </p>
                    {entry.credentialRequirements.length > 0 ? (
                      <ul className="list-disc space-y-0.5 pl-4 text-[10px] text-amber-200/90">
                        {entry.credentialRequirements.map((req) => (
                          <li key={req} className="break-words">
                            {req}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ) : null}

                {entry.authMode === "oauth" && oauthConfigured === false ? (
                  <p className="rounded-xl border border-[var(--border)] bg-[var(--base)]/50 p-2.5 text-[10px] text-[var(--text-muted)]">
                    OAuth deste provedor ainda não está configurado no ambiente. Defina as variáveis
                    listadas em <em>requisitos</em> antes de conectar.
                  </p>
                ) : null}

                {entry.lastError ? (
                  <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-[11px] text-rose-200 space-y-1">
                    <p className="font-semibold text-rose-300">Último erro registrado</p>
                    <p className="font-mono leading-relaxed break-words">{entry.lastError}</p>
                  </div>
                ) : null}

                {providerError ? (
                  <div
                    role="alert"
                    className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-[11px] text-rose-200"
                  >
                    <p className="font-mono leading-relaxed break-words">{providerError}</p>
                  </div>
                ) : null}

                {tokenOpen && manifest ? (
                  <div className="rounded-xl border border-[var(--border)] bg-[var(--base)]/50 p-3 space-y-2">
                    <p className="text-[10px] leading-relaxed text-[var(--text-muted)]">
                      {manifest.tokenConfig?.helperText ??
                        `${manifest.tokenConfig?.label ?? "Token / API Key"}: armazenado cifrado no servidor, nunca exibido de volta.`}
                    </p>
                    <label className="sr-only" htmlFor={`token-${entry.provider}`}>
                      Token de {entry.displayName}
                    </label>
                    <input
                      id={`token-${entry.provider}`}
                      type="password"
                      autoComplete="off"
                      value={inputToken}
                      onChange={(e) => setInputToken(e.target.value)}
                      placeholder={manifest.tokenConfig?.placeholder ?? "Cole o token…"}
                      className="min-h-11 w-full min-w-0 rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:border-[var(--selo)]"
                    />
                    {entry.provider === "supabase" ? (
                      <div className="space-y-2 border-t border-[var(--border)]/50 pt-2">
                        <input
                          type="text"
                          autoComplete="off"
                          value={inputProjectUrl}
                          onChange={(e) => setInputProjectUrl(e.target.value)}
                          placeholder="Project URL (opcional, ex: https://xyz.supabase.co)"
                          className="min-h-11 w-full min-w-0 rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:border-[var(--selo)]"
                        />
                        <input
                          type="password"
                          autoComplete="off"
                          value={inputServiceRoleKey}
                          onChange={(e) => setInputServiceRoleKey(e.target.value)}
                          placeholder="Service Role Key (opcional)"
                          className="min-h-11 w-full min-w-0 rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:border-[var(--selo)]"
                        />
                      </div>
                    ) : null}
                    {entry.provider === "telegram" ? (
                      <input
                        type="text"
                        autoComplete="off"
                        value={inputChatId}
                        onChange={(e) => setInputChatId(e.target.value)}
                        placeholder="Chat ID padrão (opcional, ex: 123456789)"
                        className="min-h-11 w-full min-w-0 rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:border-[var(--selo)]"
                      />
                    ) : null}
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void connectToken(entry.provider)}
                        className="min-h-11 rounded-xl bg-[var(--selo)] px-3 text-xs font-semibold text-[var(--base)] hover:opacity-90 disabled:opacity-40 motion-reduce:transition-none"
                      >
                        {busy === `${entry.provider}-token` ? "Validando…" : "Validar e conectar"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setTokenProvider(null)}
                        className="min-h-11 rounded-xl border border-[var(--border)] px-3 text-xs hover:bg-[var(--surface-hover)] motion-reduce:transition-none"
                      >
                        Cancelar
                      </button>
                    </div>
                  </div>
                ) : null}

                {testResult ? (
                  <p
                    role={testResult.ok ? "status" : "alert"}
                    className={`rounded-xl border p-3 text-[11px] leading-relaxed ${
                      testResult.ok
                        ? "border-[var(--success)]/40 text-[var(--success)]"
                        : "border-[var(--danger)]/40 text-[var(--danger)]"
                    }`}
                  >
                    {testResult.message}{" "}
                    <span className="font-mono text-[var(--text-muted)]">
                      · testado às {new Date(testResult.testedAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
                    </span>
                  </p>
                ) : null}

                <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-3">
                  {entry.honesty.actionHref ? (
                    <Link
                      href={entry.honesty.actionHref}
                      className="inline-flex min-h-11 items-center rounded-xl bg-[var(--selo)] px-3.5 text-xs font-semibold text-[var(--base)]"
                    >
                      {entry.honesty.actionLabel ?? "Abrir onde a credencial mora"}
                    </Link>
                  ) : null}

                  {entry.authMode === "oauth" && entry.honesty.connectableHere ? (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void startOAuth(entry.provider)}
                      className={`min-h-11 rounded-xl px-3.5 text-xs font-semibold transition-all disabled:opacity-40 ${
                        entry.displayState === "attention" || entry.displayState === "expired"
                          ? "bg-amber-500 text-black hover:bg-amber-400"
                          : "bg-[var(--selo)] text-[var(--base)] hover:opacity-90"
                      }`}
                    >
                      {busy === entry.provider
                        ? "Iniciando…"
                        : isConnected
                          ? "Reconectar"
                          : entry.displayState === "disconnected"
                            ? "Conectar com OAuth"
                            : "Reconectar com OAuth"}
                    </button>
                  ) : null}

                  {supportsToken ? (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => openTokenForm(entry.provider)}
                      className="min-h-11 rounded-xl border border-[var(--border)] px-3 text-xs hover:bg-[var(--surface-hover)] disabled:opacity-40"
                    >
                      {tokenOpen ? "Fechar token" : isConnected ? "Atualizar token" : "Conectar com token"}
                    </button>
                  ) : null}

                  {isConnected && entry.honesty.testable ? (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void testConnection(entry)}
                      className="min-h-11 rounded-xl border border-[var(--selo)]/50 px-3 text-xs font-semibold text-[var(--selo)] disabled:opacity-40"
                    >
                      {busy === `${entry.provider}-test` ? "Testando…" : "Testar conexão"}
                    </button>
                  ) : null}

                  {isConnected || entry.status === "error" ? (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() =>
                        setDisconnectTarget({ provider: entry.provider, displayName: entry.displayName })
                      }
                      className="ml-auto min-h-11 rounded-xl border border-[var(--danger)]/40 px-3 text-xs text-[var(--danger)] disabled:opacity-40"
                    >
                      Desconectar
                    </button>
                  ) : null}
                </div>
                </>
                ) : null}
              </li>
            );
          })}
                  </ul>
                ) : null}
              </section>
            );
          })}
        </div>
      )}

      <CustomMcpServers onNotify={onNotify} />

      <ConfirmDialog
        open={disconnectTarget !== null}
        title={disconnectTarget ? `Desconectar ${disconnectTarget.displayName}?` : "Desconectar?"}
        detail={{
          does: "Apaga as credenciais cifradas deste conector e o agente deixa de usar as ferramentas dele imediatamente.",
          doesNot: "Não revoga o acesso no site do provedor — para isso, revogue lá também.",
          target: disconnectTarget?.displayName,
          reversible: true,
          reversibleNote:
            planMax !== null && connectedCount >= planMax
              ? `dá para reconectar, mas seu plano ${userPlan?.label ?? ""} permite ${planMax} conector(es) ativo(s) e reconectar pode ser bloqueado pelo limite`
              : "dá para reconectar depois pelo mesmo caminho",
          requestedBy: "Você, nesta tela",
        }}
        confirmLabel="Desconectar"
        busy={busy !== null}
        onCancel={() => setDisconnectTarget(null)}
        onConfirm={() => {
          if (!disconnectTarget) return;
          const provider = disconnectTarget.provider;
          setDisconnectTarget(null);
          void disconnect(provider);
        }}
      />
    </section>
  );
}
