"use client";

/**
 * Histórico de aprovações no Cockpit (Telegram Dictator, fatia
 * aprovações): auditoria do que o dono aprovou, rejeitou, deixou
 * expirar ou viu executar. Somente leitura — decidir continua no
 * card da conversa e no toast em qualquer tela. Erro de leitura fica
 * na tela com tentar de novo; vazio só quando a rota respondeu vazio.
 * App/mobile e desktop: lista de uma coluna, alvo de toque >= 44px.
 */
import { useCallback, useEffect, useState } from "react";
import type { ApprovalHistoryItem } from "@/lib/connectors/approvalHistory";

type State =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; items: ApprovalHistoryItem[] };

export function ApprovalHistory() {
  const [state, setState] = useState<State>({ kind: "loading" });

  const load = useCallback(async () => {
    setState({ kind: "loading" });
    try {
      const res = await fetch("/api/confirmations/history", { cache: "no-store" });
      if (!res.ok) throw new Error("history unavailable");
      const data = (await res.json()) as { items?: ApprovalHistoryItem[] };
      setState({ kind: "ready", items: Array.isArray(data.items) ? data.items : [] });
    } catch {
      setState({ kind: "error" });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section
      aria-label="Histórico de aprovações"
      className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Histórico de aprovações</h2>
        <button
          type="button"
          onClick={() => void load()}
          className="min-h-11 rounded-xl border border-[var(--border)] px-3 text-xs font-semibold"
        >
          Atualizar
        </button>
      </div>

      {state.kind === "loading" ? (
        <p className="text-sm text-[var(--text-muted)]">Carregando suas decisões…</p>
      ) : state.kind === "error" ? (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-[var(--danger)]">
            Não consegui ler o histórico agora. Suas decisões continuam registradas.
          </p>
          <button
            type="button"
            onClick={() => void load()}
            className="min-h-11 rounded-xl bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--base)]"
          >
            Tentar de novo
          </button>
        </div>
      ) : state.items.length === 0 ? (
        <p className="text-sm text-[var(--text-muted)]">
          Nenhuma aprovação decidida ainda. Quando um bot pedir sua confirmação,
          a decisão aparece aqui.
        </p>
      ) : (
        <ul className="space-y-2">
          {state.items.map((item) => (
            <li
              key={`${item.type}-${item.id}`}
              className="rounded-xl border border-[var(--border)] p-3 space-y-1"
            >
              <div className="flex items-start justify-between gap-2">
                <p className="min-w-0 break-words text-sm font-medium">{item.title}</p>
                <span className="shrink-0 rounded-full border border-[var(--border)] px-2 py-1 text-xs">
                  {item.outcome}
                </span>
              </div>
              {item.context ? (
                <p className="break-words text-xs text-[var(--text-muted)]">{item.context}</p>
              ) : null}
              <p className="text-xs text-[var(--text-muted)]">
                {new Date(item.decidedAt).toLocaleString("pt-BR", {
                  dateStyle: "short",
                  timeStyle: "short",
                })}
              </p>
              {item.error ? (
                <p className="break-words text-xs text-[var(--danger)]">{item.error}</p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
