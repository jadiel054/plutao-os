"use client";

/**
 * FLUXO DE INTERVENÇÃO HUMANA do Computador do Plutão (Parte 2 da auditoria;
 * Fatia B 2026-12-20).
 *
 * Espera/motivo/objetivo vêm do gate pendente
 * (`GET /api/computer/[conversationId]/gate`, polling 4s) — nunca da
 * janela de eventos; quem controla vem da rota do computador (lease).
 * O usuário assume mouse e teclado reais (CAS durável + fencing
 * token) e faz login DIRETO no navegador isolado — NUNCA colando
 * senha no chat; assumir NÃO apaga o gate. "Devolver controle" abre
 * diálogo com texto OPCIONAL e duas saídas explícitas: "Devolver e
 * retomar tarefa" (gateOutcome=resolved) ou "Devolver sem concluir"
 * (gateOutcome=keep — a espera/card continuam abertos).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { RealComputerView } from "@/components/RealComputerView";
import type { PendingGateDto } from "@/lib/chat/credentialCardView";
import { humanizeActivityText, loginPlatformLocative } from "@/lib/chat/humanizeActivity";
import { gatePlatformLabel } from "@/lib/computer/sessionPhase";
import { announceGateChanged } from "@/components/chat/usePendingGate";

type Props = {
  conversationId: string;
  /** Bot da conversa/selecionado — mesma resolução do card seguro. */
  preferredBotId?: string | null;
};

type ComputerStatusResponse = {
  controller?: string | null;
};

