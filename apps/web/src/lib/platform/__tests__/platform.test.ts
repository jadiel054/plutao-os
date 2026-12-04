import { describe, expect, it } from "vitest";
import {
  classifyPlatform,
  platformLabel,
  type PlatformProbe,
} from "../platform";

function baseProbe(overrides: Partial<PlatformProbe> = {}): PlatformProbe {
  return {
    isNative: false,
    nativePlatform: "web",
    standalone: false,
    coarsePointer: false,
    narrowViewport: false,
    hasSpeechRecognition: true,
    hasDisplayMedia: true,
    ...overrides,
  };
}

describe("classifyPlatform", () => {
  it("classifica APK Android com capacidades nativas e sem Web Speech", () => {
    const info = classifyPlatform(
      baseProbe({ isNative: true, nativePlatform: "android" })
    );
    expect(info.kind).toBe("android-apk");
    expect(info.isNative).toBe(true);
    expect(info.nativePlatform).toBe("android");
    expect(info.capabilities.nativeScreenShare).toBe(true);
    expect(info.capabilities.nativeNotifications).toBe(true);
    expect(info.capabilities.speechRecognition).toBe(false);
    expect(info.capabilities.displayMedia).toBe(false);
  });

  it("classifica APK iOS como nativo sem MediaProjection", () => {
    const info = classifyPlatform(
      baseProbe({ isNative: true, nativePlatform: "ios" })
    );
    expect(info.kind).toBe("ios-apk");
    expect(info.capabilities.nativeScreenShare).toBe(false);
    expect(info.capabilities.nativeNotifications).toBe(true);
  });

  it("classifica PWA standalone instalável com capacidades de navegador", () => {
    const info = classifyPlatform(baseProbe({ standalone: true }));
    expect(info.kind).toBe("pwa");
    expect(info.isNative).toBe(false);
    expect(info.capabilities.speechRecognition).toBe(true);
    expect(info.capabilities.displayMedia).toBe(true);
    expect(info.capabilities.nativeScreenShare).toBe(false);
  });

  it("classifica navegador móvel por ponteiro grosseiro", () => {
    const info = classifyPlatform(baseProbe({ coarsePointer: true }));
    expect(info.kind).toBe("mobile-web");
    expect(info.isMobileFormFactor).toBe(true);
  });

  it("classifica navegador móvel por viewport estreito mesmo sem toque", () => {
    const info = classifyPlatform(baseProbe({ narrowViewport: true }));
    expect(info.kind).toBe("mobile-web");
  });

  it("classifica desktop web quando não há sinal de mobile/standalone", () => {
    const info = classifyPlatform(baseProbe());
    expect(info.kind).toBe("desktop-web");
    expect(info.isMobileFormFactor).toBe(false);
  });

  it("navegador sem SpeechRecognition declara capacidades de voz ausentes (fail-closed)", () => {
    const info = classifyPlatform(baseProbe({ hasSpeechRecognition: false }));
    expect(info.capabilities.speechRecognition).toBe(false);
    expect(info.capabilities.continuousRecognition).toBe(false);
  });
});

describe("platformLabel", () => {
  it("rotula cada plataforma em pt-BR", () => {
    expect(platformLabel("android-apk")).toContain("Android");
    expect(platformLabel("ios-apk")).toContain("iOS");
    expect(platformLabel("pwa")).toContain("PWA");
    expect(platformLabel("mobile-web")).toContain("móvel");
    expect(platformLabel("desktop-web")).toContain("desktop");
  });
});
