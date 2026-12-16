"use client";

/**
 * Balão flutuante do handoff (estilo suporte de site): quando o navegador
 * é passado ao agente SEM contexto (conversa nova, sem tarefa), o agente
 * pergunta aqui o que fazer, recebe o pedido e só então executa — em vez
 * de inventar uma tarefa ou ficar parado em silêncio.
 */
import { useState } from "react";

type Props = {
  open: boolean;
  busy: boolean;
  onSubmit: (instruction: string) => void;
  onCancel: () => void;
};

export function AgentHandoffBalloon({ open, busy, onSubmit, onCancel }: Props) {
  const [text, setText] = useState("");
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-label="O que o agente deve fazer neste navegador"
      className="fixed bottom-24 right-4 z-50 w-[min(92vw,360px)] space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-2xl sm:bottom-6"
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--selo)] text-sm font-bold text-[var(--base)]"
        >
          N
        </span>
        <p className="text-sm text-[var(--text-primary)]">
          Você me passou o navegador, mas ainda não tenho contexto aqui.
          <span className="mt-1 block font-medium">O que você quer que eu faça nesta página?</span>
        </p>
      </div>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        autoFocus
        placeholder="Ex.: pesquise o preço deste produto e me traga as 3 melhores opções"
        className="w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-sm outline-none focus:border-[var(--selo)]"
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && text.trim() && !busy) {
            onSubmit(text.trim());
          }
        }}
      />
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy || !text.trim()}
          onClick={() => onSubmit(text.trim())}
          className="min-h-11 flex-1 rounded-xl bg-[var(--selo)] px-4 py-2 text-xs font-semibold text-[var(--base)] disabled:opacity-40 cursor-pointer"
        >
          {busy ? "Passando ao agente…" : "Passar ao agente e executar"}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          className="min-h-11 rounded-xl border border-[var(--border)] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] disabled:opacity-40 cursor-pointer"
        >
          Agora não
        </button>
      </div>
      <p className="text-[11px] text-[var(--text-muted)]">
        Ao enviar, o controle passa ao agente e ele executa este pedido no navegador.
      </p>
    </div>
  );
}
