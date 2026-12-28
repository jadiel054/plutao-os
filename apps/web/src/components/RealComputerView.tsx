"use client";

/**
 * Fase 3 — NAVEGADOR REAL do Computador do Plutão dentro do Chat.
 *
 * Tela REAL do Chromium da sessão (SSE autenticado com frames de screencast
 * CDP) + mouse/teclado humanos REAIS (enviados ao Chromium da sessão pela
 * API do Plutão). Nada de token/endpoints do provedor: tudo via proxy.
 *
 * O preview de sandbox é OUTRO componente (srcDoc do HTML da conversa),
 * sempre rotulado "preview do app" — nunca é apresentado como computador
 * real. Ações críticas (encerrar) exigem confirmação.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { sendComputerInputDetailed } from "@/lib/computer/client";
import { InteractiveBrowserScreen } from "@/components/computer/InteractiveBrowserScreen";
import { deriveComputerPresence, formatRemaining, plainComputerError } from "@/lib/computer/sessionPhase";
import { announceGateChanged } from "@/components/chat/usePendingGate";

export type ComputerViewStatus =
  | "offline"
  | "creating"
  | "ready"
  | "reconnecting"
  | "expired"
  | "closed"
  | "error";

/** Sem quadro neste prazo, reconecta sozinho (até 3x) antes de pedir clique. */
const FRAME_RETRY_MS = 8_000;

type Props = {
  conversationId: string;
  controller: "agent" | "human";
  /**
   * Estado já conhecido pelo card que contém esta view (mesma fonte:
   * GET /session). Sem ele, o interior nascia "offline" e mostrava
   * DESLIGADO + botão Ligar enquanto o card dizia AO VIVO (reteste
   * #306) até o próprio poll responder — ou para sempre, se falhasse.
   */
  knownStatus?: string | null;
  /**
   * Fatia D: quando o card pai já oferece a devolução com diálogo
   * (intervenção), o quadro não duplica o botão de devolver.
   */
  hideReleaseControl?: boolean;
  /** Pai já oferece assumir (intervenção/painel): quadro só mostra a tela. */
  hideTakeoverControl?: boolean;
  /** Pai já oferece encerrar sessão (sala): um Encerrar por superfície. */
  hideCloseControl?: boolean;
  /** Gate de login pendente: devolver direto MANTÉM a espera (keep). */
  gatePending?: boolean;
  gateKind?: string | null;
  gatePlatform?: string | null;
  runStatus?: string | null;
  lastGateClosed?: { outcome: string; at: string } | null;
  /** Bot dono do run (devolução resolve o gate por identidade). */
  botId?: string | null;
};

