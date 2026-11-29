import Link from "next/link";
import { ArrowLeft, Fingerprint, HardDriveDownload, ShieldCheck, Smartphone, Zap } from "lucide-react";
import { getUpdateManifest, UpdateRelease } from "@/lib/updates/releases";
import { DownloadApkButton } from "@/components/DownloadApkButton";
import { BrandMark } from "@/components/BrandMark";
export const revalidate = 60;
function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Data não informada" : date.toLocaleDateString("pt-BR", { day: "2-digit", month: "long", year: "numeric" });
}
function ReleaseCard({ release, featured = false }: { release: UpdateRelease; featured?: boolean }) {
  return (
    <article className={`panel overflow-hidden ${featured ? "panel-glow" : ""}`}>
      {featured && <div className="h-1 bg-gradient-to-r from-[var(--selo)] via-emerald-300/70 to-transparent" />}
      <div className="space-y-5 p-5 sm:p-7">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-[var(--selo)]/25 bg-[var(--selo)]/10 text-[var(--selo)]" aria-hidden>
              <Smartphone size={19} strokeWidth={1.8} />
            </div>
            <div>
              <p className="eyebrow">{featured ? "Versão recomendada" : "Release anterior"}</p>
              <h2 className="mt-1.5 text-xl font-semibold tracking-tight text-[var(--v2-text)]">Plutão {release.versionName}</h2>
              <p className="mt-1 font-mono text-[10.5px] uppercase tracking-[0.08em] text-[var(--v2-text-3)]">build {release.versionCode} · {formatDate(release.date)}</p>
            </div>
          </div>
          <span className="badge">{formatSize(release.size)}</span>
        </div>
        <p className="whitespace-pre-line text-[13px] leading-6 text-[var(--v2-text-2)]">{release.notes || "Melhorias de estabilidade, desempenho e experiência."}</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="rounded-2xl border border-[var(--v2-line)] bg-white/[0.02] p-3.5">
            <p className="flex items-center gap-1.5 font-mono text-[9.5px] uppercase tracking-[0.14em] text-[var(--v2-text-3)]">
              <Fingerprint size={11} /> Integridade
            </p>
            <p className="mt-1.5 text-xs font-medium text-[var(--v2-text)]">SHA-256 conferível</p>
            <code className="mt-2 block break-all font-mono text-[10px] leading-4 text-[var(--v2-text-2)]">{release.sha256}</code>
          </div>
          <div className="rounded-2xl border border-[var(--v2-line)] bg-white/[0.02] p-3.5">
            <p className="flex items-center gap-1.5 font-mono text-[9.5px] uppercase tracking-[0.14em] text-[var(--v2-text-3)]">
              <ShieldCheck size={11} /> Distribuição
            </p>
            <p className="mt-1.5 text-xs font-medium text-[var(--v2-text)]">APK assinado pelo Plutão</p>
            <p className="mt-2 text-[10.5px] leading-4 text-[var(--v2-text-3)]">O Android mostrará a confirmação antes da instalação.</p>
          </div>
        </div>
        <DownloadApkButton url={`/api/updates/download/${encodeURIComponent(release.versionName)}`} />
      </div>
    </article>
  );
}
export default async function DownloadPage() {
  const manifest = await getUpdateManifest();
  return (
    <main className="relative min-h-dvh overflow-hidden bg-[var(--v2-bg)] text-[var(--v2-text)]">
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-[520px] bg-[radial-gradient(55%_100%_at_50%_0%,rgba(45,212,160,0.12),transparent_72%)]" />
      <header className="sticky top-0 z-20 border-b border-[var(--v2-line)] bg-[rgba(8,12,10,0.72)] backdrop-blur-xl">
        <div className="mx-auto flex max-w-4xl items-center justify-between px-4 py-3 sm:px-6">
          <Link href="/" className="flex items-center gap-2.5">
            <BrandMark size={26} />
            <span className="text-[14px] font-semibold tracking-tight">Plut<span className="text-[var(--selo)]">ão</span></span>
            <span className="badge ml-1 hidden sm:inline-flex">Android</span>
          </Link>
          <Link href="/" className="btn btn-ghost btn-sm">
            <ArrowLeft size={14} />
            Voltar ao app
          </Link>
        </div>
      </header>

      <div className="relative mx-auto max-w-4xl space-y-8 px-4 py-10 sm:px-6 sm:py-14">
        <header className="space-y-4">
          <p className="eyebrow flex items-center gap-2">
            <HardDriveDownload size={12} />
            Canal próprio · Android
          </p>
          <h1 className="headline max-w-2xl text-[clamp(2rem,5vw,3.2rem)]">Atualizações do Plutão</h1>
          <p className="max-w-2xl text-[13.5px] leading-6 text-[var(--v2-text-2)]">
            Baixe a versão oficial direto do release público. O download é manual e transparente:
            você confere os detalhes e o Android pede sua confirmação antes de instalar.
          </p>
          <div className="flex flex-wrap gap-2">
            <span className="chip" data-active="true"><ShieldCheck size={12} /> APK verificado</span>
            <span className="chip"><Zap size={12} /> Atualização sem loja</span>
            <span className="chip"><Smartphone size={12} /> Android 8+</span>
          </div>
        </header>

        {manifest.latest ? <ReleaseCard release={manifest.latest} featured /> : (
          <div className="panel flex flex-col items-start gap-3 p-6">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--v2-line)] bg-white/[0.03] text-[var(--v2-text-2)]">
              <HardDriveDownload size={17} />
            </span>
            <div>
              <p className="text-sm font-medium text-[var(--v2-text)]">Ainda não há uma versão publicada neste canal.</p>
              <p className="mt-1 text-xs text-[var(--v2-text-3)]">Assim que o build do GitHub Actions for anexado ao release, ele aparece aqui automaticamente.</p>
            </div>
          </div>
        )}

        {manifest.latest && (
          <section className="grid gap-3 sm:grid-cols-3" aria-label="Como atualizar">
            {["Baixe o APK", "Abra o arquivo", "Confirme no Android"].map((step, index) => (
              <div key={step} className="panel-interactive rounded-2xl border border-[var(--v2-line)] bg-white/[0.02] p-4">
                <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--selo)]">0{index + 1}</span>
                <p className="mt-2 text-[13px] font-medium text-[var(--v2-text)]">{step}</p>
                <p className="mt-1 text-[11.5px] leading-5 text-[var(--v2-text-3)]">{index === 0 ? "Use o botão da versão recomendada." : index === 1 ? "Toque na notificação ou abra Downloads." : "A atualização mantém seus dados no aparelho."}</p>
              </div>
            ))}
          </section>
        )}

        {manifest.releases.length > 1 && <section className="space-y-4"><div><p className="eyebrow">Arquivo</p><h2 className="mt-2 text-lg font-semibold">Histórico recente</h2></div>{manifest.releases.slice(1).map((release) => <ReleaseCard key={release.versionName} release={release} />)}</section>}

        <p className="border-t border-[var(--v2-line)] pt-5 text-[11.5px] leading-5 text-[var(--v2-text-3)]">Antes de instalar, confira o SHA-256 exibido. Se o valor do arquivo não corresponder, não instale e reporte a divergência.</p>
      </div>
    </main>
  );
}
