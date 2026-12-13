"use client";

import { useEffect, useRef, useState } from "react";
import { ConnectorsExperience } from "@/components/connectors/ConnectorsExperience";

/**
 * Configurações → Conectores (fatia 5): a MESMA UI honesta de /conectores,
 * com o mesmo estado real — acabou a segunda verdade. O bloco de MCP
 * personalizado é intocado nesta fatia (runtime MCP é a fatia 6).
 */
export function SettingsConnectorsSection({
  onNotify,
}: {
  onNotify?: (msg: string, type?: "info" | "success" | "error") => void;
}) {
  const onNotifyRef = useRef(onNotify);
  useEffect(() => {
    onNotifyRef.current = onNotify;
  });
  const [customOpen, setCustomOpen] = useState(false);
  const [customName, setCustomName] = useState("");
  const [customUrl, setCustomUrl] = useState("");

  return (
    <section className="space-y-6">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">Conectores</h2>
          <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
            Estado real de cada conector, igual ao da página Conectores. O agente só opera o que
            estiver conectado e executável — casca é nomeada como casca.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setCustomOpen((v) => !v)}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] text-lg text-[var(--selo)]"
          aria-label="Adicionar conector customizado"
        >
          +
        </button>
      </div>

      {customOpen ? (
        <div className="rounded-2xl border border-dashed border-[var(--border)] p-4 space-y-3 bg-[var(--surface)]">
          <p className="text-xs font-semibold text-[var(--text-primary)]">Registrar Servidor MCP Personalizado</p>
          <input
            value={customName}
            onChange={(e) => setCustomName(e.target.value)}
            placeholder="Nome (ex: Servidor MCP Interno)"
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-base text-[var(--text-primary)]"
          />
          <input
            value={customUrl}
            onChange={(e) => setCustomUrl(e.target.value)}
            placeholder="https://mcp.exemplo.com"
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-base font-mono text-[var(--text-primary)]"
          />
          <div className="flex gap-2">
            <button
              type="button"
              className="min-h-11 px-3 rounded-xl bg-[var(--selo)] text-[var(--base)] text-xs font-semibold"
              onClick={() => {
                if (!customName.trim() || !customUrl.trim()) {
                  onNotifyRef.current?.("Nome e URL obrigatórios", "error");
                  return;
                }
                onNotifyRef.current?.(`Registrado: ${customName.trim()} (runtime MCP na próxima fatia)`, "info");
                setCustomOpen(false);
                setCustomName("");
                setCustomUrl("");
              }}
            >
              Registrar
            </button>
            <button
              type="button"
              onClick={() => setCustomOpen(false)}
              className="min-h-11 px-3 rounded-xl border border-[var(--border)] text-xs"
            >
              Cancelar
            </button>
          </div>
        </div>
      ) : null}

      <ConnectorsExperience embedded onNotify={onNotify ? (msg, type) => onNotify(msg, type === "warning" ? "info" : type) : undefined} />
    </section>
  );
}
