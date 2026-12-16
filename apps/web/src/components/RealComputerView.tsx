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
import { sendComputerInput } from "@/lib/computer/client";
import { formatRemaining, plainComputerError } from "@/lib/computer/sessionPhase";

export type ComputerViewStatus =
  | "offline"
  | "creating"
  | "ready"
  | "reconnecting"
  | "expired"
  | "closed"
  | "error";

const STATUS_LABELS: Record<ComputerViewStatus, string> = {
  offline: "desligado",
  creating: "ligando…",
  ready: "conectado",
  reconnecting: "reconectando…",
  expired: "sessão encerrada pelo tempo limite",
  closed: "encerrada",
  error: "erro",
};

/** Sem quadro neste prazo, a tela nomeia o problema em vez de esperar calada. */
const FRAME_TIMEOUT_MS = 20_000;

type Props = {
  conversationId: string;
  controller: "agent" | "human";
};

export function RealComputerView({ conversationId, controller }: Props) {
  const [status, setStatus] = useState<ComputerViewStatus>("offline");
  const [error, setError] = useState<string | null>(null);
  const [frameSrc, setFrameSrc] = useState<string>("");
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
  const esRef = useRef<EventSource | null>(null);
  const statusRef = useRef<ComputerViewStatus>("offline");
  const retryTimerRef = useRef<number | null>(null);
  const frameSrcRef = useRef("");
  const leaseRef = useRef<number | null>(null);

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
            setFrameSrc(frameSrcRef.current);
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
            error?: string | null;
            leaseExpiresAt?: number | null;
          };
          if (data?.status) setStatus(data.status);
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
      });
      es.addEventListener("error", () => {
        es.close();
        if (esRef.current === es) esRef.current = null;
        // 409 = canal ainda na instância que ligou o computador: ela não
        // tem espectador e o lease dela expira em segundos — tentar de
        // novo sozinho, sem o usuário precisar clicar. Era aqui que o
        // quadro morria: um erro e nunca mais tentava.
        if (statusRef.current === "ready" || statusRef.current === "creating") {
          setChannelBusy(true);
          if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current);
          retryTimerRef.current = window.setTimeout(() => {
            if (statusRef.current === "ready" || statusRef.current === "creating") {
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
        session?: {
          status?: ComputerViewStatus;
          error?: string | null;
          unitsUsed?: number;
          activeElsewhere?: boolean;
          leaseExpiresAt?: number | null;
          channelOwner?: string | null;
          persist?: { mode?: string; degraded?: boolean };
        };
      };
      if (data.session?.status) setStatus(data.session.status);
      setError(data.session?.error ?? null);
      if (data.session?.leaseExpiresAt !== undefined) {
        const next = data.session.leaseExpiresAt ?? null;
        leaseRef.current =
          next !== null && leaseRef.current !== null ? Math.min(leaseRef.current, next) : next;
        setLeaseExpiresAt(leaseRef.current);
      }
      setPersistDegraded(Boolean(data.session?.persist?.degraded));
      // Com quadro na tela, "outra janela" é ruído contraditório.
      setChannelBusy(data.session?.channelOwner === "elsewhere" && !frameSrcRef.current);
      if (data.session?.status === "ready" && !esRef.current) startStream(id);
    } catch {
      /* ignore */
    }
  }, [startStream]);

  const startSession = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/computer/${encodeURIComponent(conversationId)}/session`, {
        method: "POST",
      });
      const data = (await res.json()) as {
        session?: { status?: ComputerViewStatus; error?: string | null };
        message?: string;
        error?: string;
      };
      if (!res.ok) {
        setStatus("error");
        setError(data.message || data.error || "não foi possível conectar ao navegador remoto");
        return;
      }
      setStatus(data.session?.status ?? "creating");
      startStream(conversationId);
    } catch {
      setStatus("error");
      setError("falha de rede ao criar a sessão");
    } finally {
      setBusy(false);
    }
  }, [conversationId, startStream]);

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
    const id = window.setTimeout(() => setFrameTimedOut(true), FRAME_TIMEOUT_MS);
    return () => window.clearTimeout(id);
  }, [status, frameSrc]);

  const retryFrame = useCallback(() => {
    setFrameTimedOut(false);
    setError(null);
    startStream(conversationId);
    void loadStatus(conversationId);
  }, [conversationId, loadStatus, startStream]);

  // Input humano REAL: mapeado para o viewport do Chromium (1280×720).
  const screenRef = useRef<HTMLImageElement | null>(null);
  const handlePointer = useCallback(
    async (e: React.PointerEvent, type: "move" | "down" | "up" | "click") => {
      if (controller !== "human" || status !== "ready") return;
      const img = screenRef.current;
      if (!img || e.buttons > 0 && type === "move") return;
      const rect = img.getBoundingClientRect();
      const x = Math.round(((e.clientX - rect.left) / rect.width) * 1280);
      const y = Math.round(((e.clientY - rect.top) / rect.height) * 720);
      await sendComputerInput(conversationId, { kind: "mouse", type, x, y, button: "left", clickCount: 1 });
    },
    [conversationId, controller, status]
  );

  const handleKey = useCallback(
    async (e: React.KeyboardEvent) => {
      if (controller !== "human" || status !== "ready") return;
      e.preventDefault();
      const text =
        e.key === "Enter" ? "\r" :
        e.key === "Backspace" ? "\b" :
        e.key === "Tab" ? "\t" :
        e.key.length === 1 ? e.key : "";
      if (text) await sendComputerInput(conversationId, { kind: "key", type: "press", text });
    },
    [conversationId, controller, status]
  );

  const humanControlled = controller === "human";
  const active = status === "ready";
  // Fase 4 (honestidade do Free): contagem regressiva quando o limite chega.
  const leaseMsLeft = active && leaseExpiresAt !== null ? Math.max(0, leaseExpiresAt - nowTick) : null;
  const leaseNearLimit = leaseMsLeft !== null && leaseMsLeft < 30_000;
  const browserStateLostHint =
    status === "reconnecting" || status === "expired"
      ? "Reconectar abre um navegador novo — páginas abertas e logins da sessão anterior não são preservados."
      : null;

  return (
    <div className="rounded-xl border border-[var(--border)]/80 bg-[var(--base)]/40 p-2.5 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] font-medium uppercase tracking-wide text-[var(--text-muted)]">
          Tela do computador · {STATUS_LABELS[status]}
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
          A tela está aberta em outra janela — feche lá ou aguarde alguns segundos para assumir aqui.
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

      {error && !frameSrc ? (
        <p className="text-[11px] text-[var(--danger, #b91c1c)]">
          {plainComputerError(error) ?? error}
        </p>
      ) : null}

      {active && frameSrc ? (
        humanControlled ? (
          <>
            <img
              ref={screenRef}
            src={frameSrc}
            alt="Tela real do navegador da sessão"
            tabIndex={0}
            onPointerDown={(e) => void handlePointer(e, "down")}
            onPointerUp={(e) => void handlePointer(e, "up")}
            onPointerMove={(e) => void handlePointer(e, "move")}
            onKeyDown={(e) => void handleKey(e)}
            className="w-full rounded-lg border border-[var(--border)]/60 bg-white outline-none cursor-pointer"
              style={{ height: 280, objectFit: "contain", background: "#111" }}
            />
          </>
        ) : (
          <img
            src={frameSrc}
            alt="Tela real do navegador da sessão (agente no controle)"
            className="w-full rounded-lg border border-[var(--border)]/60"
            style={{ height: 280, objectFit: "contain", background: "#111" }}
          />
        )
      ) : status === "reconnecting" ? (
        <p className="text-[11px] text-[var(--text-muted)] py-8 text-center">
          Reconectando ao navegador…
        </p>
      ) : status === "ready" || status === "creating" ? (
        <div className="flex flex-col items-center gap-3 py-8 text-center">
          <p className="text-[11px] text-[var(--text-muted)]">
            {frameTimedOut
              ? "A tela não chegou. O computador pode ter travado ao ligar."
              : "Aguardando o primeiro quadro de tela…"}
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
        {!active && status !== "creating" ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void startSession()}
            className="min-h-11 px-4 py-2 rounded-lg bg-[var(--selo)] text-[var(--base)] text-[11px] font-semibold disabled:opacity-40 cursor-pointer"
          >
            Ligar computador
          </button>
        ) : null}
        {status === "reconnecting" ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void reconnectSession()}
            className="min-h-11 px-4 py-2 rounded-lg border border-[var(--border)] text-[11px] font-semibold disabled:opacity-40 cursor-pointer"
          >
            Reconectar
          </button>
        ) : null}
        {active || status === "creating" || status === "reconnecting" ? (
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
        {humanControlled && active ? (
          <span className="text-[11px] text-[var(--text-muted)]">
            Clique na tela e digite — mouse e teclado vão para o navegador do bot.
          </span>
        ) : null}
      </div>
    </div>
  );
}

