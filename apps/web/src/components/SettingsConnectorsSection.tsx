"use client";

import Link from "next/link";
import { CONNECTORS_HREF } from "@/lib/connectors/surface";

/**
 * Configurações → Conectores: ponteiro, não cópia.
 *
 * A lista e o estado real moram na página Conectores
 * (`ConnectorsExperience`, a única superfície). Esta aba não busca
 * `/api/connectors` nem embute a lista — só leva para lá, para nunca
 * existirem duas verdades sobre o mesmo conector. Links antigos
 * `?tab=conectores` continuam caindo aqui e seguindo pelo botão.
 *
 * Três superfícies: no app/APK e no navegador mobile o botão ocupa a
 * largura toda (toque ≥44px, sem depender de hover); no desktop ele
 * encolhe para o conteúdo. Nada estoura em 320px.
 */
export function SettingsConnectorsSection() {
  return (
    <section className="min-w-0 space-y-4">
      <div className="min-w-0">
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">Conectores</h2>
        <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
          Contas conectadas, permissões, teste de conexão e servidores MCP personalizados ficam
          na página Conectores. O agente só opera o que estiver conectado e executável lá —
          casca é nomeada como casca.
        </p>
      </div>

      <Link
        href={CONNECTORS_HREF}
        className="plutao-press flex min-h-11 w-full items-center justify-center gap-2 rounded-2xl bg-[var(--selo)] px-4 text-sm font-semibold text-[var(--base)] motion-reduce:transition-none sm:inline-flex sm:w-auto"
      >
        Abrir Conectores
        <span aria-hidden>→</span>
      </Link>
    </section>
  );
}
