"use client";

import { useCallback, useEffect, useState } from "react";
import { SettingsAutonomySection } from "@/components/SettingsAutonomySection";
import { providerDisplayName } from "@/lib/chat/toolLogos";
import { humanizeActivityText, humanizeStateLabel, humanizeToolName } from "@/lib/chat/humanizeActivity";

type Props = {
  onNotify: (message: string, type?: "success" | "info" | "warning" | "error", title?: string) => void;
};

type PendingGate = {
  id: string;
  provider: string;
  capability: string;
  summary?: string | null;
  status: string;
  createdAt?: string | null;
};

/**
 * Comportamento = modo de autonomia (fonte única: `SettingsAutonomySection`,
 * que já grava `autonomyMode` em /api/user/preferences) + leitura REAL das
 * confirmações pendentes do usuário.
 */
export function BehaviorPersonalization({ onNotify }: Props) {
  const [gates, setGates] = useState<PendingGate[] | null>(null);

  const loadGates = useCallback(async () => {
    try {
      const res = await fetch("/api/gates", { cache: "no-store" });
      if (!res.ok) {
        setGates(null);
        return;
      }
      const data = (await res.json()) as { gates?: PendingGate[] };
      setGates(Array.isArray(data.gates) ? data.gates : []);
    } catch {
      setGates(null);
    }
  }, []);

  useEffect(() => {
    void loadGates();
  }, [loadGates]);

  return (
    <div className="space-y-6">
      <SettingsAutonomySection onNotify={onNotify} />

      <section className="space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-3">
          <div>
            <h2 className="text-base font-semibold">Confirmações pendentes</h2>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              Escritas externas aguardando aprovação humana. Elas são resolvidas no card da conversa de origem.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadGates()}
            className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--text-secondary)]"
          >
            Atualizar
          </button>
        </div>

        {gates === null ? (
          <p className="text-xs text-[var(--text-muted)]">Não foi possível consultar as confirmações pendentes agora.</p>
        ) : gates.length === 0 ? (
          <p className="text-xs text-[var(--text-muted)]">Nenhuma confirmação pendente.</p>
        ) : (
          <ul className="space-y-2">
            {gates.slice(0, 8).map((gate) => (
              <li key={gate.id} className="rounded-xl border border-[var(--border)] bg-[var(--base)] px-4 py-3">
                <p className="text-xs font-mono text-[var(--text-muted)]">
                  {providerDisplayName(gate.provider)} · {humanizeToolName(gate.capability)} · {humanizeStateLabel(gate.status)}
                </p>
                {gate.summary ? (
                  <p className="mt-1 text-sm text-[var(--text-primary)]">{humanizeActivityText(gate.summary)}</p>
                ) : null}
              </li>
            ))}
          </ul>
        )}

        <p className="text-[10px] text-[var(--text-muted)]">
          A autonomia nunca desliga a lista de risco: apagar, SQL livre e deploys de produção continuam exigindo
          confirmação explícita, independentemente do modo.
        </p>
      </section>
    </div>
  );
}
