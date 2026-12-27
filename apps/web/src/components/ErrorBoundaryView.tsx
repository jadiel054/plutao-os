"use client";

import Link from "next/link";

/**
 * Saída pt-BR para exceção de render fora do chat (auditoria M2),
 * mesmo padrão da fronteira do chat: tentar de novo + voltar,
 * nas três superfícies, sem tela crua do Next.
 */
export default function ErrorBoundaryView({
  title = "Algo tropeçou por aqui",
  reset,
}: {
  title?: string;
  reset: () => void;
}) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-xl flex-col items-center justify-center gap-4 p-6 text-center">
      <h1 className="text-lg font-semibold text-[var(--text-primary)]">{title}</h1>
      <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
        Nada foi apagado. Tente de novo; se continuar, volte para o início e
        entre por lá.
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
          href="/"
          className="flex min-h-11 items-center rounded-xl border border-[var(--border)] px-5 text-sm text-[var(--text-primary)]"
        >
          Voltar ao início
        </Link>
      </div>
    </main>
  );
}
