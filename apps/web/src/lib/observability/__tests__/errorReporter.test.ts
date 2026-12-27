import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetErrorReporterForTests,
  reportServerError,
} from "@/lib/observability/errorReporter";

describe("reportServerError", () => {
  beforeEach(() => {
    __resetErrorReporterForTests();
    vi.stubEnv("ERROR_ALERT_EMAIL", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("loga estruturado com scrub de segredo e contador por fingerprint", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const err = new Error("falhou com sk-test1234567890abcdef no meio");
    const first = reportServerError("billing.checkout", err);
    const second = reportServerError("billing.checkout", err);
    expect(first.count).toBe(1);
    expect(second.count).toBe(2);
    expect(second.fingerprint).toBe(first.fingerprint);
    const line = String(spy.mock.calls[0][0]);
    expect(line).toContain("[plutao-error]");
    expect(line).not.toContain("sk-test1234567890abcdef");
    expect(line).toContain("billing.checkout");
  });

  it("warn não alerta; erro alerta 1x por janela de 15 min", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const sendAlert = vi.fn(async () => undefined);
    const err = new Error("boom");
    const warn = reportServerError("billing.webhook.signature", err, {
      severity: "warn",
      sendAlert,
      now: 1_000,
    });
    expect(warn.alerted).toBe(false);
    const a = reportServerError("auth.login", err, { sendAlert, now: 1_000 });
    const b = reportServerError("auth.login", err, { sendAlert, now: 2_000 });
    const c = reportServerError("auth.login", err, {
      sendAlert,
      now: 1_000 + 16 * 60_000,
    });
    expect(a.alerted).toBe(true);
    expect(b.alerted).toBe(false);
    expect(c.alerted).toBe(true);
    await vi.waitFor(() => expect(sendAlert).toHaveBeenCalledTimes(2));
  });

  it("sem ERROR_ALERT_EMAIL não tenta alertar e nunca lança", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = reportServerError("health.database", "string solta");
    expect(result.alerted).toBe(false);
    expect(result.count).toBe(1);
  });
});
