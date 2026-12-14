"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ConfirmDialog, EmptyState, SkeletonList } from "@/components/ui/foundation";
import { BlurSwapText, HelpTip, SuccessCheck } from "@/components/ui/micro";
import {
  connectedCardModel,
  parseCustomMcpServersPayload,
  type CustomMcpServerRecord,
} from "@/lib/mcp/customServersView";

/**
 * Servidores MCP personalizados (fatia 6 + correção do fluxo).
 *
 * Registro profissional: pode digitar só o domínio que o sistema
 * completa https, descobre o endpoint, testa na hora e — se a
 * plataforma pede OAuth — redireciona sozinho para autorizar lá,
 * voltando com o card "Conectado ao Plutão" + Experimente. Erro é
 * inline no campo + toast, nunca silêncio. Credencial/OAuth são de
 * cada servidor registrado; não existe token genérico do MCP.
 * Ferramenta de escrita nunca roda daqui sem card: Write Gate.
 */
/**
 * Ícone do serviço no card de conectado: favicon da origem do
 * servidor com fallback elegante para a inicial do nome (favicon de
 * terceiro pode não existir ou falhar — nunca quebra o card).
 */
function ConnectedServiceIcon({ faviconUrl, initial, name }: {
  faviconUrl: string | null;
  initial: string;
  name: string;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <span
      aria-hidden
      className="relative flex h-16 w-16 items-center justify-center overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] text-2xl font-bold text-[var(--selo)]"
    >
      {initial}
      {faviconUrl && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={faviconUrl}
          alt=""
          width={40}
          height={40}
          className="absolute inset-0 m-auto h-10 w-10 rounded-lg object-contain"
          onError={() => setFailed(true)}
        />
      ) : null}
      <span className="absolute -bottom-1 -right-1 flex items-center justify-center rounded-full bg-[var(--surface)] ring-2 ring-[var(--surface)]">
        <SuccessCheck size={22} />
      </span>
      <span className="sr-only">{name} conectado</span>
    </span>
  );
}

