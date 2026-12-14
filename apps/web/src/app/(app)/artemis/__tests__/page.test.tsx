// @vitest-environment jsdom
/**
 * E1+E2 ARTEMIS: a página nunca trava em "Carregando…" quando a API
 * erra, mostra summary/trace, configuração com motivo e executor
 * indisponível desabilitado na criação.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import ArtemisPage from "../page";

(globalThis as unknown as { React: typeof React }).React = React;

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock("@/components/Header", () => ({ Header: () => null }));

type FetchResult = { ok: boolean; status?: number; body: unknown };

const STATUS_BODY = {
  executors: [
    {
      id: "artemis", label: "ARTEMIS", available: false, creatable: false,
      pieces: [{ label: "ARTEMIS ligado", present: false, hint: "Ligar só com aparelho dedicado." }],
      reason: "Falta: ARTEMIS ligado.",
    },
    {
      id: "playwright", label: "Playwright", available: true, creatable: true,
      pieces: [{ label: "token de disparo do GitHub Actions", present: true, hint: "" }],
      reason: null,
    },
  ],
  health: { lastDispatchAt: null, lastActivityAt: null, activeCount: 0 },
  poller: { registered: false, note: "Sem registro de reconciliação." },
};

function stubFetch(handler: (url: string) => FetchResult) {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const result = handler(String(url));
    return { ok: result.ok, status: result.status ?? (result.ok ? 200 : 500), json: async () => result.body };
  }));
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("página de Executores", () => {
  it("erro 503 na lista mostra causa nomeada e não trava carregando", async () => {
    stubFetch((url) => {
      if (url.includes("/api/auth/me")) return { ok: true, body: {} };
      if (url.includes("/api/artemis/status")) return { ok: true, body: STATUS_BODY };
      if (url.includes("/api/gates")) return { ok: true, body: { gates: [] } };
      return { ok: false, status: 503, body: { error: "AUTOMATION_TASKS_UNAVAILABLE" } };
    });
    render(<ArtemisPage />);
    expect(await screen.findByText(/indisponível no servidor agora \(503\)/)).toBeTruthy();
    expect(screen.queryByLabelText("Carregando")).toBeNull();
    expect(screen.getByText(/Falta: ARTEMIS ligado/)).toBeTruthy();
  });

  it("mostra summary, trace e estado traduzido; indisponível desabilitado", async () => {
    stubFetch((url) => {
      if (url.includes("/api/auth/me")) return { ok: true, body: {} };
      if (url.includes("/api/artemis/status")) return { ok: true, body: STATUS_BODY };
      if (url.includes("/api/gates")) return { ok: true, body: { gates: [] } };
      return {
        ok: true,
        body: {
          tasks: [{
            id: "t1", executor: "playwright", prompt: "Coletar preços", deviceSerial: "browser-runner",
            status: "done", githubRunId: "42", gateId: "g1", traceUrl: "https://example.com/trace",
            summary: "Coleta concluída com 3 preços.", error: null,
            createdAt: "2026-12-14T01:00:00Z", updatedAt: "2026-12-14T01:05:00Z",
          }],
        },
      };
    });
    render(<ArtemisPage />);
    expect(await screen.findByText("Coleta concluída com 3 preços.")).toBeTruthy();
    expect(screen.getByText("Concluída")).toBeTruthy();
    expect(screen.getByText("Ver trace/evidence")).toBeTruthy();
    const select = screen.getByLabelText("Executor da nova execução") as HTMLSelectElement;
    const artemisOption = [...select.options].find((option) => option.value === "artemis");
    expect(artemisOption?.disabled).toBe(true);
  });
});
