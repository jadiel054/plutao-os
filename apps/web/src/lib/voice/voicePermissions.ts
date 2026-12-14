/**
 * Permissões da voz da Nix — client-only.
 *
 * Primeiro acesso (sobretudo no APK): microfone e notificações são PEDIDOS
 * nativamente, uma vez, com contexto — nunca em cascata silenciosa.
 * Compartilhamento de tela NUNCA é persistido: é sempre um diálogo nativo
 * por sessão (MediaProjection no Android, getDisplayMedia no navegador).
 *
 * Falha de permissão é estado honesto ("denied"), não erro: a orbe mostra o
 * que falta e como liberar, e a sessão não inicia sem microfone.
 */

import {
  readNotificationPermissionStatus,
  requestNotificationPermissionWithStatus,
  type NotificationPermissionStatus,
} from "@/lib/notifications/capacitorNotifications";
import { detectPlatform } from "@/lib/platform/platform";

export type VoicePermissionStatus =
  | "granted"
  | "denied"
  | "prompt"
  | "unsupported";

export type VoicePermissionReport = {
  microphone: VoicePermissionStatus;
  notifications: VoicePermissionStatus;
};

export type VoicePermissionDeps = {
  getUserMedia?: (constraints: { audio: boolean }) => Promise<MediaStream>;
  queryMicrophonePermission?: () => Promise<PermissionState>;
  /** Lê o estado de notificações sem pedir. */
  notifications?: () => Promise<NotificationPermissionStatus>;
  /** Pede notificações nativamente (diálogo). */
  requestNotifications?: () => Promise<NotificationPermissionStatus>;
  storage?: {
    getItem: (key: string) => string | null;
    setItem: (key: string, value: string) => void;
  };
};

export const VOICE_ONBOARDING_STORAGE_KEY = "plutao:nix-voice-onboarding:v1";

function defaultStorage(): {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
} | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

function defaultGetUserMedia():
  | ((constraints: { audio: boolean }) => Promise<MediaStream>)
  | null {
  try {
    return typeof navigator !== "undefined"
      ? (navigator.mediaDevices?.getUserMedia.bind(navigator.mediaDevices) ?? null)
      : null;
  } catch {
    return null;
  }
}

function defaultQueryMicrophonePermission():
  | (() => Promise<PermissionState>)
  | null {
  try {
    if (typeof navigator === "undefined") return null;
    const permissions = (navigator as unknown as {
      permissions?: {
        query: (d: { name: string }) => Promise<{
          state: PermissionState;
          addEventListener?: (t: string, l: () => void) => void;
        }>;
      };
    }).permissions;
    if (!permissions?.query) return null;
    return () => permissions.query({ name: "microphone" }).then((s) => s.state);
  } catch {
    return null;
  }
}

/** Estado atual das permissões de voz, sem pedir nada. */
export async function readVoicePermissionState(
  deps: VoicePermissionDeps = {}
): Promise<VoicePermissionReport> {
  const queryMic =
    deps.queryMicrophonePermission ?? defaultQueryMicrophonePermission();
  let microphone: VoicePermissionStatus = "prompt";
  if (!deps.getUserMedia && !defaultGetUserMedia()) {
    microphone = "unsupported";
  } else if (queryMic) {
    try {
      const state = await queryMic();
      microphone =
        state === "granted" || state === "denied" ? state : "prompt";
    } catch {
      microphone = "prompt";
    }
  }

  const notifications = await (deps.notifications ??
    readNotificationPermissionStatus)();
  return {
    microphone,
    notifications: notifications as VoicePermissionStatus,
  };
}

/**
 * Pede o microfone nativamente (diálogo do navegador/SO) e LIBERA as trilhas
 * imediatamente — a sessão de verdade pede o stream próprio depois.
 */
export async function requestMicrophoneAccess(
  deps: VoicePermissionDeps = {}
): Promise<VoicePermissionStatus> {
  const getUserMedia = deps.getUserMedia ?? defaultGetUserMedia();
  if (!getUserMedia) return "unsupported";
  try {
    const stream = await getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());
    return "granted";
  } catch (error) {
    const name =
      error instanceof DOMException || error instanceof Error
        ? error.name
        : "";
    if (name === "NotFoundError" || name === "DevicesNotFoundError") {
      return "unsupported";
    }
    return "denied";
  }
}

/** Pede notificações nativamente (Android 13+ / Web Notifications). */
export async function requestNotificationAccess(
  deps: VoicePermissionDeps = {}
): Promise<VoicePermissionStatus> {
  const notifications = await (deps.requestNotifications ??
    requestNotificationPermissionWithStatus)();
  return notifications as VoicePermissionStatus;
}

export function shouldRunFirstAccessOnboarding(
  deps: VoicePermissionDeps = {}
): boolean {
  const storage = deps.storage ?? defaultStorage();
  if (!storage) return false;
  try {
    return storage.getItem(VOICE_ONBOARDING_STORAGE_KEY) !== "done";
  } catch {
    return false;
  }
}

export function markFirstAccessOnboardingDone(
  deps: VoicePermissionDeps = {}
): void {
  const storage = deps.storage ?? defaultStorage();
  if (!storage) return;
  try {
    storage.setItem(VOICE_ONBOARDING_STORAGE_KEY, "done");
  } catch {
    /* storage indisponível — pede de novo no próximo acesso */
  }
}

export type OnboardingOutcome = {
  report: VoicePermissionReport;
  platform: ReturnType<typeof detectPlatform>;
  alreadyDone: boolean;
};

/**
 * Primeiro acesso da voz: pede microfone e notificações nativamente (apenas
 * os que ainda não estão concedidos), marca a conclusão e devolve o estado
 * real. Idempotente: acessos seguintes apenas leem o estado.
 */
export async function runFirstAccessOnboarding(
  deps: VoicePermissionDeps = {}
): Promise<OnboardingOutcome> {
  const alreadyDone = !shouldRunFirstAccessOnboarding(deps);
  const platform = detectPlatform();

  const current = await readVoicePermissionState(deps);
  const report: VoicePermissionReport = { ...current };

  if (!alreadyDone || current.microphone !== "granted") {
    if (current.microphone !== "granted") {
      report.microphone = await requestMicrophoneAccess(deps);
    }
  }
  if (!alreadyDone || current.notifications !== "granted") {
    if (current.notifications !== "granted") {
      report.notifications = await requestNotificationAccess(deps);
    }
  }

  if (!alreadyDone) markFirstAccessOnboardingDone(deps);
  return { report, platform, alreadyDone };
}
