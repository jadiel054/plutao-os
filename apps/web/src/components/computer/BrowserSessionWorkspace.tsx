"use client";
/* Frames chegam como data URL de screencast — next/image não otimiza data URLs. */
/* eslint-disable @next/next/no-img-element */

/**
 * Workspace de Navegador — sessão VIVA do Chromium remoto.
 *
 * - Tela ao vivo via SSE autenticado (`/api/computer/:id/screen/stream`);
 *   nunca há token/endpoint do provedor no browser.
 * - Evidência = frame REAL recebido do screencast, capturado com hora. Fica
 *   em memória nesta tela (não é persistida em storage).
 * - Navegação passa pelo guard de URL do servidor (bloqueia endereço
 *   interno/privado) e exige controle humano.
 * - Sem sessão, sem tela: nada é simulado.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { sendComputerInput } from "@/lib/computer/client";
import { assertPublicHttpUrl } from "@/lib/computer/urlGuard";
import { WORKSPACE_STATUS_LABELS } from "@/lib/computer/workspace";

type Props = {
  conversationId: string;
  onNotify: (message: string, type?: "success" | "info" | "warning" | "error", title?: string) => void;
  /** Chamado depois de encerrar (a página recarrega a lista). */
  onClosed?: () => void;
};

type Status =
  | "offline"
  | "creating"
  | "ready"
  | "reconnecting"
  | "closed"
  | "expired"
  | "error";

type Evidence = { id: string; dataUrl: string; at: number };

const MAX_EVIDENCES = 3;

