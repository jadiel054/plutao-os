"use client";

import { ConnectorsExperience } from "@/components/connectors/ConnectorsExperience";
import { CustomMcpServers } from "@/components/connectors/CustomMcpServers";

/**
 * Configurações → Conectores: a MESMA UI honesta de /conectores, com o
 * mesmo estado real. O bloco de MCP personalizado virou registro de
 * verdade na fatia 6 (antes o botão só mostrava toast e limpava o
 * formulário — nada era salvo).
 */
export function SettingsConnectorsSection({
  onNotify,
}: {
  onNotify?: (msg: string, type?: "info" | "success" | "error") => void;
}) {
  return (
    <section className="space-y-6">
      <div className="min-w-0">
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">Conectores</h2>
        <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
          Estado real de cada conector, igual ao da página Conectores. O agente só opera o que
          estiver conectado e executável — casca é nomeada como casca.
        </p>
      </div>

      <CustomMcpServers
        onNotify={onNotify ? (msg, type) => onNotify(msg, type === "warning" ? "info" : type) : undefined}
      />

      <ConnectorsExperience embedded onNotify={onNotify ? (msg, type) => onNotify(msg, type === "warning" ? "info" : type) : undefined} />
    </section>
  );
}
