"use client";
/* Frames chegam como data URL de screencast — next/image não otimiza data URLs. */
/* eslint-disable @next/next/no-img-element */

/**
 * Workspace de Navegador — sessão VIVA do Chromium remoto.
 *
 * - Tela via SSE autenticado (`/api/computer/:id/screen/stream`):
 *   quadro real atualizado a cada 2 s (captura periódica; screencast
 *   acelera quando a página repinta) — nomeado assim na tela;
 *   nunca há token/endpoint do provedor no browser.
 * - Interação completa com controle humano: toque/clique, arrastar/rolar,
 *   teclado (físico e do celular), voltar/avançar/recarregar e URL.
 * - Handoff: passar ao agente com contexto da conversa faz ele prosseguir
 *   sozinho; sem contexto, um balão flutuante pergunta o que fazer.
 * - Evidência = registro útil persistido (página, ações, resultado,
 *   miniatura do quadro real), não só imagem+hora em memória.
 * - Navegação passa pelo guard de URL do servidor (bloqueia endereço
 *   interno/privado) e exige controle humano.
 * - Sem sessão, sem tela: nada é simulado.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  sendComputerInputDetailed,
  type ComputerInputPayload,
  type ComputerInputResult,
} from "@/lib/computer/client";
import {
  buildBrowserEvidence,
  describeBrowserAction,
  type BrowserActionLogEntry,
  type BrowserEvidence,
} from "@/lib/computer/browserEvidence";
import { InteractiveBrowserScreen } from "./InteractiveBrowserScreen";
import { AgentHandoffBalloon } from "./AgentHandoffBalloon";
import { assertPublicHttpUrl } from "@/lib/computer/urlGuard";
import { usePendingGate } from "@/components/chat/usePendingGate";
import { WORKSPACE_STATUS_LABELS } from "@/lib/computer/workspace";
import { formatRemaining, plainComputerError } from "@/lib/computer/sessionPhase";

type Props = {
  conversationId: string;
  /** Bot dono da conversa/sessão (gate/takeover por identidade). */
  botId?: string | null;
  /**
   * Conversa selecionada no seletor de contexto. null = "Nova conversa
   * Navegador" (sem seleção): passar ao agente abre o balão perguntando,
   * nunca reusa o contexto vinculado à sessão. undefined = legado.
   */
  selectedContextId?: string | null;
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

const MAX_EVIDENCES = 10;

