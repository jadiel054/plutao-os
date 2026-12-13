"use client";

/**
 * Caixa de aprovações do espaço do Bot Loja (F2).
 *
 * Lê GET /api/gates (gates pendentes do usuário) ao montar e a cada 15s.
 * Havendo gates, mostra "Aprovações pendentes (N)" com um WriteGateCard
 * por gate — o card faz o POST da decisão sozinho e avisa via
 * onResolved, que recarrega a lista. Sem gates, não renderiza nada.
 * Erro de leitura vira um aviso discreto de uma linha, sem travar a tela.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { WriteGateCard } from "@/components/WriteGateCard";
import {
  parseWriteGateDetail,
  type WriteGateDetail,
} from "@/lib/connectors/gateDetailView";

type PendingGate = {
  id: string;
  provider: string;
  capability: string;
  target: string;
  summary: string;
  contentPreview: string | null;
  status: string;
  missionId: string | null;
  createdAt: string;
  expiresAt: string | null;
  detail: WriteGateDetail | null;
};

export function ApprovalsInbox() {
  const [gates, setGates] = useState<PendingGate[]>([]);
  const [loadError, setLoadError] = useState(false);
  const mountedRef = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/gates", { cache: "no-store" });
      const body = (await res.json().catch(() => null)) as {
        gates?: PendingGate[];
      } | null;
      if (!mountedRef.current) return;
      if (!res.ok || !body || !Array.isArray(body.gates)) {
        setLoadError(true);
        return;
      }
      setLoadError(false);
      setGates(
        body.gates.map((gate) => ({
          ...gate,
          detail: parseWriteGateDetail(
            (gate as { detail?: unknown }).detail
          ),
        }))
      );
    } catch {
      if (mountedRef.current) setLoadError(true);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void refresh();
    const id = setInterval(() => void refresh(), 15_000);
    return () => {
      mountedRef.current = false;
      clearInterval(id);
    };
  }, [refresh]);

  const handleResolved = useCallback(
    (gateId: string, status: string) => {
      if (status !== "failed") {
        // Sai da caixa na hora; o reload confirma com o servidor. Se a
        // decisão falhar depois (onResolved "failed"), o reload traz o
        // gate de volta para nova tentativa.
        setGates((current) => current.filter((gate) => gate.id !== gateId));
      }
      void refresh();
    },
    [refresh]
  );

  if (gates.length === 0) {
    if (!loadError) return null;
    return (
      <p className="text-xs text-[var(--text-muted)]" role="status">
        Não foi possível verificar aprovações pendentes agora.
      </p>
    );
  }

  return (
    <section
      id="approvals-inbox"
      aria-label="Aprovações pendentes"
      className="rounded-2xl border border-[var(--warning)] bg-[var(--surface)] p-4 space-y-3 sm:p-5"
    >
      <h2 className="text-sm font-semibold text-[var(--warning)]">
        Aprovações pendentes ({gates.length})
      </h2>
      <div className="space-y-3">
        {gates.map((gate) => (
          <WriteGateCard
            key={gate.id}
            gateId={gate.id}
            provider={gate.provider}
            capability={gate.capability}
            target={gate.target}
            summary={gate.summary}
            contentPreview={gate.contentPreview}
            expiresAt={gate.expiresAt}
            detail={gate.detail}
            onResolved={(result) => handleResolved(gate.id, result.status)}
          />
        ))}
      </div>
    </section>
  );
}
