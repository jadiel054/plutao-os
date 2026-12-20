// @vitest-environment jsdom
/**
 * CARD DE INTERVENÇÃO HUMANA (Parte 2 — fluxo Manus-like; Fatia B).
 *
 * Provas: espera/motivo/objetivo vêm do gate pendente
 * (GET /api/computer/[id]/gate) — nunca de /events —; controller vem
 * da rota do computador; assumir expande o navegador real sem apagar
 * o gate; devolver tem duas saídas explícitas: "Devolver e retomar
 * tarefa" (gateOutcome=resolved) e "Devolver sem concluir"
 * (gateOutcome=keep, espera/card continuam); feedback honesto
 * inclusive aviso de navegador novo quando a sessão expirou.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ComputerInterventionCard } from "@/components/ComputerInterventionCard";
import type { PendingGateDto } from "@/lib/chat/credentialCardView";

vi.mock("@/components/RealComputerView", () => ({
  RealComputerView: () => <div data-testid="real-view-stub" />,
}));

const gateDto: PendingGateDto = {
  gate: {
    id: "gate-1",
    kind: "manual_login",
    platform: "portal",
    origin: "https://portal.test",
    accountLabel: null,
    expiresAt: "2026-12-20T03:30:00.000Z",
    createdAt: "2026-12-20T03:00:00.000Z",
    reason: "Tela de login detectada (https://portal.test/login)",
  },
  run: {
    id: "run-1",
    status: "waiting_user",
    objective: "comprar licença no portal",
    botId: "bot-1",
    conversationId: "conv-1",
  },
};

let gateOpen = true;
let controller: string = "agent";
let urls: string[] = [];
let releaseBodies: Array<Record<string, unknown>> = [];
let takeoverStatus = 200;
let releaseResume: Record<string, unknown> = { resumed: true };

function jsonResponse(status: number, body: unknown) {
  return { ok: status < 400, json: async () => body };
}

beforeEach(() => {
  gateOpen = true;
  controller = "agent";
  urls = [];
  releaseBodies = [];
  takeoverStatus = 200;
  releaseResume = { resumed: true };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      urls.push(url);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (method === "GET" && url.includes("/gate")) {
        return jsonResponse(200, gateOpen ? gateDto : { gate: null, run: null });
      }
      if (method === "GET" && url.includes("/api/computer/")) {
        return jsonResponse(200, { controller });
      }
      if (method === "POST" && body.action === "takeover") {
        if (takeoverStatus !== 200) {
          return jsonResponse(takeoverStatus, {
            error: "ACTION_INFLIGHT",
            message: "Já existe uma ação em andamento.",
          });
        }
        controller = "human";
        return jsonResponse(200, { controller: "human" });
      }
      if (method === "POST" && body.action === "release") {
        releaseBodies.push(body);
        controller = "agent";
        if (body.gateOutcome === "keep") {
          // Backend: gate continua pendente.
          return jsonResponse(200, {
            controller: "agent",
            resume: { resumed: false, reason: "gate_kept" },
          });
        }
        gateOpen = false;
        return jsonResponse(200, { controller: "agent", resume: releaseResume });
      }
      return jsonResponse(404, {});
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("ComputerInterventionCard — gate pendente (Fatia B)", () => {
  it("gate pendente → motivo e objetivo do run, botão Assumir controle, sem ler /events", async () => {
    render(<ComputerInterventionCard conversationId="conv-1" />);
    await waitFor(() => expect(screen.getByTestId("computer-intervention-card")).toBeTruthy());
    expect(screen.getByText(/login detectada/i)).toBeTruthy();
    expect(screen.getByText(/comprar licença no portal/i)).toBeTruthy();
    expect(screen.getByTestId("intervention-takeover").textContent).toContain("Assumir controle");
    expect(screen.queryByTestId("real-view-stub")).toBeNull();
    expect(urls.some((u) => u === "/api/computer/conv-1/gate")).toBe(true);
    expect(urls.some((u) => u.includes("/events"))).toBe(false);
  });

  it("sem gate pendente → card some", async () => {
    gateOpen = false;
    render(<ComputerInterventionCard conversationId="conv-1" />);
    await waitFor(() => expect(urls.some((u) => u.includes("/gate"))).toBe(true));
    expect(screen.queryByTestId("computer-intervention-card")).toBeNull();
  });

  it("takeover → expande o navegador real (humano no controle), gate continua, devolver aparece", async () => {
    render(<ComputerInterventionCard conversationId="conv-1" />);
    fireEvent.click(await screen.findByTestId("intervention-takeover"));
    await waitFor(() => expect(screen.getByTestId("real-view-stub")).toBeTruthy());
    expect(screen.getByTestId("intervention-release-open").textContent).toContain(
      "Devolver controle a Nix"
    );
    expect(screen.getByText(/você está no controle/i)).toBeTruthy();
    expect(screen.getByText(/login detectada/i)).toBeTruthy();
  });

  it("devolver e retomar: gateOutcome=resolved + contexto opcional; espera encerra, feedback fica", async () => {
    render(<ComputerInterventionCard conversationId="conv-1" />);
    fireEvent.click(await screen.findByTestId("intervention-takeover"));
    fireEvent.click(await screen.findByTestId("intervention-release-open"));
    expect(screen.getByTestId("intervention-dialog")).toBeTruthy();
    expect(screen.getByTestId("intervention-release-keep").textContent).toContain(
      "Devolver sem concluir"
    );
    fireEvent.change(screen.getByTestId("intervention-note"), {
      target: { value: "login feito — siga do dashboard" },
    });
    fireEvent.click(screen.getByTestId("intervention-release-confirm"));
    await waitFor(() => expect(screen.getByTestId("intervention-feedback")).toBeTruthy());
    expect(screen.getByTestId("intervention-feedback").textContent).toContain("Tarefa retomada");
    expect(screen.queryByTestId("real-view-stub")).toBeNull();
    expect(releaseBodies).toHaveLength(1);
    expect(releaseBodies[0]).toMatchObject({
      action: "release",
      gateOutcome: "resolved",
      context: "login feito — siga do dashboard",
    });
    // Refresh pós-devolução: gate resolvido → card some.
    await waitFor(() => expect(screen.queryByTestId("computer-intervention-card")).toBeNull());
  });

  it("devolver sem concluir: gateOutcome=keep, feedback nomeia a espera aberta e o card continua", async () => {
    render(<ComputerInterventionCard conversationId="conv-1" />);
    fireEvent.click(await screen.findByTestId("intervention-takeover"));
    fireEvent.click(await screen.findByTestId("intervention-release-open"));
    fireEvent.click(screen.getByTestId("intervention-release-keep"));
    await waitFor(() => expect(screen.getByTestId("intervention-feedback")).toBeTruthy());
    const feedback = screen.getByTestId("intervention-feedback").textContent ?? "";
    expect(feedback).toContain("sem concluir");
    expect(feedback).toContain("espera continua aberta");
    expect(releaseBodies).toHaveLength(1);
    expect(releaseBodies[0]).toMatchObject({ action: "release", gateOutcome: "keep" });
    // Gate continua: card e espera seguem na tela, dá para assumir de novo.
    expect(screen.getByTestId("computer-intervention-card")).toBeTruthy();
    expect(screen.getByText(/login detectada/i)).toBeTruthy();
    expect(await screen.findByTestId("intervention-takeover")).toBeTruthy();
    expect(screen.queryByTestId("real-view-stub")).toBeNull();
  });

  it("sessão perdida: feedback mostra o aviso honesto de navegador NOVO", async () => {
    releaseResume = {
      resumed: true,
      browserNotice:
        "A sessão do navegador remoto foi perdida (expired) — no plano Free a reconexão abre um navegador NOVO, então a tarefa CONTINUA mas a MESMA sessão NÃO foi restaurada.",
    };
    render(<ComputerInterventionCard conversationId="conv-1" />);
    fireEvent.click(await screen.findByTestId("intervention-takeover"));
    fireEvent.click(await screen.findByTestId("intervention-release-open"));
    fireEvent.click(screen.getByTestId("intervention-release-confirm"));
    await waitFor(() => expect(screen.getByTestId("intervention-feedback")).toBeTruthy());
    expect(screen.getByTestId("intervention-feedback").textContent).toContain("NÃO foi restaurada");
  });

  it("takeover recusado (ex.: outra instância) → erro mostrado, sem expandir o navegador", async () => {
    takeoverStatus = 409;
    render(<ComputerInterventionCard conversationId="conv-1" />);
    fireEvent.click(await screen.findByTestId("intervention-takeover"));
    await waitFor(() => expect(screen.getByTestId("intervention-feedback")).toBeTruthy());
    expect(screen.getByTestId("intervention-feedback").textContent).toContain("ação em andamento");
    expect(screen.queryByTestId("real-view-stub")).toBeNull();
  });
});