export function BrowserSessionWorkspace({ conversationId, botId, selectedContextId, onNotify, onClosed }: Props) {
  const [status, setStatus] = useState<Status>("offline");
  const [controller, setController] = useState<"agent" | "human">("agent");
  const [error, setError] = useState<string | null>(null);
  const [frameSrc, setFrameSrc] = useState("");
  const [leaseExpiresAt, setLeaseExpiresAt] = useState<number | null>(null);
  const [channelOwner, setChannelOwner] = useState<string | null>(null);
  const [persistDegraded, setPersistDegraded] = useState(false);
  const [evidences, setEvidences] = useState<BrowserEvidence[]>([]);
  const [actionLog, setActionLog] = useState<BrowserActionLogEntry[]>([]);
  const [page, setPage] = useState<{ url: string | null; title: string | null }>({
    url: null,
    title: null,
  });
  const [balloonOpen, setBalloonOpen] = useState(false);
  const { dto: gateDto } = usePendingGate(conversationId, botId ?? null);
  const gatePending = Boolean(gateDto?.gate);
  const [url, setUrl] = useState("https://");
  const [busy, setBusy] = useState(false);
  const [navigating, setNavigating] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [frameTimedOut, setFrameTimedOut] = useState(false);
  const [statusLoaded, setStatusLoaded] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [confirmingClose, setConfirmingClose] = useState(false);
  const [expandedEvidence, setExpandedEvidence] = useState<string | null>(null);
  const urlEditedRef = useRef(false);
  const esRef = useRef<EventSource | null>(null);
  const statusRef = useRef<Status>("offline");
  const retryTimerRef = useRef<number | null>(null);
  // Geração da sessão nesta tela: encerrar invalida inputs pendentes —
  // sem isto, um clique/scroll em voo resolvia DEPOIS do encerramento e
  // disparava toast fantasma de timeout/"outra instância" junto do
  // "Sessão encerrada" (reteste #309).
  const sessionGenRef = useRef(0);
  const closingRef = useRef(false);
  // Inputs humanos em fila serial: digitar rápido disparava teclas
  // concorrentes e o servidor recusava as seguintes (só a 1ª letra
  // chegava — bateria 2026-12-19). Mouse move não entra na fila.
  const inputQueueRef = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    statusRef.current = status;
  }, [status]);
  const lastFrameRef = useRef<string>("");
  const frameRetriesRef = useRef(0);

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
        frameRetriesRef.current = 0;
        setFrameSrc(src);
        setFrameTimedOut(false);
      } catch {
        /* frame corrompido é ignorado */
      }
    });
    es.addEventListener("status", (msg) => {
      try {
        const data = JSON.parse((msg as MessageEvent).data) as {
          status?: Status;
          controller?: "agent" | "human";
          error?: string | null;
          leaseExpiresAt?: number | null;
          pageUrl?: string | null;
          pageTitle?: string | null;
        };
        if (data.status) {
          statusRef.current = data.status;
          setStatus(data.status);
        }
        if (data.controller) setController(data.controller);
        // Página real vem do stream — evidência/barra não dependem mais
        // do resultado de um input para saber onde o navegador está.
        if (data.pageUrl) {
          setPage({ url: data.pageUrl, title: data.pageTitle ?? null });
        }
        if (data.error !== undefined) setError(data.error);
        if (data.leaseExpiresAt !== undefined) setLeaseExpiresAt(data.leaseExpiresAt ?? null);
      } catch {
        /* ignore */
      }
    });
    es.addEventListener("bye", () => {
      es.close();
      if (esRef.current === es) esRef.current = null;
      // Canal assumido por outra instância/teto do stream: reanexa
      // sozinho enquanto a sessão estiver viva.
      if (statusRef.current !== "closed" && statusRef.current !== "expired") {
        if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = window.setTimeout(() => {
          if (statusRef.current !== "closed" && statusRef.current !== "expired") {
            startStream();
          }
        }, 1_500);
      }
    });
    es.addEventListener("error", () => {
      es.close();
      if (esRef.current === es) esRef.current = null;
      // Canal ainda na instância que ligou: lease expira em segundos e
      // esta tela assume — tentar de novo sozinho, sem perder a sessão.
      // Retry mesmo se o status local ainda não chegou (voltar do chat:
      // statusRef "offline" inicial matava o retry e o quadro nunca
      // voltava sem clique). Só não tenta com sessão encerrada/expirada.
      if (statusRef.current !== "closed" && statusRef.current !== "expired") {
        if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = window.setTimeout(() => {
          if (statusRef.current !== "closed" && statusRef.current !== "expired") {
            startStream();
          }
        }, 3_000);
      }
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
          sessionId?: string | null;
          status?: Status;
          error?: string | null;
          unitsUsed?: number;
          leaseExpiresAt?: number | null;
          channelOwner?: string | null;
          persist?: { degraded?: boolean };
        };
        controller?: "agent" | "human";
      };
      // Durante o encerramento, polling não ressuscita "pronta".
      if (data.session?.status && !closingRef.current) {
        statusRef.current = data.session.status;
        setStatus(data.session.status);
      }
      setSessionId(data.session?.sessionId ?? null);
      setError(data.session?.error ?? null);
      setLeaseExpiresAt(data.session?.leaseExpiresAt ?? null);
      setChannelOwner(data.session?.channelOwner ?? null);
      setPersistDegraded(Boolean(data.session?.persist?.degraded));
      if (data.controller) setController(data.controller);
      setStatusLoaded(true);
      // Sessão encerrada/expirada (inclusive em outra tela/instância):
      // quadro e página velhos saem — nada de tela viva fantasma.
      if (
        data.session?.status &&
        data.session.status !== "ready" &&
        data.session.status !== "creating" &&
        data.session.status !== "reconnecting"
      ) {
        stopStream();
        setFrameSrc("");
        lastFrameRef.current = "";
        setPage({ url: null, title: null });
      }
      if (
        (data.session?.status === "ready" || data.session?.status === "creating") &&
        !esRef.current
      ) {
        startStream();
      }
    } catch {
      /* rede: o polling tenta de novo */
    }
  }, [conversationId, startStream, stopStream]);

  useEffect(() => {
    setEvidences([]);
    setActionLog([]);
    setPage({ url: null, title: null });
    setBalloonOpen(false);
    void fetch(`/api/computer/${encodeURIComponent(conversationId)}/evidence`, {
      cache: "no-store",
    })
      .then(async (res) => (res.ok ? ((await res.json()) as { evidences?: BrowserEvidence[] }) : null))
      .then((data) => {
        if (data?.evidences?.length) setEvidences(data.evidences.slice(0, MAX_EVIDENCES));
      })
      .catch(() => undefined);
    setFrameSrc("");
    lastFrameRef.current = "";
    void loadStatus();
    const poll = window.setInterval(() => void loadStatus(), 5000);
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => {
      window.clearInterval(poll);
      window.clearInterval(tick);
      if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current);
      stopStream();
    };
  }, [conversationId, loadStatus, stopStream]);

  useEffect(() => {
    if ((status !== "ready" && status !== "creating") || frameSrc) return;
    // Quadro não chegou: reconecta sozinho (até 3x) antes de pedir
    // clique — voltar do chat exigia "Tentar de novo" manual.
    const id = window.setTimeout(() => {
      if (frameRetriesRef.current < 3) {
        frameRetriesRef.current += 1;
        startStream();
        void loadStatus();
      } else {
        setFrameTimedOut(true);
      }
    }, 8_000);
    return () => window.clearTimeout(id);
  }, [status, frameSrc, startStream, loadStatus]);

  const retryFrame = useCallback(() => {
    setFrameTimedOut(false);
    setError(null);
    startStream();
    void loadStatus();
  }, [loadStatus, startStream]);

  /** Input humano real (toque/clique/tecla/scroll/URL) + log para evidência. */
  const handleInput = useCallback(
    async (
      payload: ComputerInputPayload,
      label?: string,
      opts?: { notifyError?: boolean }
    ): Promise<ComputerInputResult> => {
      const gen = sessionGenRef.current;
      const run = () => sendComputerInputDetailed(conversationId, payload);
      const result =
        payload.kind === "mouse" && payload.type === "move"
          ? await run()
          : await (inputQueueRef.current = inputQueueRef.current.then(run, run)) as ComputerInputResult;
      // Sessão encerrada enquanto o input voava: resultado velho não
      // avisa, não loga e não mexe na tela — o encerramento já falou.
      if (gen !== sessionGenRef.current) return result;
      if (result.pageUrl || result.pageTitle) {
        setPage({ url: result.pageUrl, title: result.pageTitle });
        // Não sobrescreve o campo enquanto o usuário digita outra URL:
        // resultado atrasado de input/polling revertia o texto digitado.
        if (result.pageUrl && !urlEditedRef.current) setUrl(result.pageUrl);
      }
      // Move/hover não polui o log; o resto entra com resultado real.
      if (!(payload.kind === "mouse" && payload.type === "move")) {
        setActionLog((prev) =>
          [...prev, describeBrowserAction(payload, result.ok, Date.now(), label)].slice(-30)
        );
      }
      if (!result.ok && result.message && opts?.notifyError !== false) {
        onNotify(plainComputerError(result.message) ?? result.message, "warning", "Navegador");
      }
      return result;
    },
    [conversationId, onNotify]
  );

  const persistEvidence = useCallback(
    async (resultNote: string | null, controllerOverride?: "agent" | "human") => {
      // Quadro vivo na tela é a fonte: ref OU estado (o ref pode estar
      // vazio se o quadro chegou por outro caminho/reconexão).
      const src = lastFrameRef.current || frameSrc;
      const thumbnail = src ? await downscaleFrame(src) : null;
      const evidence = buildBrowserEvidence({
        url: page.url,
        title: page.title,
        // Quem controla DEPOIS da ação (handoff: agente) — o estado local
        // ainda dizia "controle com você" na evidência salva.
        controller: controllerOverride ?? controller,
        actions: actionLog,
        result: resultNote,
        thumbnail,
      });
      setEvidences((prev) => [evidence, ...prev].slice(0, MAX_EVIDENCES));
      // Ações consumidas pela evidência saem do log: sem isso a mesma
      // ação (ex.: rolagem falha) reaparecia em toda captura seguinte.
      setActionLog([]);
      try {
        const res = await fetch(
          `/api/computer/${encodeURIComponent(conversationId)}/evidence`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(evidence),
          }
        );
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { message?: string };
          onNotify(
            data.message ?? "Evidência ficou só nesta tela — não persistiu no servidor",
            "warning",
            "Evidência"
          );
          return { saved: false, thumbnail: Boolean(thumbnail) };
        }
        return { saved: true, thumbnail: Boolean(thumbnail) };
      } catch {
        onNotify("Evidência ficou só nesta tela — falha de rede ao salvar", "warning", "Evidência");
        return { saved: false, thumbnail: Boolean(thumbnail) };
      }
    },
    [actionLog, controller, conversationId, frameSrc, onNotify, page]
  );

  /**
   * HANDOFF: com contexto (conversa/tarefa) o agente prossegue sozinho;
   * sem contexto, abre o balão e pergunta — nunca devolve "no vazio"
   * anunciando sucesso. O resultado real da retomada é mostrado.
   */
  const releaseToAgent = useCallback(
    async (instruction?: string) => {
      setBusy(true);
      try {
        if (!instruction && selectedContextId === null) {
          // Sem seleção no seletor: pergunta no balão — não reusa o
          // contexto da conversa vinculada à sessão.
          setBalloonOpen(true);
          return;
        }
        if (!instruction) {
          const previewQuery =
            selectedContextId !== undefined
              ? `?contexto=${encodeURIComponent(selectedContextId ?? "nenhum")}`
              : "";
          const previewRes = await fetch(
            `/api/computer/${encodeURIComponent(conversationId)}${previewQuery}`,
            { cache: "no-store" }
          );
          const preview = (await previewRes.json().catch(() => ({}))) as {
            handoff?: { hasContext?: boolean } | null;
          };
          if (preview.handoff && preview.handoff.hasContext === false) {
            setBalloonOpen(true);
            return;
          }
        }
        const res = await fetch(`/api/computer/${encodeURIComponent(conversationId)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "release",
            botId: botId ?? undefined,
            // Com espera pendente, devolver aqui NUNCA resolve em
            // silêncio: mantém o gate (card decide), igual ao card.
            ...(gatePending && !instruction ? { gateOutcome: "keep" } : {}),
            context: instruction || undefined,
            ...(selectedContextId !== undefined
              ? { contextConversationId: selectedContextId }
              : {}),
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          controller?: "agent" | "human";
          message?: string;
          resume?: {
            resumed?: boolean;
            reason?: string;
            label?: string;
            detail?: string;
          } | null;
        };
        if (!res.ok) {
          onNotify(data.message ?? "Não foi possível passar o controle ao agente", "error", "Navegador");
          return;
        }
        if (data.controller) setController(data.controller);
        setBalloonOpen(false);
        const resume = data.resume;
        if (resume?.resumed) {
          onNotify(
            `Agente assumiu (${resume.label ?? "contexto da conversa"}) e está executando`,
            "success",
            "Navegador"
          );
          void persistEvidence(
            `controle passado ao agente (${resume.label ?? "contexto"}) e execução iniciada`,
            "agent"
          );
        } else if (resume?.reason === "resume_scheduled") {
          // Controle já devolvido; a retomada roda no servidor sem travar
          // esta tela (antes a resposta esperava modelo+navegador).
          onNotify("Controle com o agente — ele está retomando a tarefa", "success", "Navegador");
          void persistEvidence("controle passado ao agente e retomada iniciada no servidor", "agent");
        } else if (resume?.reason === "gate_kept") {
          onNotify(
            "Controle devolvido, mas o login continua esperando você no card — a tarefa não retomou.",
            "warning",
            "Navegador"
          );
        } else if (resume?.reason === "needs_instruction") {
          setBalloonOpen(true);
        } else {
          onNotify(
            resume?.detail ??
              "Controle com o agente, mas a execução não começou agora — ele continua na próxima mensagem.",
            "warning",
            "Navegador"
          );
        }
        await loadStatus();
      } catch {
        onNotify("Erro de rede ao passar o controle ao agente", "error");
      } finally {
        setBusy(false);
      }
    },
    [botId, conversationId, gatePending, loadStatus, onNotify, persistEvidence, selectedContextId]
  );

  const changeControl = useCallback(
    async (action: "takeover" | "release") => {
      if (action === "release") {
        await releaseToAgent();
        return;
      }
      setBusy(true);
      try {
        const res = await fetch(`/api/computer/${encodeURIComponent(conversationId)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, botId: botId ?? undefined }),
        });
        const data = (await res.json().catch(() => ({}))) as { controller?: "agent" | "human"; message?: string };
        if (!res.ok) {
          onNotify(data.message ?? "Não foi possível mudar o controle", "error", "Navegador");
          return;
        }
        if (data.controller) setController(data.controller);
        onNotify("Você assumiu o controle (agente pausado)", "success", "Navegador");
        await loadStatus();
      } catch {
        onNotify("Erro de rede ao mudar o controle", "error");
      } finally {
        setBusy(false);
      }
    },
    [botId, conversationId, loadStatus, onNotify, releaseToAgent]
  );

  const navigate = useCallback(async () => {
    urlEditedRef.current = false;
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
    // Navegar NÃO trava os outros controles (passar ao agente/encerrar):
    // só o próprio botão espera, com teto no cliente.
    setNavigating(true);
    try {
      // Sem toast aqui: navigate() avisa uma vez (antes eram dois).
      const result = await handleInput({ kind: "navigate", url: guard.url }, undefined, {
        notifyError: false,
      });
      if (!result.ok) {
        onNotify(plainComputerError(result.message) ?? "O navegador recusou a navegação — confira o endereço e tente de novo.", "error", "Navegador");
        return;
      }
      onNotify(
        result.pageUrl ? `Abriu ${result.pageUrl}` : "Navegação enviada ao navegador",
        "success",
        "Navegador"
      );
    } finally {
      setNavigating(false);
    }
  }, [controller, handleInput, onNotify, url]);

  const captureEvidence = useCallback(async () => {
    if (!lastFrameRef.current && !frameSrc && actionLog.length === 0 && !page.url) {
      onNotify(
        "Nada para registrar ainda — abra uma página ou faça uma ação primeiro",
        "warning",
        "Evidência"
      );
      return;
    }
    const result = await persistEvidence(null);
    if (result.saved) {
      onNotify(
        result.thumbnail
          ? "Evidência salva com página, ações e captura"
          : "Evidência salva com página e ações (sem captura desta vez)",
        "success",
        "Evidência"
      );
    }
  }, [actionLog.length, frameSrc, onNotify, page.url, persistEvidence]);

  const closeSession = useCallback(async () => {
    setConfirmingClose(false);
    setBusy(true);
    // Invalida inputs pendentes e mostra o encerramento na hora: o
    // teardown remoto demora segundos e a tela seguia "pronta" com
    // toasts contraditórios chegando (reteste #309). Se o servidor
    // recusar, loadStatus restaura o estado real e o erro é nomeado.
    sessionGenRef.current += 1;
    closingRef.current = true;
    stopStream();
    setStatus("closed");
    try {
      const res = await fetch(`/api/computer/${encodeURIComponent(conversationId)}/session`, { method: "DELETE" });
      if (!res.ok && res.status !== 404) {
        const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
        onNotify(plainComputerError(data.message) ?? "Falha ao encerrar a sessão", "error", "Navegador");
        await loadStatus();
        return;
      }
      // 404 = já estava encerrada: limpa o estado do mesmo jeito.
      setStatus("closed");
      setSessionId(null);
      setFrameSrc("");
      lastFrameRef.current = "";
      setFrameTimedOut(false);
      setLeaseExpiresAt(null);
      setError(null);
      setChannelOwner(null);
      setPage({ url: null, title: null });
      onNotify("Sessão encerrada", "success", "Navegador");
      onClosed?.();
    } catch {
      onNotify("Erro de rede ao encerrar", "error");
      await loadStatus();
    } finally {
      closingRef.current = false;
      setBusy(false);
    }
  }, [conversationId, loadStatus, onClosed, onNotify, stopStream]);

  const leaseMsLeft = leaseExpiresAt !== null ? Math.max(0, leaseExpiresAt - now) : null;
  const active = status === "ready";

  return (
    <section className="space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border)] pb-3">
        <div>
          <h2 className="text-base font-semibold">Sessão do navegador</h2>
          <p className="mt-1 text-[11px] text-[var(--text-muted)]">
            {!statusLoaded
              ? "verificando a sessão…"
              : `${WORKSPACE_STATUS_LABELS[status] ?? status} · controle: ${controller === "human" ? "você (agente pausado)" : "agente"}`}
            {leaseMsLeft !== null && active
              ? ` · tempo restante: ${formatRemaining(leaseMsLeft)}`
              : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {active ? (
            controller === "human" ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void changeControl("release")}
                className="min-h-11 rounded-lg border border-[var(--border)] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] disabled:opacity-40 cursor-pointer"
              >
                Devolver controle
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => void changeControl("takeover")}
                className="min-h-11 rounded-lg border border-[var(--selo)]/60 px-4 py-2 text-xs font-medium text-[var(--selo)] disabled:opacity-40 cursor-pointer"
              >
                Pausar agente e assumir
              </button>
            )
          ) : null}
          {sessionId && status !== "closed" && status !== "offline" ? (
            confirmingClose ? (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void closeSession()}
                  className="min-h-11 rounded-lg border border-red-500/60 px-4 py-2 text-xs font-semibold text-red-400 disabled:opacity-40 cursor-pointer"
                >
                  Confirmar encerramento
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmingClose(false)}
                  className="min-h-11 rounded-lg border border-[var(--border)] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] disabled:opacity-40 cursor-pointer"
                >
                  Cancelar
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmingClose(true)}
                className="min-h-11 rounded-lg border border-red-500/40 px-4 py-2 text-xs font-medium text-red-400 disabled:opacity-40 cursor-pointer"
              >
                Encerrar sessão
              </button>
            )
          ) : null}
        </div>
      </div>

      {persistDegraded ? (
        <p className="text-[11px] text-amber-400/90">
          Sincronização do estado reduzida no momento — a tela pode demorar a refletir mudanças.
        </p>
      ) : null}
      {channelOwner === "elsewhere" && !frameSrc ? (
        <p className="text-[11px] text-[var(--text-muted)]">
          A tela está se reconectando aqui — aguarde alguns segundos que ela volta sozinha.
        </p>
      ) : null}
      {error && !frameSrc ? <p className="text-[11px] text-red-400">{plainComputerError(error) ?? error}</p> : null}

      {active && frameSrc ? (
        <InteractiveBrowserScreen
          frameSrc={frameSrc}
          interactive={controller === "human"}
          height={340}
          alt="Quadro real do navegador remoto, atualizado a cada 2 segundos"
          onTakeover={
            controller !== "human" ? () => void changeControl("takeover") : undefined
          }
          onInput={handleInput}
        />
      ) : (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-[var(--border)] px-4 py-10 text-center text-xs text-[var(--text-muted)]">
          <p>
            {status === "reconnecting"
              ? "Reconectando ao navegador…"
              : active || status === "creating"
                ? frameTimedOut
                  ? "A tela não chegou. O navegador pode ter travado ao abrir."
                  : "Ligando o computador e trazendo a tela…"
                : !statusLoaded
                  ? "Verificando a sessão…"
                  : "Sem tela: nenhuma sessão ativa nesta conversa."}
          </p>
          {frameTimedOut && (active || status === "creating") ? (
            <button
              type="button"
              onClick={retryFrame}
              className="min-h-11 rounded-lg border border-[var(--border)] px-4 py-2 text-xs font-semibold text-[var(--text-secondary)] cursor-pointer"
            >
              Tentar de novo
            </button>
          ) : null}
        </div>
      )}

      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-[240px] flex-1 space-y-1">
          <span className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Navegar para</span>
          <input
            type="url"
            value={url}
            onChange={(e) => {
              urlEditedRef.current = true;
              setUrl(e.target.value);
            }}
            placeholder="https://exemplo.com"
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-sm outline-none focus:border-[var(--selo)]"
          />
        </label>
        <button
          type="button"
          disabled={busy || navigating || !active || controller !== "human"}
          onClick={() => void navigate()}
          className="min-h-11 rounded-xl bg-[var(--selo)] px-4 py-2 text-xs font-semibold text-[var(--base)] disabled:opacity-40 cursor-pointer"
        >
          {navigating ? "Abrindo…" : "Abrir URL"}
        </button>
        <button
          type="button"
          disabled={!active}
          onClick={() => void captureEvidence()}
          className="min-h-11 rounded-xl border border-[var(--border)] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] disabled:opacity-40 cursor-pointer"
        >
          Capturar evidência
        </button>
      </div>
      <p className="text-[11px] text-[var(--text-muted)]">
        {!active
          ? "Abra uma sessão para navegar."
          : controller !== "human"
            ? "Para abrir uma URL, assuma o controle primeiro (botão acima)."
            : "Só endereços públicos http/https — endereços internos são bloqueados."}
      </p>

      {evidences.length > 0 ? (
        <div className="space-y-2">
          <p className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
            Evidências salvas (página, ações, resultado e captura)
          </p>
          <ul className="space-y-2">
            {evidences.map((evidence, index) => (
              <li
                key={`${evidence.at}-${index}`}
                className="rounded-xl border border-[var(--border)] bg-[var(--base)] p-3"
              >
               <button
                type="button"
                aria-expanded={expandedEvidence === `${evidence.at}-${index}`}
                aria-label={
                  expandedEvidence === `${evidence.at}-${index}`
                    ? "Fechar captura ampliada"
                    : "Ampliar captura da evidência"
                }
                onClick={() =>
                  setExpandedEvidence((prev) =>
                    prev === `${evidence.at}-${index}` ? null : `${evidence.at}-${index}`
                  )
                }
                className="flex min-h-11 w-full flex-col gap-3 text-left cursor-zoom-in min-[420px]:flex-row"
               >
                {evidence.thumbnail ? (
                  <img
                    src={evidence.thumbnail}
                    onError={(e) => {
                      e.currentTarget.style.display = "none";
                    }}
                    alt={`Captura da página em ${new Date(evidence.at).toLocaleTimeString("pt-BR")}`}
                    className="h-auto w-full shrink-0 rounded-lg border border-[var(--border)] object-cover min-[420px]:h-[72px] min-[420px]:w-[128px]"
                  />
                ) : (
                  <span className="flex h-[72px] w-full shrink-0 items-center min-[420px]:w-[128px] justify-center rounded-lg border border-dashed border-[var(--border)] px-2 text-center text-[11px] text-[var(--text-muted)]">
                    sem captura
                  </span>
                )}
                <div className="min-w-0 space-y-1">
                  <p className="break-words text-xs text-[var(--text-primary)]">{evidence.summary}</p>
                  <p className="text-[10px] font-mono text-[var(--text-muted)]">
                    {new Date(evidence.at).toLocaleString("pt-BR")} ·{" "}
                    {evidence.controller === "human" ? "controle com você" : "controle com o agente"}
                    {evidence.actions.length
                      ? ` · ${evidence.actions.length} ação(ões) registrada(s)`
                      : ""}
                  </p>
                </div>
               </button>
               {expandedEvidence === `${evidence.at}-${index}` ? (
                 evidence.thumbnail ? (
                   <button
                     type="button"
                     aria-label="Fechar captura ampliada"
                     onClick={() => setExpandedEvidence(null)}
                     className="mt-3 block w-full cursor-zoom-out"
                   >
                     <img
                       src={evidence.thumbnail}
                       alt={`Captura ampliada da página em ${new Date(evidence.at).toLocaleTimeString("pt-BR")}`}
                       className="w-full rounded-lg border border-[var(--border)] object-contain"
                     />
                     <span className="mt-1 block text-center text-[10px] text-[var(--text-muted)]">
                       Toque/clique para fechar
                     </span>
                   </button>
                 ) : (
                   // Sem miniatura, o clique ainda responde (antes parecia
                   // botão morto): nomeia a ausência e mostra as ações.
                   <div className="mt-3 rounded-lg border border-dashed border-[var(--border)] p-3 text-[11px] text-[var(--text-muted)]">
                     <p>Esta evidência ficou sem captura de tela.</p>
                     {evidence.actions.length ? (
                       <ul className="mt-1 list-disc pl-4">
                         {evidence.actions.map((a, i) => (
                           <li key={i}>{a.ok ? "✓" : "✕"} {a.detail}</li>
                         ))}
                       </ul>
                     ) : null}
                   </div>
                 )
               ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <AgentHandoffBalloon
        open={balloonOpen}
        busy={busy}
        onSubmit={(instruction) => void releaseToAgent(instruction)}
        onCancel={() => setBalloonOpen(false)}
      />
    </section>
  );
}

/** Miniatura do quadro real para a evidência persistida (limite do servidor). */
async function downscaleFrame(dataUrl: string): Promise<string | null> {
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("frame inválido"));
      img.src = dataUrl;
    });
    // Reduz até caber no limite do servidor — antes, passar de 70k
    // descartava a miniatura em silêncio e o card ficava sem captura.
    for (const [width, quality] of [[480, 0.6], [384, 0.5], [320, 0.45], [256, 0.4], [192, 0.35], [160, 0.3]] as const) {
      const height = Math.max(1, Math.round((img.naturalHeight / img.naturalWidth) * width));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0, width, height);
      const thumb = canvas.toDataURL("image/jpeg", quality);
      if (thumb.length <= 70_000) return thumb;
    }
    return null;
  } catch {
    return null;
  }
}