export function BrowserSessionWorkspace({ conversationId, onNotify, onClosed }: Props) {
  const [status, setStatus] = useState<Status>("offline");
  const [controller, setController] = useState<"agent" | "human">("agent");
  const [error, setError] = useState<string | null>(null);
  const [frameSrc, setFrameSrc] = useState("");
  const [unitsUsed, setUnitsUsed] = useState<number | null>(null);
  const [leaseExpiresAt, setLeaseExpiresAt] = useState<number | null>(null);
  const [channelOwner, setChannelOwner] = useState<string | null>(null);
  const [persistDegraded, setPersistDegraded] = useState(false);
  const [evidences, setEvidences] = useState<Evidence[]>([]);
  const [url, setUrl] = useState("https://");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const esRef = useRef<EventSource | null>(null);
  const lastFrameRef = useRef<string>("");

  const stopStream = useCallback(() => {
    esRef.current?.close();
    esRef.current = null;
  }, []);

  const startStream = useCallback(() => {
    stopStream();
    const es = new EventSource(`/api/computer/${encodeURIComponent(conversationId)}/screen/stream`);
    esRef.current = es;
    es.addEventListener("frame", (msg) => {
      try {
        const data = JSON.parse((msg as MessageEvent).data) as { data?: string };
        if (!data?.data) return;
        const src = `data:image/jpeg;base64,${data.data}`;
        lastFrameRef.current = src;
        setFrameSrc(src);
      } catch {
        /* frame corrompido é ignorado */
      }
    });
    es.addEventListener("status", (msg) => {
      try {
        const data = JSON.parse((msg as MessageEvent).data) as {
          status?: Status;
          error?: string | null;
          leaseExpiresAt?: number | null;
        };
        if (data.status) setStatus(data.status);
        if (data.error !== undefined) setError(data.error);
        if (data.leaseExpiresAt !== undefined) setLeaseExpiresAt(data.leaseExpiresAt ?? null);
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
    });
  }, [conversationId, stopStream]);

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch(`/api/computer/${encodeURIComponent(conversationId)}/session`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        session?: {
          status?: Status;
          error?: string | null;
          unitsUsed?: number;
          leaseExpiresAt?: number | null;
          channelOwner?: string | null;
          persist?: { degraded?: boolean };
        };
        controller?: "agent" | "human";
      };
      if (data.session?.status) setStatus(data.session.status);
      setError(data.session?.error ?? null);
      setUnitsUsed(typeof data.session?.unitsUsed === "number" ? data.session.unitsUsed : null);
      setLeaseExpiresAt(data.session?.leaseExpiresAt ?? null);
      setChannelOwner(data.session?.channelOwner ?? null);
      setPersistDegraded(Boolean(data.session?.persist?.degraded));
      if (data.controller) setController(data.controller);
      if (data.session?.status === "ready" && data.session.channelOwner !== "elsewhere" && !esRef.current) {
        startStream();
      }
    } catch {
      /* rede: o polling tenta de novo */
    }
  }, [conversationId, startStream]);

  useEffect(() => {
    setEvidences([]);
    setFrameSrc("");
    lastFrameRef.current = "";
    void loadStatus();
    const poll = window.setInterval(() => void loadStatus(), 5000);
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => {
      window.clearInterval(poll);
      window.clearInterval(tick);
      stopStream();
    };
  }, [conversationId, loadStatus, stopStream]);

  const changeControl = useCallback(
    async (action: "takeover" | "release") => {
      setBusy(true);
      try {
        const res = await fetch(`/api/computer/${encodeURIComponent(conversationId)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action }),
        });
        const data = (await res.json().catch(() => ({}))) as { controller?: "agent" | "human"; message?: string };
        if (!res.ok) {
          onNotify(data.message ?? "Não foi possível mudar o controle", "error", "Navegador");
          return;
        }
        if (data.controller) setController(data.controller);
        onNotify(
          action === "takeover" ? "Você assumiu o controle (agente pausado)" : "Controle devolvido ao agente",
          "success",
          "Navegador"
        );
        await loadStatus();
      } catch {
        onNotify("Erro de rede ao mudar o controle", "error");
      } finally {
        setBusy(false);
      }
    },
    [conversationId, loadStatus, onNotify]
  );

  const navigate = useCallback(async () => {
    const target = url.trim();
    const guard = assertPublicHttpUrl(target);
    if (!guard.ok) {
      onNotify(guard.reason, "error", "URL bloqueada");
      return;
    }
    if (controller !== "human") {
      onNotify("Assuma o controle antes de navegar", "warning", "Navegador");
      return;
    }
    setBusy(true);
    try {
      const ok = await sendComputerInput(conversationId, { kind: "navigate", url: guard.url });
      if (!ok) {
        onNotify("O navegador recusou a navegação", "error", "Navegador");
        return;
      }
      onNotify("Navegação enviada ao navegador", "success", "Navegador");
    } finally {
      setBusy(false);
    }
  }, [conversationId, controller, onNotify, url]);

  const captureEvidence = useCallback(() => {
    const src = lastFrameRef.current;
    if (!src) {
      onNotify("Nenhum frame recebido ainda — sem evidência para capturar", "warning", "Evidência");
      return;
    }
    const evidence: Evidence = {
      id: typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
      dataUrl: src,
      at: Date.now(),
    };
    setEvidences((prev) => [evidence, ...prev].slice(0, MAX_EVIDENCES));
    onNotify("Frame real capturado como evidência", "success", "Evidência");
  }, [onNotify]);

  const closeSession = useCallback(async () => {
    if (typeof window !== "undefined" && !window.confirm("Encerrar a sessão do navegador? O Chromium será fechado.")) {
      return;
    }
    setBusy(true);
    try {
      stopStream();
      const res = await fetch(`/api/computer/${encodeURIComponent(conversationId)}/session`, { method: "DELETE" });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
        onNotify(data.message ?? data.error ?? "Falha ao encerrar a sessão", "error", "Navegador");
        return;
      }
      setStatus("closed");
      setFrameSrc("");
      onNotify("Sessão encerrada", "success", "Navegador");
      onClosed?.();
    } catch {
      onNotify("Erro de rede ao encerrar", "error");
    } finally {
      setBusy(false);
    }
  }, [conversationId, onClosed, onNotify, stopStream]);

  const leaseMsLeft = leaseExpiresAt !== null ? Math.max(0, leaseExpiresAt - now) : null;
  const active = status === "ready";

  return (
    <section className="space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border)] pb-3">
        <div>
          <h2 className="text-base font-semibold">Sessão do navegador</h2>
          <p className="mt-1 text-[11px] font-mono text-[var(--text-muted)]">
            status: {WORKSPACE_STATUS_LABELS[status] ?? status} · controle:{" "}
            {controller === "human" ? "humano (agente pausado)" : "agente"}
            {unitsUsed !== null ? ` · units: ${unitsUsed}` : ""}
            {leaseMsLeft !== null && active ? ` · lease: ${Math.ceil(leaseMsLeft / 1000)}s` : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {active ? (
            controller === "human" ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void changeControl("release")}
                className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] disabled:opacity-40"
              >
                Devolver ao agente
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => void changeControl("takeover")}
                className="rounded-lg border border-[var(--selo)]/60 px-3 py-1.5 text-xs font-medium text-[var(--selo)] disabled:opacity-40"
              >
                Pausar agente e assumir
              </button>
            )
          ) : null}
          {active || status === "reconnecting" ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void closeSession()}
              className="rounded-lg border border-red-500/40 px-3 py-1.5 text-xs font-medium text-red-400 disabled:opacity-40"
            >
              Encerrar sessão
            </button>
          ) : null}
        </div>
      </div>

      {persistDegraded ? (
        <p className="text-[10px] font-mono text-amber-400/90">
          control plane em modo degradado (tabela computer_sessions ausente) — garantias entre instâncias reduzidas
        </p>
      ) : null}
      {channelOwner === "elsewhere" ? (
        <p className="text-[10px] font-mono text-[var(--text-muted)]">
          canal vivo do Chromium está em outra instância — aguarde o lease expirar (≈30s) para assumir
        </p>
      ) : null}
      {error ? <p className="text-[11px] font-mono text-red-400">{error}</p> : null}

      {active && frameSrc ? (
        <img
          src={frameSrc}
          alt="Tela ao vivo do navegador remoto"
          className="w-full rounded-lg border border-[var(--border)] bg-black"
          style={{ height: 340, objectFit: "contain" }}
        />
      ) : (
        <p className="rounded-lg border border-dashed border-[var(--border)] px-4 py-10 text-center text-xs text-[var(--text-muted)]">
          {status === "reconnecting"
            ? "reconectando ao navegador…"
            : active
              ? "Sessão pronta — aguardando o primeiro frame do navegador…"
              : "Sem tela: nenhuma sessão ativa nesta conversa."}
        </p>
      )}

      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-[240px] flex-1 space-y-1">
          <span className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Navegar para</span>
          <input
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://exemplo.com"
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-sm outline-none focus:border-[var(--selo)]"
          />
        </label>
        <button
          type="button"
          disabled={busy || !active || controller !== "human"}
          onClick={() => void navigate()}
          className="rounded-xl bg-[var(--selo)] px-4 py-2 text-xs font-semibold text-[var(--base)] disabled:opacity-40"
        >
          Abrir URL
        </button>
        <button
          type="button"
          disabled={!active}
          onClick={captureEvidence}
          className="rounded-xl border border-[var(--border)] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] disabled:opacity-40"
        >
          Capturar evidência
        </button>
      </div>
      <p className="text-[10px] text-[var(--text-muted)]">
        Navegação só com controle humano e só http/https público — loopback, rede local e metadata são bloqueados
        pelo guard do servidor.
      </p>

      {evidences.length > 0 ? (
        <div className="space-y-2">
          <p className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
            Evidências desta tela (frames reais, em memória)
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {evidences.map((evidence) => (
              <figure key={evidence.id} className="space-y-1">
                <img
                  src={evidence.dataUrl}
                  alt={`Frame capturado em ${new Date(evidence.at).toLocaleTimeString()}`}
                  className="w-full rounded-lg border border-[var(--border)]"
                  style={{ height: 110, objectFit: "cover" }}
                />
                <figcaption className="text-[10px] font-mono text-[var(--text-muted)]">
                  {new Date(evidence.at).toLocaleTimeString()}
                </figcaption>
              </figure>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}
