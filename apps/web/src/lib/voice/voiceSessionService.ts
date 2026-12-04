/**
 * Ponte JS do serviço em segundo plano da sessão de voz (Android).
 *
 * No APK, a sessão Live mantém o microfone aberto; o WebView sozinho não
 * garante o processo em segundo plano. O NixVoicePlugin (nativo) sobe um
 * serviço foreground tipo "microphone" com notificação persistente — indicação
 * visível exigida pelo Android — e o derruba quando a sessão encerra.
 *
 * Fail-closed e silencioso fora do Android nativo: as funções são no-op
 * (false) e nunca derrubam a sessão por falha do serviço.
 */

import { Capacitor, registerPlugin } from "@capacitor/core";

type NixVoicePluginLike = {
  startVoiceSession(): Promise<{ started: boolean }>;
  stopVoiceSession(): Promise<{ stopped: boolean }>;
};

const NixVoice = registerPlugin<NixVoicePluginLike>("NixVoicePlugin");

export function isAndroidNative(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";
  } catch {
    return false;
  }
}

/** Sobe o serviço foreground; true quando o serviço realmente iniciou. */
export async function startVoiceBackgroundService(): Promise<boolean> {
  if (!isAndroidNative()) return false;
  try {
    const result = await NixVoice.startVoiceSession();
    return result?.started === true;
  } catch {
    return false;
  }
}

/** Encerra o serviço foreground e remove a notificação persistente. */
export async function stopVoiceBackgroundService(): Promise<boolean> {
  if (!isAndroidNative()) return false;
  try {
    const result = await NixVoice.stopVoiceSession();
    return result?.stopped === true;
  } catch {
    return false;
  }
}
