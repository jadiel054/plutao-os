"use client";

import { useCallback, useEffect, useState } from "react";
import {
  deriveComputerSessionKindStatus,
  describeComputerSessionKind,
  parseComputerSessionsBody,
  parseComputerSessionsErrorBody,
  type ComputerSessionHealth,
  type ComputerSessionKind,
  type ComputerSessionKindHealth,
  type ComputerSessionKindStatus,
  type ComputerSessionsClientError,
} from "@/lib/computer/computerSessionHealthView";

function formatAge(iso: string | null): string {
  if (!iso) return "—";
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const m = Math.floor(ms / 60_000);
  if (m < 1) return "<1 min";
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1).replace(".", ",")} KB`;
  return `${(kb / 1024).toFixed(1).replace(".", ",")} MB`;
}

const KIND_LABEL: Record<ComputerSessionKind, string> = {
  browser: "Navegador",
  terminal: "Terminal",
};

const STATUS_STYLE: Record<ComputerSessionKindStatus, { label: string; className: string }> = {
  active: { label: "Ativa", className: "text-[var(--success)]" },
  empty: { label: "Sem sessões", className: "text-[var(--warning)]" },
  inactive: { label: "Inativa", className: "text-[var(--text-muted)]" },
  error: { label: "Erro ao ler", className: "text-[var(--danger)]" },
};

/**
 * Painel "Sessões do computador" do Cockpit (M2, terceira fatia): mostra se
 * o login do navegador e o contexto do terminal sobreviveram no Neon — por
 * escopo, último save e tamanho do estado cifrado. Só metadados: nenhum
 * cookie, variável de env, comando ou saída aparece aqui. Sem login (401) o
 * painel não renderiza.
 */
export function CockpitComputerSessionsPanel() {
  const [sessions, setSessions] = useState<ComputerSessionHealth | null>(null);
  const [loading, setLoading] = useState(true);
  const [unauthorized, setUnauthorized] = useState(false);
  const [loadError, setLoadError] = useState<ComputerSessionsClientError | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/computer/sessions", { cache: "no-store" });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        if (res.status === 401) {
          setLoadError(null);
          setUnauthorized(true);
          return;
        }
        setLoadError(parseComputerSessionsErrorBody(res.status, body));
        return;
      }
      setLoadError(null);
      setUnauthorized(false);
      const parsed = parseComputerSessionsBody(body);
      if (parsed) {
        setSessions(parsed);
      } else {
        setLoadError({
          code: "UNEXPECTED",
          message: "Resposta inesperada do servidor ao ler as sessões.",
          retryable: true,
          reference: null,
        });
      }
    } catch {
      setLoadError({
        code: "NETWORK_ERROR",
        message: "Sem resposta do servidor ao ler as sessões.",
        retryable: true,
        reference: null,
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const id = setInterval(() => void refresh(), 30_000);
    return () => clearInterval(id);
  }, [refresh]);

  if (unauthorized) return null;

  const kinds: ComputerSessionKindHealth[] = sessions ? [sessions.browser, sessions.terminal] : [];

  return (
    <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4 shadow-xs">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="text-xs font-mono font-semibold text-[var(--text-muted)] flex items-center gap-1.5">
            <span>💻</span> SESSÕES DO COMPUTADOR (M2)
          </div>
          <p className="text-xs text-[var(--text-muted)] mt-1">
            Login do navegador e contexto do terminal salvos no Neon. Só metadados — nenhum cookie,
            variável ou saída de comando aparece aqui. Atualiza a cada 30s.
          </p>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => void refresh()}
          className="px-3 py-1.5 rounded-xl border border-[var(--border)] text-xs font-medium cursor-pointer disabled:opacity-50 hover:border-[var(--selo)]/50 self-start"
        >
          Atualizar
        </button>
      </div>

      {loadError && (
        <div className="rounded-xl border border-[var(--danger)]/40 bg-[var(--danger)]/10 p-3 space-y-2">
          <p className="text-xs font-semibold text-red-200">{loadError.message}</p>
          <p className="text-xs font-mono text-[var(--text-muted)]">
            código: {loadError.code}
            {loadError.reference ? ` · ref: ${loadError.reference}` : ""} ·{" "}
            {loadError.retryable ? "pode tentar de novo" : "requer ação (não é transitório)"}
          </p>
          <button
            type="button"
            disabled={loading}
            onClick={() => void refresh()}
            className="rounded-lg border border-[var(--danger)]/40 px-3 py-1 text-xs text-red-200 cursor-pointer disabled:opacity-50"
          >
            Nova tentativa
          </button>
        </div>
      )}

      {loading && !sessions && !loadError ? (
        <p className="text-xs font-mono text-[var(--text-muted)]">Carregando sessões…</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {kinds.map((kindHealth) => {
            const status = deriveComputerSessionKindStatus(kindHealth);
            const style = STATUS_STYLE[status];
            return (
              <div
                key={kindHealth.kind}
                className="rounded-xl border border-[var(--border)] bg-[var(--base)] p-3 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold">{KIND_LABEL[kindHealth.kind]}</span>
                  <span className={`text-xs font-mono font-semibold ${style.className}`}>
                    {style.label}
                  </span>
                </div>
                <p className="text-xs text-[var(--text-muted)]">
                  {describeComputerSessionKind(kindHealth.kind, status)}
                </p>
                {kindHealth.sessions.length > 0 && (
                  <ul className="space-y-1">
                    {kindHealth.sessions.map((row) => (
                      <li
                        key={row.scope}
                        className="flex flex-wrap gap-x-3 text-xs font-mono text-[var(--text-muted)]"
                      >
                        <span className="text-[var(--text-primary)]">{row.scope}</span>
                        <span>último save: {formatAge(row.updatedAt)}</span>
                        <span>{formatBytes(row.sizeBytes)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      )}

      {sessions?.checkedAt && (
        <p className="text-xs font-mono text-[var(--text-muted)]">
          check: {new Date(sessions.checkedAt).toLocaleTimeString("pt-BR")}
        </p>
      )}
    </section>
  );
}
