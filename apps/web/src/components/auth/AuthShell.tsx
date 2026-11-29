import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowLeft, Check, ShieldCheck, Sparkles, Workflow } from "lucide-react";
import { BrandMark } from "@/components/BrandMark";

export function AuthShell({
  eyebrow = "Acesso",
  title,
  subtitle,
  children,
  footer,
}: {
  eyebrow?: string;
  title: string;
  subtitle: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="grid min-h-dvh bg-[#070a08] text-[var(--text-primary)] lg:grid-cols-[1.02fr_0.98fr]">
      <aside className="relative hidden overflow-hidden border-r border-white/[0.06] p-10 lg:flex lg:flex-col lg:justify-between">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_20%_10%,rgba(61,190,130,0.18),transparent_55%),radial-gradient(ellipse_at_80%_90%,rgba(61,190,130,0.07),transparent_55%)]" />
        <div className="pointer-events-none absolute inset-0 opacity-[0.35] [background-image:linear-gradient(rgba(255,255,255,0.035)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.035)_1px,transparent_1px)] [background-size:48px_48px] [mask-image:radial-gradient(ellipse_70%_70%_at_50%_40%,#000,transparent)]" />

        <Link href="/" className="relative flex w-fit items-center gap-2.5">
          <BrandMark size={32} />
          <span className="text-[16px] font-semibold tracking-tight">
            Plut<span className="text-[var(--selo)]">ão</span>
          </span>
          <span className="ml-1 rounded-full border border-white/10 bg-white/[0.03] px-2 py-0.5 font-mono text-[8.5px] uppercase tracking-[0.16em] text-white/40">
            OS v2
          </span>
        </Link>

        <div className="relative max-w-lg">
          <p className="eyebrow text-[var(--selo)]">Sistema operacional autônomo</p>
          <h2 className="headline mt-3 text-[40px] leading-[1.08]">
            Uma intenção.
            <br />
            Um plano.
            <br />
            <span className="bg-[linear-gradient(120deg,#eafff3,#7dffb3_55%,#2fa76f)] bg-clip-text text-transparent">
              Trabalho concluído.
            </span>
          </h2>
          <p className="mt-5 max-w-md text-[13.5px] leading-relaxed text-white/50">
            O Plutão conduz missões com estado persistente, ferramentas controladas e evidência verificável. Você
            aprova o plano; o sistema executa.
          </p>

          <div className="mt-8 space-y-3">
            {[
              { icon: Sparkles, text: "Construção, navegador e integrações no mesmo runtime" },
              { icon: Workflow, text: "Retomada após falha sem perder arquivos ou progresso" },
              { icon: ShieldCheck, text: "Aprovação humana só para decisões críticas" },
            ].map((item) => (
              <div key={item.text} className="flex items-center gap-3 text-[12px] text-white/55">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--selo)]/20 bg-[var(--selo)]/8 text-[var(--selo)]">
                  <item.icon size={14} />
                </span>
                {item.text}
              </div>
            ))}
          </div>

          <div className="mt-10 rounded-2xl border border-white/[0.08] bg-white/[0.025] p-4 backdrop-blur-sm">
            <div className="flex items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-gradient-to-br from-[var(--selo)] to-[#1d7a52] text-[10px] font-bold text-[#04120a]">
                J
              </span>
              <div>
                <p className="text-[11px] font-medium text-white/75">Missão concluída</p>
                <p className="text-[9px] text-white/35">8/8 testes · 12 arquivos · preview publicado</p>
              </div>
              <Check size={15} className="ml-auto text-emerald-400" />
            </div>
          </div>
        </div>

        <p className="relative text-[10px] text-white/25">
          Sistema Abraçado com o Esforço, Dedicação e Evolução.
        </p>
      </aside>

      <main className="relative flex min-h-dvh flex-col px-5 py-6 sm:px-10">
        <div className="flex items-center justify-between lg:justify-end">
          <Link href="/" className="flex items-center gap-2 lg:hidden">
            <BrandMark size={28} />
            <span className="text-sm font-semibold">
              Plut<span className="text-[var(--selo)]">ão</span>
            </span>
          </Link>
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--v2-text-3)] transition-colors hover:text-[var(--v2-text)]"
          >
            <ArrowLeft size={13} />
            Voltar ao site
          </Link>
        </div>

        <div className="flex flex-1 items-center justify-center py-8">
          <div className="w-full max-w-[400px]">
            <p className="eyebrow text-[var(--selo)]">{eyebrow}</p>
            <h1 className="headline mt-2 text-[28px] leading-tight">{title}</h1>
            <p className="mt-2 text-[13px] leading-relaxed text-[var(--v2-text-2)]">{subtitle}</p>
            <div className="mt-7">{children}</div>
            {footer ? <div className="mt-6">{footer}</div> : null}
          </div>
        </div>

        <p className="text-center text-[10px] text-[var(--v2-text-3)]">
          © {new Date().getFullYear()} Plutão OS · Ambiente criptografado em trânsito
        </p>
      </main>
    </div>
  );
}
