"use client";

/**
 * NixVoiceOrb — a experiência flutuante única da voz da Nix.
 *
 * Substitui os botões retangulares repetidos: UM orbe circular fixo que
 * expande um painel compacto com as ações reais (sessão Live contínua,
 * wake phrase, compartilhamento de tela, permissões). A orbe reflete o
 * estado da sessão por anel colorido (máquina de estados) e adapta as
 * ações à plataforma detectada automaticamente:
 *
 * - desktop/PWA: wake phrase, assistência rápida (Web Speech), tela via
 *   getDisplayMedia;
 * - APK Android: permissões nativas no primeiro acesso (microfone,
 *   notificações), serviço foreground com notificação visível em segundo
 *   plano (NixVoiceSessionService) e tela via MediaProjection.
 *
 * Os componentes NixLiveControl e NixVoiceAssist rodam em variante
 * "embedded": a orbe comanda por `plutao:nix-voice-orb-request` e recebe
 * estado real por eventos dedicados — NUNCA assume sucesso sem o estado
 * verdadeiro de quem executa.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import {
  detectPlatform,
  platformLabel,
  type PlatformInfo,
} from "@/lib/platform/platform";
import {
  createVoiceSessionMachine,
  type VoiceSessionState,
} from "@/lib/voice/voiceSessionState";
import { SpeechMonitor } from "@/lib/voice/audioMeter";
import { getBatteryAdvisory, type BatteryAdvisory } from "@/lib/voice/batteryAdvisory";
import {
  readVoicePermissionState,
  requestMicrophoneAccess,
  requestNotificationAccess,
  runFirstAccessOnboarding,
  type VoicePermissionReport,
} from "@/lib/voice/voicePermissions";
import { notificationPermissionHelp } from "@/lib/notifications/capacitorNotifications";
import {
  WakePhraseController,
  type WakeControllerState,
  type WakeRecognitionLike,
} from "@/lib/voice/wakeWord";
import { useDraggableFloating } from "@/components/ui/useDraggableFloating";

/**
 * Orbe arrastável/recolhível (fatia B): arrastar move (posição salva
 * neste aparelho), empurrar contra a borda ou segurar recolhe encostado,
 * toque no recolhido reabre. Padrão idêntico ao desenho anterior:
 * celular acima da barra inferior à direita; desktop canto inferior
 * direito. No /chat a orbe segue oculta (voz no compositor).
 */
const ORB_SIZE = { width: 56, height: 56 };
const ORB_COLLAPSED_SIZE = { width: 44, height: 56 };

type LiveStatus = "idle" | "connecting" | "live" | "error";

type OrbRequestAction = "live-toggle" | "screen-toggle" | "assist-toggle";

function request(action: OrbRequestAction): void {
  window.dispatchEvent(
    new CustomEvent("plutao:nix-voice-orb-request", { detail: { action } })
  );
}

function createRecognition(): WakeRecognitionLike | null {
  const w = window as unknown as {
    SpeechRecognition?: new () => WakeRecognitionLike;
    webkitSpeechRecognition?: new () => WakeRecognitionLike;
  };
  const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  return Ctor ? new Ctor() : null;
}

const STATE_LABEL: Record<VoiceSessionState, string> = {
  idle: "Toque para falar com a Nix",
  connecting: "Conectando a sessão…",
  listening: "Nix está ouvindo",
  thinking: "Nix está processando…",
  speaking: "Nix está falando — interrompa quando quiser",
  error: "A sessão falhou — tente novamente",
};

const RING_CLASS: Record<VoiceSessionState, string> = {
  idle: "border-[var(--selo)]/40",
  connecting: "border-amber-300/70",
  listening: "border-emerald-400/80 animate-pulse",
  thinking: "border-sky-300/80 animate-pulse",
  speaking: "border-violet-400/80 animate-pulse",
  error: "border-rose-400/80",
};