export function RealComputerView({ conversationId, controller, knownStatus, hideReleaseControl, hideTakeoverControl, hideCloseControl, gatePending, gateKind, gatePlatform, runStatus, lastGateClosed, botId }: Props) {
  const [status, setStatus] = useState<ComputerViewStatus>("offline");
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [frameSrc, setFrameSrc] = useState<string>("");
  const [frameAt, setFrameAt] = useState<number | null>(null);
  const [currentUrl, setCurrentUrl] = useState<string | null>(null);
  /** Vida restante do lease da SESSÃO (Free: máx. 2 min por conexão). */
  const [leaseExpiresAt, setLeaseExpiresAt] = useState<number | null>(null);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  /** Control plane degradado (tabela computer_sessions ainda não aplicada). */
  const [persistDegraded, setPersistDegraded] = useState(false);
  /** Canal vivo do Chromium em outra instância (aguardando lease expirar). */
  const [channelBusy, setChannelBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [frameTimedOut, setFrameTimedOut] = useState(false);
  const [confirmingClose, setConfirmingClose] = useState(false);
  /** Sessão genérica viva em outra conversa (vaga única ocupada). */
  const [elsewhere, setElsewhere] = useState<{
    conversationId: string | null;
    blockedBy: "other_user" | "human" | "active" | null;
    canTransfer: boolean;
  } | null>(null);
  const [confirmingTransfer, setConfirmingTransfer] = useState(false);
  // Controle local após assumir/devolver aqui (a fonte durável confirma
  // no próximo poll do pai; sem isto a tela ficava só leitura na sala).
  const [localController, setLocalController] = useState<"agent" | "human" | null>(null);
  const [controlBusy, setControlBusy] = useState(false);
  useEffect(() => {
    setLocalController(null);
  }, [controller, conversationId]);
  const changeControl = useCallback(
    async (action: "takeover" | "release") => {
      if (controlBusy) return;
      setControlBusy(true);
      setError(null);
      try {
        const res = await fetch(`/api/computer/${encodeURIComponent(conversationId)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // Devolver direto do quadro com login pendente mantém a
          // espera aberta (keep) — semântica nomeada no botão.
          body: JSON.stringify(
            action === "release" && gatePending
              ? { action, gateOutcome: "keep", botId: botId ?? undefined }
              : { action, botId: botId ?? undefined }
          ),
        });
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
          throw new Error(data.message ?? data.error ?? "Não foi possível mudar o controle.");
        }
        setLocalController(action === "takeover" ? "human" : "agent");
        announceGateChanged(conversationId);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Não foi possível mudar o controle.");
      } finally {
        setControlBusy(false);
      }
    },
    [controlBusy, conversationId, gatePending, botId]
  );
  const esRef = useRef<EventSource | null>(null);
  const statusRef = useRef<ComputerViewStatus>("offline");
  const retryTimerRef = useRef<number | null>(null);
  const frameSrcRef = useRef("");
  const leaseRef = useRef<number | null>(null);
  const frameRetriesRef = useRef(0);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  const stopStream = useCallback(() => {
    esRef.current?.close();
    esRef.current = null;
  }, []);

  const startStream = useCallback(
    (id: string) => {
      stopStream();
      const es = new EventSource(
        `/api/computer/${encodeURIComponent(id)}/screen/stream`
      );
      esRef.current = es;
      es.addEventListener("frame", (msg) => {
        try {
          const data = JSON.parse((msg as MessageEvent).data) as { data?: string };
          if (data?.data) {
            frameSrcRef.current = `data:image/jpeg;base64,${data.data}`;
            frameRetriesRef.current = 0;
            setFrameSrc(frameSrcRef.current);
            setFrameAt(Date.now());
            setError(null);
            setFrameTimedOut(false);
            setChannelBusy(false);
          }
        } catch {
          /* ignore frame corrompido */
        }
      });
      es.addEventListener("status", (msg) => {
        try {
          const data = JSON.parse((msg as MessageEvent).data) as {
            status?: ComputerViewStatus;
            controller?: "agent" | "human";
            error?: string | null;
            leaseExpiresAt?: number | null;
          };
          if (data?.status) {
            statusRef.current = data.status;
            setStatus(data.status);
          }
          // Controller do servidor manda: assumir/devolver em outra tela
          // (workspace/chat) reflete aqui sem esperar o poll do pai.
          if (data?.controller) setLocalController(data.controller);
          if (data?.error !== undefined) setError(data.error);
          if (data?.leaseExpiresAt !== undefined) {
            // Tempo restante nunca pula para cima na mesma sessão.
            const next = data.leaseExpiresAt ?? null;
            leaseRef.current =
              next !== null && leaseRef.current !== null
                ? Math.min(leaseRef.current, next)
                : next;
            setLeaseExpiresAt(leaseRef.current);
          }
        } catch {
          /* ignore */
        }
      });
      es.addEventListener("bye", () => {
        es.close();
        if (esRef.current === es) esRef.current = null;
        // Canal assumido por outra instância ou teto do stream: reanexa
        // sozinho enquanto a sessão estiver viva (o quadro volta sem
        // clique). Sessão encerrada/expirada não tenta de novo.
        if (
          statusRef.current === "ready" ||
          statusRef.current === "creating" ||
          statusRef.current === "reconnecting"
        ) {
          if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current);
          retryTimerRef.current = window.setTimeout(() => {
            if (
              statusRef.current === "ready" ||
              statusRef.current === "creating" ||
              statusRef.current === "reconnecting"
            ) {
              startStream(id);
            }
          }, 1_500);
        }
      });
      es.addEventListener("error", () => {
        es.close();
        if (esRef.current === es) esRef.current = null;
        // 409 = canal ainda na instância que ligou o computador: ela não
        // tem espectador e o lease dela expira em segundos — tentar de
        // novo sozinho, sem o usuário precisar clicar. Era aqui que o
        // quadro morria: um erro e nunca mais tentava.
        if (
          statusRef.current === "ready" ||
          statusRef.current === "creating" ||
          statusRef.current === "reconnecting"
        ) {
          // Com quadro na tela, "outra janela" é ruído contraditório.
          setChannelBusy(!frameSrcRef.current);
          if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current);
          retryTimerRef.current = window.setTimeout(() => {
            if (
              statusRef.current === "ready" ||
              statusRef.current === "creating" ||
              statusRef.current === "reconnecting"
            ) {
              startStream(id);
            }
          }, 3_000);
        }
      });
    },
    [stopStream]
  );

  const loadStatus = useCallback(async (id: string) => {
    try {
      const res = await fetch(`/api/computer/${encodeURIComponent(id)}/session`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        controller?: "agent" | "human";
        session?: {
          status?: ComputerViewStatus;
          controller?: "agent" | "human";
          error?: string | null;
          unitsUsed?: number;
          activeElsewhere?: boolean;
          elsewhere?: {
            conversationId: string | null;
            blockedBy: "other_user" | "human" | "active" | null;
            canTransfer: boolean;
          } | null;
          leaseExpiresAt?: number | null;
          channelOwner?: string | null;
          pageUrl?: string | null;
          persist?: { mode?: string; degraded?: boolean };
        };
      };
      if (data.session?.status) {
        // statusRef sincronizado na hora: o retry do stream lia o valor
        // inicial "offline" e nunca tentava de novo (quadro morto na sala).
        statusRef.current = data.session.status;
        setStatus(data.session.status);
      }
      if (data.session?.pageUrl !== undefined) setCurrentUrl(data.session.pageUrl);
      const serverController = data.controller ?? data.session?.controller;
      if (serverController) setLocalController(serverController);
      setLoaded(true);
      // Encerrada fora daqui: quadro velho sai junto.
      if (
        data.session?.status &&
        data.session.status !== "ready" &&
        data.session.status !== "creating" &&
        data.session.status !== "reconnecting"
      ) {
        stopStream();
        frameSrcRef.current = "";
        setFrameSrc("");
      }
      setError(data.session?.error ?? null);
      if (data.session?.leaseExpiresAt !== undefined) {
        const next = data.session.leaseExpiresAt ?? null;
        leaseRef.current =
          next !== null && leaseRef.current !== null ? Math.min(leaseRef.current, next) : next;
        setLeaseExpiresAt(leaseRef.current);
      }
      setPersistDegraded(Boolean(data.session?.persist?.degraded));
      setElsewhere(data.session?.elsewhere ?? null);
      // Com quadro na tela, "outra janela" é ruído contraditório.
      setChannelBusy(data.session?.channelOwner === "elsewhere" && !frameSrcRef.current);
      if (
        (data.session?.status === "ready" || data.session?.status === "creating") &&
        !esRef.current
      ) {
        startStream(id);
      }
    } catch {
      /* ignore */
    }
  }, [startStream, stopStream]);

  const startSession = useCallback(
    async (action?: "close_previous_and_start") => {
      setBusy(true);
      setError(null);
      setConfirmingTransfer(false);
      try {
        const res = await fetch(`/api/computer/${encodeURIComponent(conversationId)}/session`, {
          method: "POST",
          ...(action
            ? {
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ action }),
              }
            : {}),
        });
        const data = (await res.json()) as {
          session?: {
            status?: ComputerViewStatus;
            error?: string | null;
            elsewhere?: typeof elsewhere;
          };
          elsewhere?: typeof elsewhere;
          message?: string;
          error?: string;
        };
        if (!res.ok) {
          // 409 com ação disponível não é "erro" mudo: o painel mostra
          // onde o computador está e o botão de encerrar e ligar aqui.
          setElsewhere(data.elsewhere ?? data.session?.elsewhere ?? null);
          setStatus(data.elsewhere || data.session?.elsewhere ? "offline" : "error");
          setError(data.message || data.error || "não foi possível conectar ao navegador remoto");
          return;
        }
        setElsewhere(null);
        statusRef.current = data.session?.status ?? "creating";
        setStatus(statusRef.current);
        startStream(conversationId);
      } catch {
        setStatus("error");
        setError("falha de rede ao criar a sessão");
      } finally {
        setBusy(false);
      }
    },
    [conversationId, startStream]
  );

  const closeSession = useCallback(async () => {
    setConfirmingClose(false);
    setBusy(true);
    try {
      stopStream();
      const res = await fetch(`/api/computer/${encodeURIComponent(conversationId)}/session`, {
        method: "DELETE",
      });
      // 404 = já estava encerrada: estado limpo do mesmo jeito.
      if (!res.ok && res.status !== 404) {
        const data = (await res.json().catch(() => ({}))) as { message?: string };
        setError(plainComputerError(data.message) ?? "Não consegui encerrar a sessão. Tente de novo.");
        return;
      }
      setStatus("closed");
      frameSrcRef.current = "";
      leaseRef.current = null;
      setFrameSrc("");
      setFrameTimedOut(false);
    } catch {
      setError("falha de rede ao encerrar");
    } finally {
      setBusy(false);
    }
  }, [conversationId, stopStream]);

  const reconnectSession = useCallback(async () => {
    setBusy(true);
    try {
      stopStream();
      await fetch(`/api/computer/${encodeURIComponent(conversationId)}/session`, { method: "DELETE" });
      await startSession();
    } finally {
      setBusy(false);
    }
  }, [conversationId, startSession, stopStream]);

  useEffect(() => {
    if (!conversationId) return;
    void loadStatus(conversationId);
    const interval = window.setInterval(() => void loadStatus(conversationId), 5000);
    const tick = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => {
      window.clearInterval(interval);
      window.clearInterval(tick);
      if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current);
      stopStream();
    };
  }, [conversationId, loadStatus, stopStream]);

  // Quadro que não chega vira erro nomeado com nova tentativa — nunca
  // espera infinita em silêncio.
  useEffect(() => {
    if ((status !== "ready" && status !== "creating") || frameSrc) return;
    const id = window.setTimeout(() => {
      if (frameRetriesRef.current < 3) {
        frameRetriesRef.current += 1;
        startStream(conversationId);
        void loadStatus(conversationId);
      } else {
        setFrameTimedOut(true);
      }
    }, FRAME_RETRY_MS);
    return () => window.clearTimeout(id);
  }, [status, frameSrc, conversationId, startStream, loadStatus]);

  const retryFrame = useCallback(() => {
    frameRetriesRef.current = 0;
    setFrameTimedOut(false);
    setError(null);
    startStream(conversationId);
    void loadStatus(conversationId);
  }, [conversationId, loadStatus, startStream]);

  const humanControlled = (localController ?? controller) === "human";
  // Uma fonte só na tela: se o card já sabe que a sessão está viva, o
  // interior não diz "desligado" esperando o próprio poll (nem mostra
  // Ligar). Antes da primeira leitura, "verificando…" — nunca desligado.
  const knownLive =
    knownStatus === "ready" || knownStatus === "creating" || knownStatus === "reconnecting";
  // Quadro recente é prova de vida: poll offline não vira DESLIGADO falso
  // com a tela viva chegando (bateria 3).
  const frameRecent = Boolean(frameSrc && frameAt && nowTick - frameAt < 8000);
  const displayStatus: ComputerViewStatus =
    frameRecent && (status === "offline" || status === "error")
      ? "ready"
      : knownLive && (status === "offline" || status === "error")
        ? (knownStatus as ComputerViewStatus)
        : status;
  const active = displayStatus === "ready";
  // Fase 4 (honestidade do Free): contagem regressiva quando o limite chega.
  const leaseMsLeft = active && leaseExpiresAt !== null ? Math.max(0, leaseExpiresAt - nowTick) : null;
  const leaseNearLimit = leaseMsLeft !== null && leaseMsLeft < 30_000;
  const presence = deriveComputerPresence({
    status: displayStatus,
    controller: humanControlled ? "human" : "agent",
    frameAt,
    now: nowTick,
    gatePending: Boolean(gatePending),
    waitingLogin: Boolean(gatePending),
    gateKind: gateKind ?? null,
    gatePlatform: gatePlatform ?? null,
    runStatus: runStatus ?? null,
    lastGateClosed: lastGateClosed ?? null,
  });
  const browserStateLostHint =
    status === "reconnecting" || status === "expired"
      ? "Reconectar abre um navegador novo — páginas abertas e logins da sessão anterior não são preservados."
      : null;

  return (
    <div className="rounded-xl border border-[var(--border)]/80 bg-[var(--base)]/40 p-2.5 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] font-medium uppercase tracking-wide text-[var(--text-muted)]">
          Tela do computador · {!loaded && !knownLive && !presence.waitingLogin ? "verificando…" : presence.waitingLogin ? presence.label : elsewhere && !active ? "aberto em outra conversa" : `${presence.computerLabel} · ${presence.controllerLabel}`}
        </p>
        {leaseMsLeft !== null && active ? (
          <span className="text-[11px] text-[var(--text-muted)]">
            tempo restante: {formatRemaining(leaseMsLeft)}
          </span>
        ) : null}
      </div>

      <p className="text-[11px] text-[var(--text-muted)]">
        Quadro real do navegador do bot, atualizado a cada 2 segundos — mais rápido quando a página muda.
      </p>

      {persistDegraded ? (
        <p className="text-[11px] text-[var(--text-muted)]">
          Sincronização do estado reduzida no momento — a tela pode demorar a refletir mudanças.
        </p>
      ) : null}
      {channelBusy ? (
        <p className="text-[11px] text-[var(--text-muted)]">
          A tela está se reconectando aqui — aguarde alguns segundos que ela volta sozinha.
        </p>
      ) : null}
      {leaseNearLimit && leaseMsLeft !== null ? (
        <p className="text-[11px] text-[var(--danger, #b91c1c)]">
          A sessão encerra em {formatRemaining(leaseMsLeft)} pelo tempo limite.
        </p>
      ) : null}
      {browserStateLostHint ? (
        <p className="text-[11px] text-[var(--text-muted)]">{browserStateLostHint}</p>
      ) : null}

      {elsewhere && !active ? (
        <p className="text-[11px] text-[var(--text-muted)]">
          {elsewhere.blockedBy === "human"
            ? "O computador está aberto em outra conversa sob o seu controle. Devolva o controle ou encerre lá para ligar aqui — eu não encerro sem você."
            : elsewhere.blockedBy === "other_user"
              ? "O computador está ocupado por outra sessão agora. Tente de novo em instantes."
              : "O computador está aberto em outra conversa. Você pode encerrar a anterior e ligar aqui — páginas e logins da sessão anterior não são preservados."}
        </p>
      ) : null}

      {error && !frameSrc && !knownLive && !elsewhere ? (
        <p className="text-[11px] text-[var(--danger, #b91c1c)]">
          {plainComputerError(error) ?? error}
        </p>
      ) : null}

      {active && frameSrc ? (
        <InteractiveBrowserScreen
          frameSrc={frameSrc}
          interactive={humanControlled}
          height={280}
          alt="Tela real do navegador da sessão"
          currentUrl={currentUrl}
          onTakeover={
            !humanControlled && !hideTakeoverControl
              ? () => void changeControl("takeover")
              : undefined
          }
          onInput={(payload) => sendComputerInputDetailed(conversationId, payload)}
        />
      ) : displayStatus === "reconnecting" ? (
        <p className="text-[11px] text-[var(--text-muted)] py-8 text-center">
          Reconectando ao navegador…
        </p>
      ) : displayStatus === "ready" || displayStatus === "creating" ? (
        <div className="flex flex-col items-center gap-3 py-8 text-center">
          <p className="text-[11px] text-[var(--text-muted)]">
            {frameTimedOut
              ? "A tela não chegou. O computador pode ter travado ao ligar."
              : "Ligando o computador e trazendo a tela…"}
          </p>
          {frameTimedOut ? (
            <button
              type="button"
              onClick={retryFrame}
              className="min-h-11 rounded-lg border border-[var(--border)] px-4 py-2 text-[11px] font-semibold cursor-pointer"
            >
              Tentar de novo
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5">
        {(loaded || knownStatus != null) && !active && displayStatus !== "creating" && displayStatus !== "reconnecting" ? (
          elsewhere && elsewhere.blockedBy !== "other_user" && elsewhere.blockedBy !== "human" ? (
            confirmingTransfer ? (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void startSession("close_previous_and_start")}
                  className="min-h-11 px-4 py-2 rounded-lg bg-[var(--selo)] text-[var(--base)] text-[11px] font-semibold disabled:opacity-40 cursor-pointer"
                >
                  Confirmar: encerrar anterior e ligar aqui
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmingTransfer(false)}
                  className="min-h-11 px-4 py-2 rounded-lg border border-[var(--border)] text-[11px] font-semibold disabled:opacity-40 cursor-pointer"
                >
                  Cancelar
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmingTransfer(true)}
                className="min-h-11 px-4 py-2 rounded-lg bg-[var(--selo)] text-[var(--base)] text-[11px] font-semibold disabled:opacity-40 cursor-pointer"
              >
                Encerrar anterior e ligar aqui
              </button>
            )
          ) : elsewhere ? null : (
            <button
              type="button"
              disabled={busy}
              onClick={() => void startSession()}
              className="min-h-11 px-4 py-2 rounded-lg bg-[var(--selo)] text-[var(--base)] text-[11px] font-semibold disabled:opacity-40 cursor-pointer"
            >
              Ligar computador
            </button>
          )
        ) : null}
        {displayStatus === "reconnecting" ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void reconnectSession()}
            className="min-h-11 px-4 py-2 rounded-lg border border-[var(--border)] text-[11px] font-semibold disabled:opacity-40 cursor-pointer"
          >
            Reconectar
          </button>
        ) : null}
        {!hideCloseControl && (active || displayStatus === "creating" || displayStatus === "reconnecting") ? (
          confirmingClose ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void closeSession()}
                className="min-h-11 px-4 py-2 rounded-lg border border-red-500/60 text-red-400 text-[11px] font-semibold disabled:opacity-40 cursor-pointer"
              >
                Confirmar encerramento
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmingClose(false)}
                className="min-h-11 px-4 py-2 rounded-lg border border-[var(--border)] text-[11px] font-semibold disabled:opacity-40 cursor-pointer"
              >
                Cancelar
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmingClose(true)}
              className="min-h-11 px-4 py-2 rounded-lg border border-[var(--border)] text-[11px] font-semibold disabled:opacity-40 cursor-pointer"
            >
              Encerrar sessão
            </button>
          )
        ) : null}
        {active && !humanControlled && !hideTakeoverControl ? (
          <button
            type="button"
            disabled={controlBusy}
            onClick={() => void changeControl("takeover")}
            data-testid="computer-takeover"
            className="min-h-11 px-4 py-2 rounded-lg bg-[var(--selo)] text-[var(--base)] text-[11px] font-semibold disabled:opacity-40 cursor-pointer"
          >
            {controlBusy ? "Assumindo…" : "Assumir navegador"}
          </button>
        ) : null}
        {active && humanControlled && !hideReleaseControl ? (
          <>
            <button
              type="button"
              disabled={controlBusy}
              onClick={() => void changeControl("release")}
              data-testid="computer-release"
              className="min-h-11 px-4 py-2 rounded-lg bg-[var(--selo)] text-[var(--base)] text-[11px] font-semibold disabled:opacity-40 cursor-pointer"
            >
              {controlBusy
                ? "Devolvendo…"
                : gatePending
                  ? "Devolver sem concluir"
                  : "Devolver controle ao bot"}
            </button>
            <span className="text-[11px] text-[var(--text-muted)]">
              {gatePending
                ? "Você está no controle. Devolver sem concluir mantém a espera de login aberta no card da conversa — a tarefa não retoma até você concluir ou cancelar o login."
                : "Você está no controle: toque/clique na tela, arraste para rolar e digite direto no site. Ao devolver, o bot retoma o objetivo."}
            </span>
          </>
        ) : null}
      </div>
    </div>
  );
}

