"use client";

/**
 * Leitura compartilhada do gate/run vigente (Fatia D): presença do
 * avatar/sala/chat e cards leem a MESMA projeção por identidade
 * (`GET /api/computer/[conversationId]/gate?botId=`), nunca janelas
 * de eventos nem estado local do turno sozinho.
 *
 * Bateria E (restos de presença):
 * - `loaded` separa "ainda não li" de "li e não há gate": sem isso as
 *   superfícies afirmavam "pronto para trabalhar"/"desligado" com o
 *   card de login já esperando;
 * - trocar de conversa/bot zera o DTO na hora (o gate da conversa
 *   anterior não vaza para a nova);
 * - cancelar/resolver/devolver anuncia `announceGateChanged` e todas
 *   as superfícies relêem na hora — cabeçalho/selo/faixa não seguem
 *   "esperando" até o próximo poll de 4s.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { PendingGateDto } from "@/lib/chat/credentialCardView";

export const GATE_CHANGED_EVENT = "plutao:gate-changed";

export function announceGateChanged(conversationId?: string | null): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(GATE_CHANGED_EVENT, { detail: { conversationId: conversationId ?? null } })
  );
}

export function usePendingGate(
  conversationId: string | null | undefined,
  botId?: string | null,
  enabled = true
): { dto: PendingGateDto | null; loaded: boolean; refresh: () => Promise<void> } {
  const [dto, setDto] = useState<PendingGateDto | null>(null);
  const [loaded, setLoaded] = useState(false);
  const keyRef = useRef<string>("");

  const refresh = useCallback(async () => {
    if (!conversationId) return;
    const key = `${conversationId}::${botId ?? ""}`;
    try {
      const base = `/api/computer/${encodeURIComponent(conversationId)}/gate`;
      const res = await fetch(
        botId ? `${base}?botId=${encodeURIComponent(botId)}` : base,
        { cache: "no-store" }
      );
      // Resposta de uma conversa/bot já trocado não entra na tela nova.
      if (keyRef.current !== key) return;
      if (res.ok) setDto((await res.json()) as PendingGateDto);
    } catch {
      /* polling recupera */
    } finally {
      if (keyRef.current === key) setLoaded(true);
    }
  }, [conversationId, botId]);

  useEffect(() => {
    const key = `${conversationId ?? ""}::${botId ?? ""}`;
    if (keyRef.current !== key) {
      keyRef.current = key;
      setDto(null);
      setLoaded(false);
    }
    if (!enabled || !conversationId) {
      setDto(null);
      setLoaded(false);
      return;
    }
    void refresh();
    const interval = window.setInterval(() => void refresh(), 4000);
    const onGateChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ conversationId?: string | null }>).detail;
      if (!detail?.conversationId || detail.conversationId === conversationId) {
        void refresh();
      }
    };
    window.addEventListener(GATE_CHANGED_EVENT, onGateChanged);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener(GATE_CHANGED_EVENT, onGateChanged);
    };
  }, [enabled, conversationId, botId, refresh]);

  return { dto, loaded, refresh };
}
