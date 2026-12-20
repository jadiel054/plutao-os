"use client";

/**
 * Leitura compartilhada do gate/run vigente (Fatia D): presença do
 * avatar/sala/chat e cards leem a MESMA projeção por identidade
 * (`GET /api/computer/[conversationId]/gate?botId=`), nunca janelas
 * de eventos nem estado local do turno sozinho.
 */
import { useCallback, useEffect, useState } from "react";
import type { PendingGateDto } from "@/lib/chat/credentialCardView";

export function usePendingGate(
  conversationId: string | null | undefined,
  botId?: string | null,
  enabled = true
): { dto: PendingGateDto | null; refresh: () => Promise<void> } {
  const [dto, setDto] = useState<PendingGateDto | null>(null);

  const refresh = useCallback(async () => {
    if (!conversationId) return;
    try {
      const base = `/api/computer/${encodeURIComponent(conversationId)}/gate`;
      const res = await fetch(
        botId ? `${base}?botId=${encodeURIComponent(botId)}` : base,
        { cache: "no-store" }
      );
      if (res.ok) setDto((await res.json()) as PendingGateDto);
    } catch {
      /* polling recupera */
    }
  }, [conversationId, botId]);

  useEffect(() => {
    if (!enabled || !conversationId) {
      setDto(null);
      return;
    }
    void refresh();
    const interval = window.setInterval(() => void refresh(), 4000);
    return () => window.clearInterval(interval);
  }, [enabled, conversationId, refresh]);

  return { dto, refresh };
}
