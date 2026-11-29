import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowUpRight, BookOpen } from "lucide-react";
import { BrandMark } from "@/components/BrandMark";

type DocShellProps = {
  title: string;
  eyebrow?: string;
  updated?: string;
  children: ReactNode;
};

const DOC_NAV = [
  { href: "/ajuda", label: "Ajuda" },
  { href: "/legal/termos", label: "Termos" },
  { href: "/legal/privacidade", label: "Privacidade" },
  { href: "/legal/licencas", label: "Licenças" },
];

export function DocShell({ title, eyebrow = "Documentação", updated, children }: DocShellProps) {
  return (
    <div className="relative min-h-dvh overflow-hidden bg-[var(--v2-bg)] text-[var(--v2-text)]">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-[420px] bg-[radial-gradient(60%_100%_at_50%_0%,rgba(45,212,160,0.10),transparent_70%)]"
      />
      <header className="sticky top-0 z-20 border-b border-[var(--v2-line)] bg-[rgba(8,12,10,0.72)] backdrop-blur-xl">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <Link href="/" className="flex items-center gap-2.5">
            <BrandMark size={26} />
            <span className="text-[14px] font-semibold tracking-tight">
              Plut<span className="text-[var(--selo)]">ão</span>
            </span>
            <span className="hidden rounded-full border border-[var(--v2-line)] px-2 py-0.5 font-mono text-[9px] uppercase tracking-[0.16em] text-[var(--v2-text-3)] sm:inline">
              Docs
            </span>
          </Link>
          <nav className="flex items-center gap-1 text-[11.5px] text-[var(--v2-text-3)]">
            {DOC_NAV.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className="hidden rounded-lg px-2.5 py-1.5 transition-colors hover:bg-white/[0.04] hover:text-[var(--v2-text)] sm:inline-flex"
              >
                {item.label}
              </Link>
            ))}
            <Link href="/chat" className="btn btn-secondary btn-sm ml-1.5">
              Abrir app
              <ArrowUpRight size={13} />
            </Link>
          </nav>
        </div>
      </header>

      <main className="relative mx-auto max-w-4xl px-4 pb-20 pt-10 sm:px-6 sm:pt-14">
        <div className="mb-8 max-w-2xl">
          <p className="eyebrow flex items-center gap-2">
            <BookOpen size={12} />
            {eyebrow}
          </p>
          <h1 className="headline mt-3 text-[clamp(1.9rem,4vw,2.8rem)]">{title}</h1>
          {updated ? (
            <p className="mt-3 inline-flex items-center gap-2 rounded-full border border-[var(--v2-line)] bg-white/[0.025] px-3 py-1 font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--v2-text-3)]">
              <span className="status-dot bg-emerald-400" />
              Atualizado em {updated}
            </p>
          ) : null}
        </div>
        <article className="panel prose-plutao space-y-4 p-5 text-[13.5px] leading-relaxed text-[var(--v2-text-2)] sm:p-8">
          {children}
        </article>

        <footer className="mt-8 flex flex-col gap-3 border-t border-[var(--v2-line)] pt-6 text-[11.5px] text-[var(--v2-text-3)] sm:flex-row sm:items-center sm:justify-between">
          <p>Plutão OS · sistema operacional pessoal para trabalho autônomo.</p>
          <div className="flex flex-wrap gap-4">
            {DOC_NAV.map((item) => (
              <Link key={item.href} href={item.href} className="transition-colors hover:text-[var(--v2-text)]">
                {item.label}
              </Link>
            ))}
            <Link href="/download" className="transition-colors hover:text-[var(--v2-text)]">
              Android
            </Link>
          </div>
        </footer>
      </main>
    </div>
  );
}
