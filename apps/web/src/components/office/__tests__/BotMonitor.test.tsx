// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { BotMonitor } from "@/components/office/BotMonitor";

(globalThis as unknown as { React: typeof React }).React = React;

const realViewProps: Array<Record<string, unknown>> = [];
vi.mock("@/components/RealComputerView", () => ({
  RealComputerView: (props: Record<string, unknown>) => {
    realViewProps.push(props);
    return <div data-testid="real-view-stub" />;
  },
}));

const bot = { id: "bot1", name: "Bot Loja" };

function monitorPayload(status: string, sessionId: string | null = null) {
  return {
    bot: { id: "bot1", name: "Bot Loja", isArchived: false },
    chat: { id: "conv1", title: "Computador de Bot Loja", updatedAt: null },
    computer: {
      status,
      controller: "agent",
      sessionId,
      conversationId: sessionId ? "conv1" : null,
      botId: sessionId ? "bot1" : null,
      activeElsewhere: false,
      unitsUsed: 0,
      unitsBudget: 9960,
      error: null,
      persist: { mode: "neon", degraded: false },
      streamUrl: null,
      sessionUrl: null,
    },
    sessionError: null,
    mission: null,
    childMissions: [],
  };
}

type FetchCall = { url: string; method: string };
let calls: FetchCall[] = [];
let monitorStatus = "offline";
let deleteResponse: { ok: boolean; status: number; body: unknown } = {
  ok: true,
  status: 200,
  body: { computer: monitorPayload("offline").computer, chat: null },
};

beforeEach(() => {
  realViewProps.length = 0;
  calls = [];
  monitorStatus = "offline";
  deleteResponse = {
    ok: true,
    status: 200,
    body: { computer: monitorPayload("offline").computer, chat: null },
  };
  vi.stubGlobal("confirm", vi.fn(() => true));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ url: String(url), method });
      if (String(url).endsWith("/monitor")) {
        return { ok: true, status: 200, json: async () => monitorPayload(monitorStatus, monitorStatus === "offline" ? null : "s1") };
      }
      if (method === "POST") {
        monitorStatus = "ready";
        return {
          ok: true,
          status: 200,
          json: async () => ({ computer: monitorPayload("ready", "s1").computer, chat: monitorPayload("ready", "s1").chat }),
        };
      }
      if (method === "DELETE") {
        if (deleteResponse.ok) monitorStatus = "offline";
        return { ok: deleteResponse.ok, status: deleteResponse.status, json: async () => deleteResponse.body };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("BotMonitor — estado único do computador", () => {
  it("desligado: selo e corpo concordam, sem 'sem sessão ativa' + 'ocioso'", async () => {
    render(<BotMonitor bot={bot} />);
    await waitFor(() => expect(screen.getByTestId("monitor-session-status").textContent).toBe("desligado"));
    expect(screen.getByText(/Computador desligado/)).toBeTruthy();
    expect(screen.queryByText(/sem sessão ativa/)).toBeNull();
    expect(screen.queryByText(/ocioso/)).toBeNull();
    expect(screen.getByTestId("monitor-session-start")).toBeTruthy();
  });

  it("ligar: resposta da ação entra na hora (conectado + tela), sem aviso contraditório", async () => {
    render(<BotMonitor bot={bot} />);
    await waitFor(() => screen.getByTestId("monitor-session-start"));
    fireEvent.click(screen.getByTestId("monitor-session-start"));
    await waitFor(() => expect(screen.getByTestId("monitor-session-status").textContent).toBe("conectado"));
    expect(screen.getByTestId("real-view-stub")).toBeTruthy();
    expect(screen.queryByText(/sem sessão ativa/)).toBeNull();
    expect(screen.queryByText(/Computador desligado/)).toBeNull();
  });

  it("encerrar quando já estava desligado (404) limpa o estado", async () => {
    monitorStatus = "ready";
    deleteResponse = {
      ok: false,
      status: 404,
      body: { error: "SESSION_NOT_FOUND", message: "Nenhuma sessão ativa." },
    };
    render(<BotMonitor bot={bot} />);
    await waitFor(() => screen.getByTestId("monitor-session-stop"));
    // A sessão expirou no servidor entre a leitura e o clique.
    monitorStatus = "offline";
    fireEvent.click(screen.getByTestId("monitor-session-stop"));
    fireEvent.click(screen.getByTestId("monitor-session-stop-confirm"));
    await waitFor(() => expect(screen.getByText(/já estava desligado/)).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("monitor-session-status").textContent).toBe("desligado"));
    expect(screen.queryByTestId("real-view-stub")).toBeNull();
  });

  it("inicializando: quadro já monta na conversa da sessão com knownStatus (sem esperar ready)", async () => {
    monitorStatus = "creating";
    render(<BotMonitor bot={bot} />);
    await waitFor(() => expect(screen.getByTestId("real-view-stub")).toBeTruthy());
    const props = realViewProps[realViewProps.length - 1]!;
    expect(props.conversationId).toBe("conv1");
    expect(props.knownStatus).toBe("creating");
  });

  it("erro de sessão mostra causa simples e Tentar de novo", async () => {
    monitorStatus = "error";
    render(<BotMonitor bot={bot} />);
    await waitFor(() => expect(screen.getByTestId("monitor-session-status").textContent).toBe("erro"));
    expect(screen.getByTestId("monitor-session-start").textContent).toMatch(/Tentar de novo/);
  });
});
