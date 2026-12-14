"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ConfirmDialog, EmptyState, SkeletonList } from "@/components/ui/foundation";
import {
  parseCustomMcpServersPayload,
  type CustomMcpServerRecord,
} from "@/lib/mcp/customServersView";

/**
 * Servidores MCP personalizados (fatia 6) — registro de verdade.
 *
 * Antes o botão só mostrava toast e limpava o form. Agora: registra
 * (nome + URL https + credencial opcional cifrada), testa conectando e
 * listando as ferramentas reais, mostra estado honesto por servidor e
 * exclui com confirmação detalhada. Ferramenta de escrita nunca roda
 * daqui sem card: a chamada passa pelo Write Gate.
 */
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

  // Retorno do consentimento OAuth (?mcp_oauth=ok|erro): toast honesto
  // e limpa a query para não repetir a cada recarga.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const outcome = params.get("mcp_oauth");
    if (!outcome) return;
    if (outcome === "ok") {
      const serverName = params.get("mcp_server");
      onNotifyRef.current?.(
        `Autorização concluída${serverName ? ` para "${serverName}"` : ""}. Toque em Testar para listar as ferramentas.`,
        "success"
      );
    } else {
      onNotifyRef.current?.(
        params.get("mcp_message") ?? "A autorização não foi concluída.",
        "error"
      );
    }
    params.delete("mcp_oauth");
    params.delete("mcp_server");
    params.delete("mcp_message");
    const query = params.toString();
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${query ? `?${query}` : ""}`
    );
  }, []);

  async function register() {
    if (!name.trim() || !url.trim()) {
      onNotifyRef.current?.("Nome e URL obrigatórios.", "error");
      return;
    }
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
        server?: CustomMcpServerRecord;
      };
      if (!res.ok || data.ok !== true) {
        onNotifyRef.current?.(data.message ?? "Não consegui registrar o servidor.", "error");
        return;
      }
      onNotifyRef.current?.(
        `Servidor "${name.trim()}" registrado de verdade. Toque em Testar para listar as ferramentas.`,
        "success"
      );
      setFormOpen(false);
      setName("");
      setUrl("");
      setSecret("");
      await load();
    } catch {
      onNotifyRef.current?.("Erro de rede ao registrar.", "error");
    } finally {
      setBusy(null);
    }
  }

  async function test(server: CustomMcpServerRecord) {
    setBusy(`test-${server.id}`);
    try {
      const res = await fetch(`/api/mcp-servers/${server.id}/test`, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        server?: CustomMcpServerRecord | null;
      };
      if (!res.ok || data.ok !== true) {
        onNotifyRef.current?.(data.message ?? `Teste do ${server.name} falhou.`, "error");
      } else {
        const count = data.server?.tools.length ?? 0;
        onNotifyRef.current?.(
          `${server.name} respondeu: ${count} ferramenta(s) real(is) listada(s).`,
          "success"
        );
        setExpanded((prev) => new Set(prev).add(server.id));
      }
      await load();
    } catch {
      onNotifyRef.current?.("Erro de rede ao testar.", "error");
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
            Servidor de terceiro que você registra: leitura só para ferramenta
            anotada como somente-leitura; escrita sempre pede sua aprovação no card.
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
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Nome (ex: Tabsus)"
            className="min-h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-base text-[var(--text-primary)]"
          />
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://mcp.exemplo.com/mcp"
            inputMode="url"
            className="min-h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 font-mono text-base text-[var(--text-primary)]"
          />
          <input
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            placeholder="Credencial (opcional, fica cifrada e nunca volta)"
            type="password"
            autoComplete="off"
            className="min-h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-base text-[var(--text-primary)]"
          />
          <div className="flex gap-2">
            <button
              type="button"
              disabled={busy === "register"}
              className="min-h-11 rounded-xl bg-[var(--selo)] px-4 text-xs font-semibold text-[var(--base)] disabled:opacity-50"
              onClick={() => void register()}
            >
              {busy === "register" ? "Registrando…" : "Registrar"}
            </button>
            <button
              type="button"
              onClick={() => setFormOpen(false)}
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
          description="Toque no + e registre nome e URL https do servidor. Depois toque em Testar para ver as ferramentas reais dele."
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
                      {stateLabel(server)}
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
                        className="min-h-11 rounded-xl bg-[var(--selo)] px-4 text-xs font-semibold text-[var(--base)] disabled:opacity-50"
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