export function CustomMcpServers({
  onNotify,
}: {
  onNotify?: (message: string, type?: "success" | "error" | "info" | "warning") => void;
}) {
  const onNotifyRef = useRef(onNotify);
  useEffect(() => {
    onNotifyRef.current = onNotify;
  });

  const [loading, setLoading] = useState(true);
  const [tableExists, setTableExists] = useState(true);
  const [servers, setServers] = useState<CustomMcpServerRecord[]>([]);
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [deleteTarget, setDeleteTarget] = useState<CustomMcpServerRecord | null>(null);
  const [manualClient, setManualClient] = useState<Record<string, { id: string; secret: string }>>(
    {}
  );
  const [formError, setFormError] = useState<{ field: string; message: string } | null>(null);
  const [connectedCard, setConnectedCard] = useState<{
    server: CustomMcpServerRecord;
    completed: string[];
  } | null>(null);
  const [oauthBanner, setOauthBanner] = useState<string | null>(null);
  const pendingConnectedRef = useRef<{ id: string | null; name: string | null } | null>(null);
  const autoTestedRef = useRef<Set<string>>(new Set());

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/mcp-servers", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onNotifyRef.current?.("Falha ao carregar servidores MCP.", "error");
        return;
      }
      const parsed = parseCustomMcpServersPayload(data);
      setTableExists(parsed.tableExists);
      setServers(parsed.servers);
    } catch {
      onNotifyRef.current?.("Erro de rede ao carregar servidores MCP.", "error");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Retorno do consentimento OAuth (?mcp_oauth=ok|erro): o callback já
  // testou o servidor; aqui a gente apresenta o card "Conectado ao
  // Plutão" assim que a lista carregar. Erro vira banner visível,
  // não só toast. Query limpa para não repetir a cada recarga.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const outcome = params.get("mcp_oauth");
    if (!outcome) return;
    if (outcome === "ok") {
      pendingConnectedRef.current = {
        id: params.get("mcp_server_id"),
        name: params.get("mcp_server"),
      };
      const message = params.get("mcp_message");
      if (message) setOauthBanner(message);
    } else {
      const message = params.get("mcp_message") ?? "A autorização não foi concluída.";
      setOauthBanner(message);
      onNotifyRef.current?.(message, "error");
    }
    for (const key of ["mcp_oauth", "mcp_server", "mcp_server_id", "mcp_connected", "mcp_message"]) {
      params.delete(key);
    }
    const query = params.toString();
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${query ? `?${query}` : ""}`
    );
  }, []);

  // Card de conectado no retorno do OAuth (e teste automático uma vez
  // se o servidor voltou autorizado mas ainda sem ferramentas).
  useEffect(() => {
    const pending = pendingConnectedRef.current;
    if (!pending || loading) return;
    const server = servers.find(
      (item) => (pending.id && item.id === pending.id) || (pending.name && item.name === pending.name)
    );
    if (!server) return;
    if (server.state === "connected" || server.oauthStatus === "authorized") {
      pendingConnectedRef.current = null;
      setConnectedCard({ server, completed: [] });
      setExpanded((prev) => new Set(prev).add(server.id));
      onNotifyRef.current?.(`${server.name} conectado ao Plutão.`, "success");
      if (server.state !== "connected" && !autoTestedRef.current.has(server.id)) {
        autoTestedRef.current.add(server.id);
        void test(server, { quiet: true });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [servers, loading]);

  async function register() {
    if (!name.trim()) {
      setFormError({ field: "name", message: "Dê um nome ao servidor (ex.: Tabsus)." });
      return;
    }
    if (!url.trim()) {
      setFormError({
        field: "url",
        message: "Informe o domínio ou a URL do servidor MCP (ex.: mcp.c8x.app).",
      });
      return;
    }
    setFormError(null);
    setBusy("register");
    try {
      const res = await fetch("/api/mcp-servers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          url: url.trim(),
          secret: secret.trim() || undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        field?: string;
        outcome?: string;
        completed?: string[];
        authorizationUrl?: string;
        server?: CustomMcpServerRecord;
      };
      if (!res.ok || data.ok !== true || !data.server) {
        const message = data.message ?? "Não consegui registrar o servidor.";
        setFormError({ field: data.field ?? "url", message });
        onNotifyRef.current?.(message, "error");
        return;
      }
      const completed = Array.isArray(data.completed) ? data.completed : [];
      const completedText = completed.length > 0 ? ` (${completed.join("; ")})` : "";
      setFormOpen(false);
      setName("");
      setUrl("");
      setSecret("");
      if (data.outcome === "oauth_redirect" && data.authorizationUrl) {
        onNotifyRef.current?.(
          `${data.server.name} pede autorização na plataforma${completedText}. Indo para lá…`,
          "info"
        );
        await load();
        window.location.href = data.authorizationUrl;
        return;
      }
      if (data.outcome === "connected") {
        setConnectedCard({ server: data.server, completed });
        setExpanded((prev) => new Set(prev).add(data.server!.id));
        onNotifyRef.current?.(
          `${data.server.name} conectado ao Plutão${completedText}.`,
          "success"
        );
      } else {
        setExpanded((prev) => new Set(prev).add(data.server!.id));
        onNotifyRef.current?.(
          `${data.message ?? "Servidor registrado."}${completedText}`,
          data.outcome === "needs_credential" ? "warning" : "error"
        );
      }
      await load();
    } catch {
      const message = "Erro de rede ao registrar. Confira a conexão e tente de novo.";
      setFormError({ field: "url", message });
      onNotifyRef.current?.(message, "error");
    } finally {
      setBusy(null);
    }
  }

  async function test(server: CustomMcpServerRecord, opts?: { quiet?: boolean }) {
    setBusy(`test-${server.id}`);
    try {
      const res = await fetch(`/api/mcp-servers/${server.id}/test`, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        server?: CustomMcpServerRecord | null;
      };
      if (!res.ok || data.ok !== true) {
        if (!opts?.quiet) {
          onNotifyRef.current?.(data.message ?? `Teste do ${server.name} falhou.`, "error");
        }
      } else if (data.server) {
        setConnectedCard({ server: data.server, completed: [] });
        setExpanded((prev) => new Set(prev).add(server.id));
        if (!opts?.quiet) {
          onNotifyRef.current?.(
            `${server.name} conectado ao Plutão: ${data.server.tools.length} ferramenta(s).`,
            "success"
          );
        }
      }
      await load();
    } catch {
      if (!opts?.quiet) onNotifyRef.current?.("Erro de rede ao testar.", "error");
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!deleteTarget) return;
    setBusy(`delete-${deleteTarget.id}`);
    try {
      const res = await fetch(`/api/mcp-servers/${deleteTarget.id}`, { method: "DELETE" });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string };
      if (!res.ok || data.ok !== true) {
        onNotifyRef.current?.(data.message ?? "Não consegui excluir.", "error");
        return;
      }
      onNotifyRef.current?.(`Servidor "${deleteTarget.name}" excluído.`, "success");
      setDeleteTarget(null);
      await load();
    } catch {
      onNotifyRef.current?.("Erro de rede ao excluir.", "error");
    } finally {
      setBusy(null);
    }
  }

  async function authorize(server: CustomMcpServerRecord) {
    setBusy(`oauth-${server.id}`);
    try {
      const manual = manualClient[server.id];
      const res = await fetch(`/api/mcp-servers/${server.id}/oauth/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientId: manual?.id.trim() || undefined,
          clientSecret: manual?.secret.trim() || undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        authorizationUrl?: string;
      };
      if (!res.ok || data.ok !== true || !data.authorizationUrl) {
        onNotifyRef.current?.(
          data.message ?? "Não consegui iniciar a autorização na plataforma.",
          "error"
        );
        return;
      }
      onNotifyRef.current?.("Indo para a plataforma autorizar…", "info");
      window.location.href = data.authorizationUrl;
    } catch {
      onNotifyRef.current?.("Erro de rede ao iniciar a autorização.", "error");
    } finally {
      setBusy(null);
    }
  }

  async function disconnectOAuth(server: CustomMcpServerRecord) {
    setBusy(`oauth-off-${server.id}`);
    try {
      const res = await fetch(`/api/mcp-servers/${server.id}/oauth/disconnect`, {
        method: "POST",
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        revoked?: boolean;
      };
      if (!res.ok || data.ok !== true) {
        onNotifyRef.current?.(data.message ?? "Não consegui desconectar.", "error");
        return;
      }
      onNotifyRef.current?.(
        data.revoked
          ? `OAuth de "${server.name}" revogado na plataforma e apagado aqui.`
          : `Tokens OAuth de "${server.name}" apagados aqui (a plataforma não confirmou revogação).`,
        "success"
      );
      await load();
    } catch {
      onNotifyRef.current?.("Erro de rede ao desconectar.", "error");
    } finally {
      setBusy(null);
    }
  }

  const oauthLabel = (server: CustomMcpServerRecord) =>
    server.oauthStatus === "authorized"
      ? "OAuth autorizado"
      : server.oauthStatus === "pending"
        ? "OAuth aguardando retorno"
        : server.oauthStatus === "expired"
          ? "OAuth expirado — autorize de novo"
          : server.oauthStatus === "needs_reauth"
            ? "OAuth precisa autorizar de novo"
            : null;

  const stateLabel = (server: CustomMcpServerRecord) =>
    server.state === "connected"
      ? `Conectado · ${server.transport === "sse" ? "SSE" : "Streamable HTTP"}`
      : server.state === "error"
        ? "Erro no último teste"
        : "Nunca testado";

  return (
    <section className="space-y-3" aria-label="Servidores MCP personalizados">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">
            Servidores MCP personalizados
          </h3>
          <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
            Registre pelo nome e domínio — o Plutão completa o endereço, acha o
            endpoint e, se a plataforma pedir, te leva para autorizar lá. A
            credencial é de cada servidor registrado; não existe token genérico
            do MCP. Leitura só para ferramenta anotada como somente-leitura;
            escrita sempre pede sua aprovação no card.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setFormOpen((v) => !v)}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] text-lg text-[var(--selo)]"
          aria-label="Registrar servidor MCP personalizado"
          aria-expanded={formOpen}
        >
          +
        </button>
      </div>

      {oauthBanner ? (
        <p
          role="alert"
          className="rounded-2xl border border-[var(--warning)]/40 bg-[var(--surface)] p-3 text-xs leading-relaxed text-[var(--text-primary)]"
        >
          {oauthBanner}
        </p>
      ) : null}

      {connectedCard
        ? (() => {
            const model = connectedCardModel(connectedCard.server);
            return (
              <div
                role="status"
                className="plutao-stagger-in relative space-y-4 rounded-3xl border border-[var(--border)] bg-[var(--surface)] px-5 py-6 text-center"
              >
                <button
                  type="button"
                  aria-label="Fechar card de conectado"
                  onClick={() => setConnectedCard(null)}
                  className="absolute right-2 top-2 flex h-11 w-11 items-center justify-center rounded-xl text-lg text-[var(--text-muted)]"
                >
                  ×
                </button>
                <div className="flex justify-center">
                  <ConnectedServiceIcon
                    faviconUrl={model.faviconUrl}
                    initial={model.iconInitial}
                    name={connectedCard.server.name}
                  />
                </div>
                <div className="space-y-1">
                  <p className="break-words text-lg font-semibold text-[var(--text-primary)]">
                    {model.title}
                  </p>
                  <p className="text-sm leading-relaxed text-[var(--text-muted)]">
                    {model.subtitle}
                  </p>
                  <p className="text-xs text-[var(--text-muted)]">{model.detail}</p>
                  {connectedCard.completed.length > 0 ? (
                    <p className="text-xs text-[var(--text-muted)]">
                      Completei para você: {connectedCard.completed.join("; ")}.
                    </p>
                  ) : null}
                </div>
                {model.toolNames.length > 0 ? (
                  <ul className="flex flex-wrap justify-center gap-1.5" aria-label="Ferramentas reconhecidas">
                    {model.toolNames.map((tool) => (
                      <li
                        key={tool}
                        className="max-w-full break-all rounded-full border border-[var(--border)] px-2.5 py-1 font-mono text-[11px] text-[var(--text-secondary)]"
                      >
                        {tool}
                      </li>
                    ))}
                    {model.toolCount > model.toolNames.length ? (
                      <li className="rounded-full border border-[var(--border)] px-2.5 py-1 text-[11px] text-[var(--text-muted)]">
                        +{model.toolCount - model.toolNames.length}
                      </li>
                    ) : null}
                  </ul>
                ) : null}
                <div className="space-y-2">
                  <a
                    href={model.primaryHref}
                    className="plutao-press flex min-h-12 items-center justify-center rounded-2xl bg-[var(--selo)] px-4 text-sm font-semibold text-[var(--base)]"
                  >
                    {model.primaryLabel}
                  </a>
                  <button
                    type="button"
                    onClick={() => {
                      setConnectedCard(null);
                      setFormOpen(true);
                    }}
                    className="flex min-h-11 w-full items-center justify-center rounded-2xl px-4 text-sm font-medium text-[var(--text-primary)]"
                  >
                    {model.secondaryLabel}
                  </button>
                </div>
              </div>
            );
          })()
        : null}

      {!tableExists && !loading ? (
        <EmptyState
          title="Ainda não ativado"
          description="O registro de servidores MCP aguarda a migration 0053 no banco. Nada foi salvo até lá — quando ativar, registre de novo aqui."
        />
      ) : null}

      {formOpen ? (
        <div className="space-y-3 rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface)] p-4">
          <p className="text-xs font-semibold text-[var(--text-primary)]">
            Registrar servidor MCP
          </p>
          <p className="text-xs leading-relaxed text-[var(--text-muted)]">
            Pode digitar só o domínio (ex.: <span className="font-mono">mcp.c8x.app</span>) —
            eu completo o https, acho o endpoint MCP e, se a plataforma pedir
            autorização, te levo para lá automaticamente.
          </p>
          <div className="space-y-1">
            <input
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (formError?.field === "name") setFormError(null);
              }}
              placeholder="Nome (ex: Tabsus)"
              aria-invalid={formError?.field === "name"}
              key={formError?.field === "name" ? formError.message : "name-ok"}
              className={`min-h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-base text-[var(--text-primary)] ${formError?.field === "name" ? "plutao-shake" : ""}`}
            />
            {formError?.field === "name" ? (
              <p role="alert" className="text-xs leading-relaxed text-[var(--danger,#e5484d)]">
                {formError.message}
              </p>
            ) : null}
          </div>
          <div className="space-y-1">
            <input
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                if (formError?.field === "url") setFormError(null);
              }}
              placeholder="mcp.c8x.app ou https://mcp.exemplo.com/mcp"
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              aria-invalid={formError?.field === "url"}
              key={formError?.field === "url" ? formError.message : "url-ok"}
              className={`min-h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 font-mono text-base text-[var(--text-primary)] ${formError?.field === "url" ? "plutao-shake" : ""}`}
            />
            {formError?.field === "url" ? (
              <p role="alert" className="text-xs leading-relaxed text-[var(--danger,#e5484d)]">
                {formError.message}
              </p>
            ) : null}
          </div>
          <div className="space-y-1">
            <input
              value={secret}
              onChange={(e) => {
                setSecret(e.target.value);
                if (formError?.field === "secret") setFormError(null);
              }}
              placeholder="Credencial deste servidor (opcional, fica cifrada)"
              type="password"
              autoComplete="off"
              aria-invalid={formError?.field === "secret"}
              key={formError?.field === "secret" ? formError.message : "secret-ok"}
              className={`min-h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-base text-[var(--text-primary)] ${formError?.field === "secret" ? "plutao-shake" : ""}`}
            />
            <p className="text-xs leading-relaxed text-[var(--text-muted)]">
              Credencial deste servidor
              <HelpTip label="credencial por servidor MCP">
                Cada servidor registrado guarda a própria credencial, cifrada no
                servidor — não existe um token genérico do MCP. Só cole aqui se a
                plataforma te deu um token para este servidor; se ela usa
                login/autorização, deixe vazio que eu te levo para autorizar lá.
              </HelpTip>{" "}
              — só se a plataforma te deu um token para ele. Se ela usa
              login/autorização, deixe vazio.
            </p>
            {formError?.field === "secret" ? (
              <p role="alert" className="text-xs leading-relaxed text-[var(--danger,#e5484d)]">
                {formError.message}
              </p>
            ) : null}
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={busy === "register"}
              className="plutao-press min-h-11 rounded-xl bg-[var(--selo)] px-4 text-xs font-semibold text-[var(--base)] disabled:opacity-50"
              onClick={() => void register()}
            >
              {busy === "register" ? "Reconhecendo o servidor…" : "Registrar e conectar"}
            </button>
            <button
              type="button"
              onClick={() => {
                setFormOpen(false);
                setFormError(null);
              }}
              className="min-h-11 rounded-xl border border-[var(--border)] px-4 text-xs"
            >
              Cancelar
            </button>
          </div>
        </div>
      ) : null}

      {loading ? (
        <SkeletonList rows={2} />
      ) : servers.length === 0 && tableExists ? (
        <EmptyState
          title="Nenhum servidor MCP registrado"
          description="Toque no + e registre nome e domínio do servidor (ex.: mcp.c8x.app). O Plutão completa o endereço, conecta e mostra as ferramentas reais."
        />
      ) : (
        <ul className="space-y-2">
          {servers.map((server) => {
            const open = expanded.has(server.id);
            return (
              <li
                key={server.id}
                className="rounded-2xl border border-[var(--border)] bg-[var(--surface)]"
              >
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() =>
                    setExpanded((prev) => {
                      const next = new Set(prev);
                      if (next.has(server.id)) next.delete(server.id);
                      else next.add(server.id);
                      return next;
                    })
                  }
                  className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-3 text-left"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold text-[var(--text-primary)]">
                      {server.name}
                    </span>
                    <span className="block truncate text-xs text-[var(--text-muted)]">
                      <BlurSwapText text={stateLabel(server)} />
                      {server.hasSecret ? " · credencial guardada" : ""}
                      {oauthLabel(server) ? ` · ${oauthLabel(server)}` : ""}
                    </span>
                  </span>
                  <span aria-hidden className="shrink-0 text-[var(--text-muted)]">
                    {open ? "▾" : "▸"}
                  </span>
                </button>
                {open ? (
                  <div className="space-y-3 border-t border-[var(--border)] px-4 py-3">
                    <p className="break-all font-mono text-xs text-[var(--text-muted)]">
                      {server.url}
                    </p>
                    {server.lastError ? (
                      <p className="text-xs leading-relaxed text-[var(--danger,#e5484d)]">
                        {server.lastError}
                      </p>
                    ) : null}
                    {server.tools.length > 0 ? (
                      <ul className="space-y-2">
                        {server.tools.map((tool) => (
                          <li key={tool.name} className="min-w-0">
                            <p className="flex flex-wrap items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                              <span className="break-all font-mono">{tool.name}</span>
                              <span className="rounded-full border border-[var(--border)] px-2 py-0.5 text-[11px] font-normal text-[var(--text-muted)]">
                                {tool.readOnly ? "somente leitura" : "escrita · pede aprovação"}
                              </span>
                            </p>
                            {tool.description ? (
                              <p className="mt-0.5 break-words text-xs leading-relaxed text-[var(--text-muted)]">
                                {tool.description}
                              </p>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-xs text-[var(--text-muted)]">
                        Nenhuma ferramenta listada ainda — toque em Testar.
                      </p>
                    )}
                    {server.oauthStatus !== "authorized" ? (
                      <div className="space-y-2">
                        <p className="text-xs leading-relaxed text-[var(--text-muted)]">
                          Se a plataforma exige login/autorização, o Plutão descobre o
                          fluxo sozinho e te leva para autorizar lá — você volta para
                          cá já conectado. Client_id manual só se a plataforma te deu
                          um.
                        </p>
                        <input
                          value={manualClient[server.id]?.id ?? ""}
                          onChange={(e) =>
                            setManualClient((prev) => ({
                              ...prev,
                              [server.id]: {
                                id: e.target.value,
                                secret: prev[server.id]?.secret ?? "",
                              },
                            }))
                          }
                          placeholder="client_id manual (opcional)"
                          autoComplete="off"
                          className="min-h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 font-mono text-base text-[var(--text-primary)]"
                        />
                        <input
                          value={manualClient[server.id]?.secret ?? ""}
                          onChange={(e) =>
                            setManualClient((prev) => ({
                              ...prev,
                              [server.id]: {
                                id: prev[server.id]?.id ?? "",
                                secret: e.target.value,
                              },
                            }))
                          }
                          placeholder="client_secret manual (opcional, fica cifrado)"
                          type="password"
                          autoComplete="off"
                          className="min-h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-base text-[var(--text-primary)]"
                        />
                      </div>
                    ) : (
                      <p className="text-xs leading-relaxed text-[var(--text-muted)]">
                        OAuth autorizado
                        {server.oauthScope ? ` · escopo: ${server.oauthScope}` : ""}
                        {server.oauthTokenExpiresAt
                          ? ` · token renova sozinho (vence ${new Date(server.oauthTokenExpiresAt).toLocaleString("pt-BR")})`
                          : " · token renova sozinho"}
                        .
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busy === `test-${server.id}`}
                        onClick={() => void test(server)}
                        className="plutao-press min-h-11 rounded-xl bg-[var(--selo)] px-4 text-xs font-semibold text-[var(--base)] disabled:opacity-50"
                      >
                        {busy === `test-${server.id}` ? "Testando…" : "Testar"}
                      </button>
                      {server.oauthStatus !== "authorized" ? (
                        <button
                          type="button"
                          disabled={busy === `oauth-${server.id}`}
                          onClick={() => void authorize(server)}
                          className="min-h-11 rounded-xl border border-[var(--selo)] px-4 text-xs font-semibold text-[var(--selo)] disabled:opacity-50"
                        >
                          {busy === `oauth-${server.id}`
                            ? "Descobrindo a plataforma…"
                            : "Autorizar com a plataforma"}
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={busy === `oauth-off-${server.id}`}
                          onClick={() => void disconnectOAuth(server)}
                          className="min-h-11 rounded-xl border border-[var(--border)] px-4 text-xs text-[var(--text-primary)] disabled:opacity-50"
                        >
                          {busy === `oauth-off-${server.id}`
                            ? "Desconectando…"
                            : "Desconectar OAuth"}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(server)}
                        className="min-h-11 rounded-xl border border-[var(--border)] px-4 text-xs text-[var(--text-primary)]"
                      >
                        Excluir
                      </button>
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        title={deleteTarget ? `Excluir "${deleteTarget.name}"?` : "Excluir servidor?"}
        detail={{
          does: "Remove o registro deste servidor MCP e a credencial cifrada guardada. As ferramentas dele deixam de ficar disponíveis para o agente.",
          doesNot:
            "Não apaga nada no servidor de terceiro e não mexe nos outros conectores nem no cofre do bot.",
          target: deleteTarget ? `${deleteTarget.name} · ${deleteTarget.url}` : undefined,
          reversible: true,
          reversibleNote:
            "Dá para registrar de novo depois, mas a credencial precisará ser colada outra vez.",
          requestedBy: "Você, nesta tela",
        }}
        confirmLabel="Excluir servidor"
        busy={busy?.startsWith("delete-") ?? false}
        onConfirm={() => void remove()}
        onCancel={() => setDeleteTarget(null)}
      />
    </section>
  );
}
