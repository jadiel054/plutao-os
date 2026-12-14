import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  markFirstAccessOnboardingDone,
  requestMicrophoneAccess,
  requestNotificationAccess,
  runFirstAccessOnboarding,
  shouldRunFirstAccessOnboarding,
  VOICE_ONBOARDING_STORAGE_KEY,
  type VoicePermissionDeps,
} from "../voicePermissions";

vi.mock("@/lib/platform/platform", () => ({
  detectPlatform: () => ({
    kind: "android-apk",
    isNative: true,
    nativePlatform: "android",
    isStandalone: false,
    isMobileFormFactor: true,
    capabilities: {
      speechRecognition: false,
      continuousRecognition: false,
      displayMedia: false,
      nativeScreenShare: true,
      nativeNotifications: true,
    },
  }),
}));

function makeStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    _map: map,
  };
}

function makeDeps(
  overrides: VoicePermissionDeps = {}
): VoicePermissionDeps & { storageMap: Map<string, string> } {
  const storage = makeStorage();
  return {
    getUserMedia: vi.fn().mockResolvedValue({
      getTracks: () => [{ stop: () => undefined }],
    }),
    queryMicrophonePermission: vi.fn().mockResolvedValue("prompt"),
    notifications: vi.fn().mockResolvedValue("prompt"),
    requestNotifications: vi.fn().mockResolvedValue("granted"),
    storage,
    storageMap: storage._map,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("requestMicrophoneAccess", () => {
  it("concede e libera as trilhas imediatamente", async () => {
    let stopped = false;
    const getUserMedia = vi.fn().mockResolvedValue({
      getTracks: () => [{ stop: () => (stopped = true) }],
    });
    const status = await requestMicrophoneAccess({ getUserMedia });
    expect(status).toBe("granted");
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(stopped).toBe(true);
  });

  it("negação do usuário → denied (estado honesto)", async () => {
    const getUserMedia = vi
      .fn()
      .mockRejectedValue(new DOMException("no", "NotAllowedError"));
    expect(await requestMicrophoneAccess({ getUserMedia })).toBe("denied");
  });

  it("sem microfone físico → unsupported", async () => {
    const getUserMedia = vi
      .fn()
      .mockRejectedValue(new DOMException("none", "NotFoundError"));
    expect(await requestMicrophoneAccess({ getUserMedia })).toBe("unsupported");
  });

  it("sem mediaDevices → unsupported sem lançar", async () => {
    expect(await requestMicrophoneAccess({})).toBe("unsupported");
  });
});

describe("requestNotificationAccess", () => {
  it("propaga o estado nativo", async () => {
    expect(
      await requestNotificationAccess({ requestNotifications: async () => "granted" })
    ).toBe("granted");
    expect(
      await requestNotificationAccess({ requestNotifications: async () => "denied" })
    ).toBe("denied");
    expect(
      await requestNotificationAccess({
        requestNotifications: async () => "unsupported",
      })
    ).toBe("unsupported");
  });
});

describe("first access onboarding", () => {
  it("primeiro acesso pede mic + notificações e marca conclusão", async () => {
    const deps = makeDeps();
    expect(shouldRunFirstAccessOnboarding(deps)).toBe(true);
    const outcome = await runFirstAccessOnboarding(deps);
    expect(outcome.alreadyDone).toBe(false);
    expect(outcome.report).toEqual({
      microphone: "granted",
      notifications: "granted",
    });
    expect(deps.storageMap.get(VOICE_ONBOARDING_STORAGE_KEY)).toBe("done");
    expect(shouldRunFirstAccessOnboarding(deps)).toBe(false);
  });

  it("permissão negada no primeiro acesso é registrada e reprocessada depois", async () => {
    const deps = makeDeps({
      getUserMedia: vi
        .fn()
        .mockRejectedValue(new DOMException("no", "NotAllowedError")),
      requestNotifications: vi.fn().mockResolvedValue("denied"),
    });
    const first = await runFirstAccessOnboarding(deps);
    expect(first.report.microphone).toBe("denied");
    expect(first.report.notifications).toBe("denied");

    const retry = makeDeps();
    const second = await runFirstAccessOnboarding(retry);
    expect(second.report.microphone).toBe("granted");
    expect(second.report.notifications).toBe("granted");
  });

  it("acesso seguinte não repede permissões já concedidas", async () => {
    const deps = makeDeps({
      queryMicrophonePermission: vi.fn().mockResolvedValue("granted"),
      notifications: vi.fn().mockResolvedValue("granted"),
    });
    await runFirstAccessOnboarding(deps);
    const getUserMedia = vi.fn();
    const deps2 = makeDeps({
      queryMicrophonePermission: vi.fn().mockResolvedValue("granted"),
      notifications: vi.fn().mockResolvedValue("granted"),
      getUserMedia,
      storage: deps.storage,
    });
    const outcome = await runFirstAccessOnboarding(deps2);
    expect(outcome.alreadyDone).toBe(true);
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("storage indisponível não quebra o onboarding", async () => {
    const deps = makeDeps({ storage: undefined as never });
    delete (deps as { storage?: unknown }).storage;
    const outcome = await runFirstAccessOnboarding(deps);
    expect(outcome.report.microphone).toBe("granted");
    expect(shouldRunFirstAccessOnboarding(deps)).toBe(false);
  });

  it("marca conclusão tolera storage que lança", async () => {
    expect(() =>
      markFirstAccessOnboardingDone({
        storage: {
          getItem: () => null,
          setItem: () => {
            throw new Error("full");
          },
        },
      })
    ).not.toThrow();
  });
});