export function ComputerInterventionCard({ conversationId, preferredBotId }: Props) {
  const [controller, setController] = useState<"agent" | "human" | "unknown" | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [gateKind, setGateKind] = useState<string | null>(null);
  const [gatePlatform, setGatePlatform] = useState<string | null>(null);
  const [runStatus, setRunStatus] = useState<string | null>(null);
  const [lastGateClosed, setLastGateClosed] = useState<{ outcome: string; at: string } | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [objective, setObjective] = useState<string | null>(null);
  const [supersededObjective, setSupersededObjective] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const humanInControl = controller === "human";

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(`/api/computer/${encodeURIComponent(conversationId)}`, {
        cache: "no-store",
      });
      if (res.ok) {
        const data = (await res.json()) as ComputerStatusResponse;
        if (data.controller === "human" || data.controller === "agent" || data.controller === "unknown") {
          setController(data.controller);
        }
      }
    } catch {
      /* polling recupera */
    }
    try {
      const gateBase = `/api/computer/${encodeURIComponent(conversationId)}/gate`;
      const res = await fetch(
        preferredBotId ? `${gateBase}?botId=${encodeURIComponent(preferredBotId)}` : gateBase,
        { cache: "no-store" }
      );
      if (res.ok) {
        const data = (await res.json()) as PendingGateDto;
        setWaiting(Boolean(data.gate));
        setGateKind(data.gate?.kind ?? null);
        setGatePlatform(data.gate?.platform ?? null);
        setRunStatus(data.run?.status ?? null);
        setLastGateClosed(data.lastGateClosed ?? null);
        setReason(data.gate?.reason ? humanizeActivityText(data.gate.reason) : null);
        setObjective(data.run?.objective ? humanizeActivityText(data.run.objective) : null);
        setSupersededObjective(data.superseded?.objective ? humanizeActivityText(data.superseded.objective) : null);
      }
    } catch {
      /* polling recupera */
    }
  }, [conversationId, preferredBotId]);

  const prevConversationRef = useRef(conversationId);
  useEffect(() => {
    // Troca de conversa: espera/controle da anterior não vazam.
    if (prevConversationRef.current !== conversationId) {
      prevConversationRef.current = conversationId;
      setWaiting(false);
      setController(null);
      setDialogOpen(false);
      setFeedback(null);
      setExpanded(false);
    }
    if (!conversationId) return;
    void refresh();
    const interval = window.setInterval(() => void refresh(), 4000);
    return () => window.clearInterval(interval);
  }, [conversationId, refresh]);

  const takeover = useCallback(async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/computer/${encodeURIComponent(conversationId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "takeover", botId: preferredBotId ?? undefined }),
      });
      if (res.ok) {
        const data = (await res.json()) as { controller?: string };
        if (data.controller) setController(data.controller as "agent" | "human");
        setExpanded(true);
      } else {
        const data = (await res.json().catch(() => ({}))) as { message?: string };
        setFeedback(humanizeActivityText(data.message) || "não foi possível assumir o controle agora");
      }
    } catch {
      setFeedback("falha de rede ao assumir o controle");
    } finally {
      setBusy(false);
    }
  }, [conversationId]);

  const release = useCallback(
    async (gateOutcome: "resolved" | "keep") => {
      setBusy(true);
      setFeedback(null);
      try {
        const res = await fetch(`/api/computer/${encodeURIComponent(conversationId)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "release",
            context: note.trim() || undefined,
            gateOutcome,
            botId: preferredBotId ?? undefined,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          controller?: string;
          message?: string;
          resume?: { resumed?: boolean; reason?: string; browserNotice?: string };
        };
        if (res.ok) {
          if (data.controller) setController(data.controller as "agent" | "human");
          setDialogOpen(false);
          setNote("");
          // Volta ao Chat automaticamente: colapsa o computador no card.
          setExpanded(false);
          setFeedback(
            gateOutcome === "keep"
              ? "Controle devolvido sem concluir — a espera continua aberta e o card de login segue na conversa para você concluir ou cancelar." +
                  (data.resume?.browserNotice ? ` ${data.resume.browserNotice}` : "")
              : data.resume?.browserNotice
                ? data.resume.browserNotice
                : data.resume?.resumed
                  ? "Tarefa retomada pelo agente — você está de volta ao Chat."
                  : data.resume?.reason === "resume_scheduled"
                    ? "Controle devolvido — o agente está retomando a tarefa. Você está de volta ao Chat."
                    : "Controle devolvido — o agente retoma na próxima mensagem."
          );
          // Gate/controller são a verdade pós-devolução: resolved some
          // com a espera; keep mantém card e espera na tela.
          await refresh();
          announceGateChanged(conversationId);
        } else {
          setFeedback(humanizeActivityText(data.message) || "não foi possível devolver o controle agora");
        }
      } catch {
        setFeedback("falha de rede ao devolver o controle");
      } finally {
        setBusy(false);
      }
    },
    [conversationId, note, refresh, preferredBotId]
  );

  if (!waiting && !expanded && !humanInControl) {
    // Espera encerrada: o card some, a confirmação não some junto.
    return feedback ? (
      <p
        className="mt-2 text-xs text-[var(--text-muted)]"
        data-testid="intervention-feedback"
      >
        {humanizeActivityText(feedback)}
      </p>
    ) : null;
  }

  return (
    <div className="mt-2 rounded-xl border border-[var(--selo)]/40 bg-[var(--surface)]/70 p-3 space-y-2"
      data-testid="computer-intervention-card"
    >
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold text-[var(--selo)]">
          {gatePlatformLabel(gatePlatform)
            ? `Login ${loginPlatformLocative(gatePlatformLabel(gatePlatform))} — você pode assumir o navegador`
            : "Você pode assumir o navegador"}
        </p>
        {humanInControl ? (
          <span className="text-xs text-[var(--text-muted)]">você está no controle</span>
        ) : null}
      </div>

      {waiting && reason ? <p className="text-xs text-[var(--text-primary)]">{reason}</p> : null}
      {objective ? (
        <p className="text-xs text-[var(--text-muted)]">Tarefa em andamento: {objective}</p>
      ) : null}
      {supersededObjective ? (
        <p className="text-xs text-[var(--text-muted)]" data-testid="intervention-superseded">
          Tarefa anterior substituída por este pedido: {supersededObjective}
        </p>
      ) : null}
      {waiting && !humanInControl ? (
        <p className="text-[11px] text-[var(--text-secondary)]">
          Pause e assuma pelo botão abaixo: faça a ação necessária DIRETO no navegador
          isolado. NUNCA cole senha e nem token no chat.
        </p>
      ) : null}

      {!humanInControl ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void takeover()}
          className="min-h-11 px-3 py-1.5 rounded-lg bg-[var(--selo)] text-[var(--base)] text-xs font-semibold disabled:opacity-40"
          data-testid="intervention-takeover"
        >
          Assumir controle
        </button>
      ) : null}

      {expanded || humanInControl ? (
        <RealComputerView
          conversationId={conversationId}
          controller={humanInControl ? "human" : "agent"}
          hideReleaseControl
          hideTakeoverControl
          hideCloseControl
          gatePending={waiting}
          gateKind={gateKind}
          gatePlatform={gatePlatform}
          runStatus={runStatus}
          lastGateClosed={lastGateClosed}
          botId={preferredBotId ?? null}
        />
      ) : null}

      {humanInControl && !dialogOpen ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => setDialogOpen(true)}
          className="min-h-11 px-3 py-1.5 rounded-lg border border-[var(--border)] text-xs font-semibold disabled:opacity-40"
          data-testid="intervention-release-open"
        >
          Devolver controle
        </button>
      ) : null}

      {dialogOpen ? (
        <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)]/80 p-2.5 space-y-2" data-testid="intervention-dialog">
          <p className="text-[11px] text-[var(--text-secondary)]">
            O que você fez / o que o agente precisa saber? (opcional)
          </p>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            maxLength={2000}
            placeholder="Ex.: fiz o login com minha conta — siga a partir da tela inicial da plataforma."
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2 text-xs text-[var(--text-primary)] outline-none"
            data-testid="intervention-note"
          />
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => void release("resolved")}
              className="min-h-11 px-3 py-1.5 rounded-lg bg-[var(--selo)] text-[var(--base)] text-xs font-semibold disabled:opacity-40"
              data-testid="intervention-release-confirm"
            >
              Devolver e retomar tarefa
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void release("keep")}
              className="min-h-11 px-3 py-1.5 rounded-lg border border-[var(--border)] text-xs font-semibold disabled:opacity-40"
              data-testid="intervention-release-keep"
            >
              Devolver sem concluir
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setDialogOpen(false)}
              className="min-h-11 px-3 py-1.5 rounded-lg border border-[var(--border)] text-xs font-semibold disabled:opacity-40"
            >
              Cancelar
            </button>
          </div>
          <p className="text-[10px] text-[var(--text-muted)]">
            Sem concluir, a espera continua aberta: o card de login segue na conversa.
          </p>
        </div>
      ) : null}

      {feedback ? (
        <p className="text-xs text-[var(--text-muted)]" data-testid="intervention-feedback">
          {humanizeActivityText(feedback)}
        </p>
      ) : null}
    </div>
  );
}
