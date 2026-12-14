"use client";

/**
 * Caixa de aprovações do espaço do Bot Loja (F2).
 *
 * Lê GET /api/gates (gates pendentes do usuário) ao montar e a cada 15s.
 * Padrão Muse (Jadiel, 2026-12-14): a barra "Uma tarefa precisa de
 * análise" é a única entrada — nenhum card fica solto na tela; o card
 * detalhado só aparece depois do Analisar, na folha de revisão, um
 * gate por vez. A barra do chat do bot abre a mesma folha via evento
 * (OPEN_APPROVAL_REVIEW_EVENT); na aba Chat a barra daqui se esconde
 * (`hideBar`) para não duplicar a entrada acima do campo de mensagem.
 * Sem gates, não renderiza nada. Erro de leitura vira um aviso
 * discreto de uma linha, sem travar a tela.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { PendingApprovalBar } from "@/components/PendingApprovalBar";
import {
  ApprovalReviewSheet,
  OPEN_APPROVAL_REVIEW_EVENT,
  useApprovalReview,
  type GateResolution,
} from "@/components/ApprovalReview";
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

export function ApprovalsInbox({ hideBar = false }: { hideBar?: boolean }) {
  const [gates, setGates] = useState<PendingGate[]>([]);
  const [loadError, setLoadError] = useState(false);
  const mountedRef = useRef(true);
  const gatesRef = useRef<PendingGate[]>([]);
  const review = useApprovalReview(gates);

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
      const parsed = body.gates.map((gate) => ({
        ...gate,
        detail: parseWriteGateDetail((gate as { detail?: unknown }).detail),
      }));
      gatesRef.current = parsed;
      setGates(parsed);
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

  // A barra acima do campo do chat do bot abre esta mesma folha.
  const openReview = review.open;
  useEffect(() => {
    const onOpen = () => {
      // Recarrega antes de abrir para a folha nascer com o gate real;
      // gatesRef evita abrir com a lista velha do fechamento.
      void refresh().then(() => {
        const first = gatesRef.current[0];
        if (first) openReview(first.id);
      });
    };
    window.addEventListener(OPEN_APPROVAL_REVIEW_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_APPROVAL_REVIEW_EVENT, onOpen);
  }, [openReview, refresh]);

  const handleResolved = useCallback(
    (gate: PendingGate, result: GateResolution) => {
      // "approved" é só o início da execução no servidor: a folha fica
      // aberta mostrando "Executando…" até a decisão terminal chegar.
      if (result.status === "approved") return;
      if (result.status === "failed") {
        // Folha continua aberta com o erro no card para nova tentativa;
        // o reload confirma o estado real do gate.
        void refresh();
        return;
      }
      // Terminal (executado/recusado): sai da lista, avança para o
      // próximo pendente ou fecha; o reload confirma com o servidor.
      review.advanceAfter(gate.id);
      gatesRef.current = gatesRef.current.filter((item) => item.id !== gate.id);
      setGates((current) => current.filter((item) => item.id !== gate.id));
      void refresh();
    },
    [refresh, review]
  );

  if (gates.length === 0 && !review.reviewGate) {
    if (!loadError) return null;
    return (
      <p className="text-xs text-[var(--text-muted)]" role="status">
        Não foi possível verificar aprovações pendentes agora.
      </p>
    );
  }

  return (
    <section id="approvals-inbox" aria-label="Aprovações pendentes">
      {!hideBar ? (
        <PendingApprovalBar count={gates.length} onAnalyze={() => review.open()} />
      ) : null}
      <ApprovalReviewSheet
        gate={review.reviewGate}
        position={review.position}
        total={review.total}
        onClose={review.close}
        onResolved={(gate, result) =>
          handleResolved(gate as PendingGate, result)
        }
      />
    </section>
  );
}
