import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";

type ScreenFrame = { dataUrl: string };
type ScreenSharePlugin = {
  startCapture(): Promise<{ started: boolean }>;
  stopCapture(): Promise<{ stopped: boolean }>;
  addListener(eventName: "screenFrame", listener: (event: ScreenFrame) => void): Promise<PluginListenerHandle>;
  addListener(eventName: "screenShareEnded", listener: () => void): Promise<PluginListenerHandle>;
};

const ScreenShare = registerPlugin<ScreenSharePlugin>("ScreenSharePlugin");

export async function startNativeScreenShare(
  onFrame: (dataUrl: string) => void,
  onEnded?: () => void
): Promise<PluginListenerHandle> {
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== "android") {
    throw new Error("MediaProjection está disponível somente no aplicativo Android.");
  }
  const frameListener = await ScreenShare.addListener("screenFrame", ({ dataUrl }) => {
    if (typeof dataUrl === "string" && dataUrl.startsWith("data:image/jpeg;base64,")) onFrame(dataUrl);
  });
  const endListener = await ScreenShare.addListener("screenShareEnded", () => onEnded?.());
  try {
    const result = await ScreenShare.startCapture();
    if (!result.started) throw new Error("O Android não iniciou a captura de tela.");
    return { remove: async () => { await Promise.all([frameListener.remove(), endListener.remove()]); } };
  } catch (error) {
    await Promise.all([frameListener.remove(), endListener.remove()]);
    throw error;
  }
}

export async function stopNativeScreenShare(): Promise<void> {
  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android") {
    await ScreenShare.stopCapture();
  }
}
