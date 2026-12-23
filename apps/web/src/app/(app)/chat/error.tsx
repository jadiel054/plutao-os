"use client";

import Link from "next/link";

/**
 * Fronteira de erro do chat: uma mensagem/card malformado nunca vira
 * a tela crua de crash do navegador — mostra saída em pt-BR com
 * tentar de novo e voltar aos bots, nas três superfícies.
 */
export default function ChatError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-xl flex-col items-center justify-center gap-4 p-6 text-center">
      <h1 className="text-lg font-semibold text-[var(--text-primary)]">
        O chat tropeçou ao abrir esta conversa
      </h1>
      <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
        Nada foi apagado. Tente abrir de novo; se continuar, volte para a
        lista de bots e entre por lá.
      </p>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <button
          type="button"
          onClick={reset}
          className="min-h-11 rounded-xl bg-[var(--selo)] px-5 text-sm font-semibold text-[var(--base)]"
        >
          Tentar de novo
        </button>
        <Link
          href="/bots"
          className="flex min-h-11 items-center rounded-xl border border-[var(--border)] px-5 text-sm text-[var(--text-primary)]"
        >
          Voltar aos bots
        </Link>
      </div>
    </main>
  );
}

