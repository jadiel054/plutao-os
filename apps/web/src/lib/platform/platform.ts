/**
 * Detecção central de plataforma do Plutão OS — client-only.
 *
 * Fonte ÚNICA de verdade para "onde o sistema está rodando". Todos os módulos
 * de voz, notificações e compartilhamento de tela consultam daqui em vez de
 * espalhar `Capacitor.isNativePlatform()` e heurísticas de UA pelo código.
 *
 * Fail-closed: qualquer leitura de ambiente que falhe retorna a variante web
 * mais conservadora (sem capacidades extras), nunca lança.
 */

import { Capacitor } from "@capacitor/core";

export type PlatformKind =
  | "android-apk"
  | "ios-apk"
  | "pwa"
  | "desktop-web"
  | "mobile-web";

export type PlatformCapabilities = {
  /** Reconhecimento de fala (Web Speech API) disponível. */
  speechRecognition: boolean;
  /** Reconhecimento contínuo (wake phrase) — exige SpeechRecognition contínuo. */
  continuousRecognition: boolean;
  /** Captura de tela via getDisplayMedia (desktop/PWA em navegador compatível). */
  displayMedia: boolean;
  /** Captura nativa Android via MediaProjection (plugin ScreenSharePlugin). */
  nativeScreenShare: boolean;
  /** Notificações locais nativas (Android APK). */
  nativeNotifications: boolean;
};

export type PlatformInfo = {
  kind: PlatformKind;
  isNative: boolean;
  /** Nome bruto da plataforma Capacitor ("android" | "ios" | "web"). */
  nativePlatform: "android" | "ios" | "web";
  /** Instalado como PWA (display-mode standalone) — sem ser APK nativo. */
  isStandalone: boolean;
  /** Tela/form-factor mobile (largura fina ou apontador grosseiro). */
  isMobileFormFactor: boolean;
  capabilities: PlatformCapabilities;
};

export type PlatformProbe = {
  isNative: boolean;
  nativePlatform: string;
  standalone: boolean;
  coarsePointer: boolean;
  narrowViewport: boolean;
  hasSpeechRecognition: boolean;
  hasDisplayMedia: boolean;
};

/**
 * Lê o ambiente real de forma tolerante. Separado da classificação para ser
 * testável: os testes injetam probes sem precisar de jsdom/Capacitor reais.
 */
export function probeEnvironment(): PlatformProbe {
  const probe: PlatformProbe = {
    isNative: false,
    nativePlatform: "web",
    standalone: false,
    coarsePointer: false,
    narrowViewport: false,
    hasSpeechRecognition: false,
    hasDisplayMedia: false,
  };
  try {
    probe.isNative = Capacitor.isNativePlatform();
    probe.nativePlatform = Capacitor.getPlatform();
  } catch {
    /* Capacitor indisponível (SSR/testes) — permanece web */
  }
  try {
    if (typeof window !== "undefined") {
      probe.standalone =
        window.matchMedia?.("(display-mode: standalone)").matches === true ||
        (window as unknown as { navigator?: { standalone?: boolean } }).navigator
          ?.standalone === true;
      probe.coarsePointer =
        window.matchMedia?.("(pointer: coarse)").matches === true;
      probe.narrowViewport = window.innerWidth <= 820;
      const w = window as unknown as {
        SpeechRecognition?: unknown;
        webkitSpeechRecognition?: unknown;
        navigator?: { mediaDevices?: { getDisplayMedia?: unknown } };
      };
      probe.hasSpeechRecognition = Boolean(
        w.SpeechRecognition ?? w.webkitSpeechRecognition
      );
      probe.hasDisplayMedia = Boolean(
        w.navigator?.mediaDevices?.getDisplayMedia
      );
    }
  } catch {
    /* ambiente sem DOM — permanece conservador */
  }
  return probe;
}

export function classifyPlatform(probe: PlatformProbe): PlatformInfo {
  const isAndroidNative = probe.isNative && probe.nativePlatform === "android";
  const isIosNative = probe.isNative && probe.nativePlatform === "ios";
  const isNative = probe.isNative && (isAndroidNative || isIosNative);

  let kind: PlatformKind;
  if (isAndroidNative) kind = "android-apk";
  else if (isIosNative) kind = "ios-apk";
  else if (probe.standalone) kind = "pwa";
  else if (probe.coarsePointer || probe.narrowViewport) kind = "mobile-web";
  else kind = "desktop-web";

  const capabilities: PlatformCapabilities = {
    speechRecognition: !isNative && probe.hasSpeechRecognition,
    continuousRecognition: !isNative && probe.hasSpeechRecognition,
    displayMedia: !isNative && probe.hasDisplayMedia,
    nativeScreenShare: isAndroidNative,
    nativeNotifications: isAndroidNative || isIosNative,
  };

  return {
    kind,
    isNative,
    nativePlatform: isAndroidNative
      ? "android"
      : isIosNative
        ? "ios"
        : "web",
    isStandalone: probe.standalone,
    isMobileFormFactor: probe.coarsePointer || probe.narrowViewport,
    capabilities,
  };
}

/** Detecta a plataforma atual. Nunca lança; fallback é desktop web conservador. */
export function detectPlatform(): PlatformInfo {
  return classifyPlatform(probeEnvironment());
}

/** Rótulo em pt-BR para exibição na UI. */
export function platformLabel(kind: PlatformKind): string {
  switch (kind) {
    case "android-apk":
      return "Aplicativo Android";
    case "ios-apk":
      return "Aplicativo iOS";
    case "pwa":
      return "Aplicativo instalado (PWA)";
    case "mobile-web":
      return "Navegador móvel";
    case "desktop-web":
      return "Navegador de desktop";
  }
}