export function NixVoiceOrb() {
  const pathname = usePathname();
  const [platform, setPlatform] = useState<PlatformInfo | null>(null);
  const [open, setOpen] = useState(false);
  const [liveStatus, setLiveStatus] = useState<LiveStatus>("idle");
  const [screenSharing, setScreenSharing] = useState(false);
  const [assistListening, setAssistListening] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [sessionState, setSessionState] = useState<VoiceSessionState>("idle");
  const [permissions, setPermissions] = useState<VoicePermissionReport | null>(null);
  const [battery, setBattery] = useState<BatteryAdvisory | null>(null);
  const [wakeOn, setWakeOn] = useState(false);
  const [wakeState, setWakeState] = useState<WakeControllerState>("stopped");
  const drag = useDraggableFloating({
    storageKey: "plutao:floating:voice-orb:v1",
    expandedSize: ORB_SIZE,
    collapsedSize: ORB_COLLAPSED_SIZE,
    label: "Orbe de voz da Nix",
    defaultPosition: (viewport, insets, size) => {
      const mobile = viewport.width < 768;
      return {
        x: viewport.width - size.width - (insets.right + (mobile ? 8 : 16)),
        y: viewport.height - size.height - (insets.bottom + (mobile ? 24 : 16)),
      };
    },
  });
  const machineRef = useRef(createVoiceSessionMachine());
  const monitorRef = useRef<SpeechMonitor | null>(null);
  const wakeRef = useRef<WakePhraseController | null>(null);
  const onboardingDoneRef = useRef(false);

  const syncFromMachine = useCallback(() => {
    setSessionState(machineRef.current.getState());
  }, []);

  useEffect(() => {
    setPlatform(detectPlatform());
  }, []);

  useEffect(() => {
    const onControlState = (event: Event) => {
      const detail = (event as CustomEvent<{
        status?: LiveStatus;
        screenSharing?: boolean;
        error?: string | null;
      }>).detail ?? {};
      if (detail.status) setLiveStatus(detail.status);
      if (typeof detail.screenSharing === "boolean") setScreenSharing(detail.screenSharing);
      setLiveError(detail.error ?? null);
    };
    const onAssistState = (event: Event) => {
      setAssistListening(
        Boolean((event as CustomEvent<{ listening?: boolean }>).detail?.listening)
      );
    };
    window.addEventListener("plutao:nix-live-control-state", onControlState);
    window.addEventListener("plutao:nix-assist-state", onAssistState);
    return () => {
      window.removeEventListener("plutao:nix-live-control-state", onControlState);
      window.removeEventListener("plutao:nix-assist-state", onAssistState);
    };
  }, []);

  // Máquina de estados: espelha o status REAL do NixLiveControl.
  useEffect(() => {
    const machine = machineRef.current;
    if (liveStatus === "connecting") machine.dispatch({ type: "start" });
    else if (liveStatus === "live") machine.dispatch({ type: "connected" });
    else if (liveStatus === "error") machine.dispatch({ type: "error" });
    else machine.dispatch({ type: "stop" });
    syncFromMachine();
  }, [liveStatus, syncFromMachine]);

  // Fala remota da Nix (stream WebRTC) → estados speaking/listening.
  useEffect(() => {
    const onRemoteStream = (event: Event) => {
      const stream = (event as CustomEvent<{ stream?: MediaStream | null }>).detail?.stream ?? null;
      monitorRef.current?.stop();
      monitorRef.current = null;
      if (!stream) return;
      try {
        const AudioCtx =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        const context = new AudioCtx();
        const source = context.createMediaStreamSource(stream);
        const analyser = context.createAnalyser();
        analyser.fftSize = 512;
        source.connect(analyser);
        const monitor = new SpeechMonitor(
          () => analyser,
          {
            onVoiceStart: () => {
              machineRef.current.dispatch({ type: "assistant-speech" });
              syncFromMachine();
            },
            onVoiceEnd: () => {
              machineRef.current.dispatch({ type: "assistant-finished" });
              syncFromMachine();
            },
          }
        );
        monitorRef.current = monitor;
        monitor.start();
      } catch {
        /* sem AudioContext: a orbe degrada para estados de sessão */
      }
    };
    window.addEventListener("plutao:nix-live-remote-stream", onRemoteStream);
    return () => {
      window.removeEventListener("plutao:nix-live-remote-stream", onRemoteStream);
      monitorRef.current?.stop();
      monitorRef.current = null;
    };
  }, [syncFromMachine]);

  const wakeSupported = platform?.capabilities.continuousRecognition === true;

  // Wake phrase: ativação por voz quando a sessão Live está fechada e a
  // assistência rápida não está escutando (um reconhecimento por vez).
  useEffect(() => {
    if (!wakeSupported) return;
    const liveInactive = liveStatus === "idle" || liveStatus === "error";
    const shouldListen = wakeOn && liveInactive && !assistListening;
    if (shouldListen && !wakeRef.current) {
      const recognition = createRecognition();
      if (!recognition) return;
      const controller = new WakePhraseController({
        createRecognition: () => recognition,
        onStateChange: setWakeState,
        onError: (kind) => {
          if (kind === "fatal") {
            setWakeOn(false);
            wakeRef.current = null;
            setWakeState("stopped");
          }
        },
        onActivate: (remainder) => {
          if (remainder) {
            window.dispatchEvent(
              new CustomEvent("plutao:nix-live-transcript", {
                detail: { text: remainder },
              })
            );
          } else {
            request("live-toggle");
          }
        },
      });
      wakeRef.current = controller;
      controller.start();
      return;
    }
    if (!shouldListen && wakeRef.current) {
      wakeRef.current.dispose();
      wakeRef.current = null;
      setWakeState("stopped");
    }
  }, [wakeSupported, wakeOn, liveStatus, assistListening]);

  useEffect(() => () => {
    wakeRef.current?.dispose();
    wakeRef.current = null;
  }, []);

  const refreshBattery = useCallback(() => {
    void getBatteryAdvisory().then(setBattery);
  }, []);

  const ensureOnboarding = useCallback(async () => {
    if (onboardingDoneRef.current) return;
    onboardingDoneRef.current = true;
    try {
      const outcome = await runFirstAccessOnboarding();
      setPermissions(outcome.report);
    } catch {
      /* onboarding best-effort: permissões individuais continuam disponíveis */
    }
  }, []);

  const onExpand = useCallback(() => {
    setOpen((value) => {
      const next = !value;
      if (next) {
        refreshBattery();
        void ensureOnboarding();
      }
      return next;
    });
  }, [ensureOnboarding, refreshBattery]);

  const askMicrophone = useCallback(async () => {
    const status = await requestMicrophoneAccess();
    setPermissions((current) =>
      current ? { ...current, microphone: status } : { microphone: status, notifications: "prompt" }
    );
  }, []);

  const askNotifications = useCallback(async () => {
    const status = await requestNotificationAccess();
    setPermissions((current) =>
      current ? { ...current, notifications: status } : { microphone: "prompt", notifications: status }
    );
  }, []);

  // Depois de liberar nas configurações do navegador/aparelho, relê o
  // estado real sem pedir diálogo (negado não reabre pelo site).
  const recheckPermissions = useCallback(async () => {
    try {
      setPermissions(await readVoicePermissionState());
    } catch {
      /* mantém o estado exibido */
    }
  }, []);

  const liveActive = liveStatus === "live" || liveStatus === "connecting";
  const statusLabel =
    liveError && liveStatus === "error"
      ? liveError
      : STATE_LABEL[sessionState];

  // Recolher a orbe fecha o painel (ele reabre no próximo toque).
  useEffect(() => {
    if (drag.collapsed) setOpen(false);
  }, [drag.collapsed]);

  // No /chat a voz vive no compositor (mic + Live); a orbe disputaria
  // espaço com ele. Nas outras páginas ela continua sendo a entrada.
  if (pathname === "/chat" || pathname?.startsWith("/chat/")) return null;

  // Painel acompanha a orbe arrastada sem sair da tela: abre para o lado
  // de dentro e para cima/baixo conforme a metade onde a orbe está.
  const panelStyle =
    drag.position && typeof window !== "undefined"
      ? (() => {
          const viewportWidth = window.innerWidth;
          const viewportHeight = window.innerHeight;
          const panelWidth = Math.min(320, viewportWidth - 16);
          const left = Math.min(
            Math.max(8, drag.position.x + ORB_SIZE.width - panelWidth),
            Math.max(8, viewportWidth - panelWidth - 8)
          );
          const above = drag.position.y > viewportHeight / 2;
          return above
            ? {
                left,
                bottom: viewportHeight - drag.position.y + 8,
                width: panelWidth,
                maxHeight: Math.max(160, drag.position.y - 16),
              }
            : {
                left,
                top: drag.position.y + ORB_SIZE.height + 8,
                width: panelWidth,
                maxHeight: Math.max(
                  160,
                  viewportHeight - drag.position.y - ORB_SIZE.height - 16
                ),
              };
        })()
      : undefined;

  return (
    <div
      className={`fixed z-50 ${
        drag.position
          ? ""
          : "bottom-[calc(5.75rem+env(safe-area-inset-bottom))] right-[calc(1rem+env(safe-area-inset-right))] md:bottom-6 md:right-6"
      } ${drag.dragging ? "" : "transition-[left,top] duration-200 motion-reduce:transition-none"}`}
      style={drag.style}
    >
      <span className="sr-only" role="status" aria-live="polite">
        {drag.announcement}
      </span>
      {open && !drag.collapsed && (
        <section
          data-testid="nix-voice-panel"
          aria-label="Controle de voz da Nix"
          style={panelStyle}
          className={`fixed z-50 overflow-y-auto rounded-3xl border border-[var(--border)] bg-[var(--surface)]/95 p-4 shadow-2xl shadow-black/40 backdrop-blur ${
            panelStyle
              ? ""
              : "bottom-[calc(9.75rem+env(safe-area-inset-bottom))] right-[calc(1rem+env(safe-area-inset-right))] w-[min(20rem,calc(100vw-2rem))] md:bottom-[5.5rem] md:right-6"
          }`}
        >
          <header className="flex items-start justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-[var(--text-primary)]">Voz da Nix</p>
              <p className="mt-0.5 text-[10px] text-[var(--text-muted)]">
                {platform ? platformLabel(platform.kind) : "Detectando plataforma…"}
              </p>
            </div>
            <span
              className={`mt-1 h-2.5 w-2.5 rounded-full ${
                liveStatus === "live"
                  ? "animate-pulse bg-emerald-400"
                  : liveStatus === "error"
                    ? "bg-rose-400"
                    : liveStatus === "connecting"
                      ? "animate-pulse bg-amber-300"
                      : "bg-[var(--text-muted)]"
              }`}
              aria-hidden="true"
            />
          </header>

          <p role="status" className="mt-3 rounded-xl bg-[var(--base)]/70 px-3 py-2 text-[11px] text-[var(--text-secondary)]">
            {statusLabel}
          </p>

          {battery?.message && (
            <p role="note" className="mt-2 rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-[10px] text-amber-200">
              {battery.message}
            </p>
          )}

          <div className="mt-3 flex flex-col gap-2">
            <button
              type="button"
              data-testid="nix-voice-live-action"
              onClick={() => request("live-toggle")}
              className={`rounded-xl px-3 py-2 text-xs font-semibold ${
                liveActive
                  ? "bg-rose-500/15 text-rose-200"
                  : "bg-[var(--selo)] text-[var(--base)]"
              }`}
            >
              {liveStatus === "connecting"
                ? "Conectando… toque para encerrar"
                : liveActive
                  ? "Encerrar sessão contínua"
                  : "Iniciar conversa contínua"}
            </button>

            {wakeSupported && (
              <label className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-[var(--border)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
                <span>
                  Wake phrase
                  <span className="block text-[9px] text-[var(--text-muted)]">
                    {wakeState === "listening"
                      ? "Escutando “Hey, Nix” ou “Plutão”"
                      : "Diga “Hey, Nix” ou “Plutão” para ativar"}
                  </span>
                </span>
                <input
                  type="checkbox"
                  data-testid="nix-voice-wake-toggle"
                  checked={wakeOn}
                  onChange={(event) => setWakeOn(event.target.checked)}
                  className="accent-[var(--selo)]"
                />
              </label>
            )}

            {platform?.capabilities.speechRecognition && (
              <button
                type="button"
                data-testid="nix-voice-assist-action"
                onClick={() => request("assist-toggle")}
                className="rounded-xl border border-[var(--border)] px-3 py-2 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                {assistListening ? "Parar assistência rápida" : "Assistência rápida (aperte e fale)"}
              </button>
            )}

            {liveStatus === "live" && (
              <button
                type="button"
                data-testid="nix-voice-screen-action"
                onClick={() => request("screen-toggle")}
                className="rounded-xl border border-[var(--border)] px-3 py-2 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                {screenSharing ? "Parar compartilhamento de tela" : "Compartilhar tela com a Nix"}
              </button>
            )}
          </div>

          {permissions && (
            <div className="mt-3 border-t border-[var(--border)] pt-3">
              <p className="text-[10px] font-semibold text-[var(--text-muted)]">Permissões neste dispositivo</p>
              <div className="mt-2 space-y-2 text-xs">
                {(
                  [
                    { key: "microphone", label: "Microfone", status: permissions.microphone, ask: askMicrophone, testId: "nix-voice-mic-permission" },
                    { key: "notifications", label: "Notificações", status: permissions.notifications, ask: askNotifications, testId: "nix-voice-notif-permission" },
                  ] as const
                ).map((row) => (
                  <div
                    key={row.key}
                    className="rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2"
                  >
                    <div className="flex min-h-11 items-center justify-between gap-3">
                      <span className="font-semibold text-[var(--text-primary)]">{row.label}</span>
                      {row.status === "granted" ? (
                        <span className="rounded-full bg-emerald-500/20 px-3 py-1 font-semibold text-emerald-300">
                          Autorizado
                        </span>
                      ) : row.status === "prompt" ? (
                        <button
                          type="button"
                          data-testid={row.testId}
                          onClick={() => void row.ask()}
                          className="min-h-11 rounded-full bg-[var(--selo)] px-4 font-bold text-[var(--base)]"
                        >
                          Permitir
                        </button>
                      ) : (
                        <span className="rounded-full bg-[var(--warning)]/20 px-3 py-1 font-semibold text-[var(--warning)]">
                          {row.status === "denied" ? "Bloqueado" : "Indisponível"}
                        </span>
                      )}
                    </div>
                    {row.status === "denied" || row.status === "unsupported" ? (
                      <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                        {row.key === "microphone"
                          ? row.status === "denied"
                            ? "O navegador não reabre esse diálogo pelo site. Libere o microfone nas permissões do site (cadeado na barra de endereço) e verifique de novo."
                            : "Microfone indisponível neste navegador/aparelho."
                          : notificationPermissionHelp(
                              row.status,
                              platform?.isNative === true
                            )}
                      </p>
                    ) : null}
                  </div>
                ))}
                {(permissions.microphone === "denied" ||
                  permissions.notifications === "denied") && (
                  <button
                    type="button"
                    data-testid="nix-voice-permissions-recheck"
                    onClick={() => void recheckPermissions()}
                    className="min-h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 font-semibold text-[var(--text-primary)]"
                  >
                    Verificar de novo
                  </button>
                )}
                <p className="text-[9px] text-[var(--text-muted)]">
                  A tela é compartilhada apenas por sessão, com diálogo nativo do sistema — nunca fica autorizada.
                </p>
              </div>
            </div>
          )}

          <button
            type="button"
            data-testid="nix-voice-collapse-action"
            onClick={() => drag.collapse()}
            className="mt-3 min-h-11 w-full rounded-xl border border-[var(--border)] px-3 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            Recolher orbe para a borda
          </button>
          <p className="mt-2 text-center text-[9px] text-[var(--text-muted)]">
            Arraste a orbe para mover · segure ou empurre até a borda para
            recolher · toque no recolhido para reabrir
          </p>

          <button
            type="button"
            onClick={() => setOpen(false)}
            className="mt-3 w-full rounded-xl border border-[var(--border)] px-3 py-1.5 text-[10px] text-[var(--text-muted)]"
          >
            Fechar
          </button>
        </section>
      )}

      <button
        type="button"
        ref={(element) => {
          drag.elementRef.current = element;
        }}
        data-testid="nix-voice-orb"
        data-collapsed={drag.collapsed || undefined}
        aria-label={
          drag.collapsed
            ? "Reabrir orbe de voz da Nix recolhida na borda"
            : open
              ? "Fechar controle de voz da Nix"
              : "Abrir controle de voz da Nix"
        }
        aria-expanded={drag.collapsed ? false : open}
        aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Home End"
        title="Arraste para mover · segure ou empurre até a borda para recolher"
        {...drag.handlers}
        onClick={(event) => drag.handleClick(event, onExpand)}
        className={`relative flex h-14 touch-none select-none items-center justify-center border-2 bg-[var(--surface)] shadow-xl shadow-black/30 transition-[width,border-radius,transform,box-shadow] duration-200 [-webkit-touch-callout:none] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--selo)] motion-reduce:transition-none ${
          drag.collapsed
            ? `w-11 opacity-90 ${drag.edge === "left" ? "rounded-r-full" : "rounded-l-full"}`
            : "w-14 rounded-full hover:scale-105 motion-reduce:hover:scale-100"
        } ${drag.dragging ? "cursor-grabbing shadow-2xl" : "cursor-grab"} ${
          drag.pressing && !drag.dragging ? "scale-95" : ""
        } ${RING_CLASS[sessionState]}`}
      >
        <span className="text-xl" aria-hidden="true">◍</span>
        {(liveActive || assistListening) && (
          <span
            className={`absolute -top-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-[var(--surface)] ${
              liveStatus === "error" ? "bg-rose-400" : "animate-pulse bg-emerald-400"
            }`}
            aria-hidden="true"
          />
        )}
      </button>
    </div>
  );
}
