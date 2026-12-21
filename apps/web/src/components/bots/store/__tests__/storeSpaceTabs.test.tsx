// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ApprovalsInbox } from "@/components/bots/store/ApprovalsInbox";
import { ChatTab } from "@/components/bots/store/ChatTab";
import { ComputerTab } from "@/components/bots/store/ComputerTab";
import { WriteGateCard } from "@/components/WriteGateCard";

(globalThis as unknown as { React: typeof React }).React = React;

vi.mock("@/lib/notifications/notifyService", () => ({
  dispatchAppNotification: vi.fn(async () => {}),
}));

type FetchResult = { ok: boolean; status?: number; body: unknown };
type FetchHandler = (url: string, init?: RequestInit) => FetchResult;

function stubFetch(handler: FetchHandler) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const result = handler(String(url), init);
      return {
        ok: result.ok,
        status: result.status ?? (result.ok ? 200 : 500),
        json: async () => result.body,
      };
    })
  );
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("ComputerTab", () => {
  it("mostra estado honesto quando a migration ainda não foi aplicada", async () => {
    stubFetch(() => ({
      ok: true,
      body: {
        ok: true,
        tableExists: false,
        activeRunKey: null,
        events: [],
        nextSlot: {
          slotId: "ranking",
          label: "Ranking + roteiros (14h)",
          atIso: "2026-12-13T17:00:00.000Z",
        },
      },
    }));
    render(<ComputerTab />);
    expect(
      await screen.findByText(/Computador ainda não ativado \(migration pendente\)/)
    ).toBeDefined();
    expect(screen.getByText(/Próxima rodada:/)).toBeDefined();
    expect(screen.getByText("Nenhuma sessão ainda")).toBeDefined();
  });

  it("rodada ativa: selo ao vivo, linha do tempo e screenshot", async () => {
    stubFetch(() => ({
      ok: true,
      body: {
        ok: true,
        tableExists: true,
        activeRunKey: "run-1",
        events: [
          {
            id: "e1",
            runKey: "run-1",
            slot: "ranking",
            kind: "round_started",
            title: "Rodada começou",
            detail: {},
            createdAt: "2026-12-12T17:00:00.000Z",
            screenshotDataUrl: null,
          },
          {
            id: "e2",
            runKey: "run-1",
            slot: "ranking",
            kind: "screenshot",
            title: "Navegador aberto",
            detail: { url: "https://example.com" },
            createdAt: "2026-12-12T17:00:10.000Z",
            screenshotDataUrl: "data:image/png;base64,AAAA",
          },
        ],
        nextSlot: {
          slotId: "closing",
          label: "Fechamento (19h)",
          atIso: "2026-12-12T22:00:00.000Z",
        },
      },
    }));
    render(<ComputerTab />);
    expect(await screen.findByText("Rodando agora")).toBeDefined();
    expect(screen.getByText(/ao vivo com atraso de poucos segundos/i)).toBeDefined();
    expect(screen.getByText(/Rodada começou/)).toBeDefined();
    const img = screen.getByAltText(/Screenshot do computador do Bot Loja/);
    expect(img.getAttribute("src")).toBe("data:image/png;base64,AAAA");
  });
});

describe("ChatTab", () => {
  it("envia, mostra reação sobreposta, resposta e card com callback", async () => {
    const onOpenTab = vi.fn();
    stubFetch((url, init) => {
      if (init?.method === "POST") {
        return {
          ok: true,
          body: {
            ok: true,
            userMessage: {
              id: "m1",
              role: "user",
              content: "como foi a rodada?",
              createdAt: "2026-12-12T17:05:00.000Z",
              reactions: [],
            },
            reply: {
              id: "m2",
              role: "assistant",
              content: "Foi boa: 80 coletados.",
              createdAt: "2026-12-12T17:05:05.000Z",
              reactions: [],
            },
            reaction: "🔥",
          },
        };
      }
      return {
        ok: true,
        body: {
          ok: true,
          messages: [],
          cards: [
            {
              runKey: "run-1",
              slot: "ranking",
              status: "done",
              startedAt: "2026-12-12T17:00:00.000Z",
              finishedAt: "2026-12-12T17:03:00.000Z",
              summary: "Top 5 pronto",
              screenshotDataUrl: null,
            },
          ],
        },
      };
    });
    render(<ChatTab onOpenTab={onOpenTab} />);
    expect(await screen.findByText("Top 5 pronto")).toBeDefined();
    fireEvent.click(screen.getByText("Ver no Computador"));
    expect(onOpenTab).toHaveBeenCalledWith("computador");

    fireEvent.change(screen.getByPlaceholderText(/Mensagem para o Bot Loja/), {
      target: { value: "como foi a rodada?" },
    });
    fireEvent.click(screen.getByLabelText("Enviar mensagem"));
    expect(await screen.findByText("Foi boa: 80 coletados.")).toBeDefined();
    expect(screen.getByLabelText(/Reação do Bot Loja: 🔥/)).toBeDefined();
  });

  it("login manual: card seguro e assumir (intervenção) lado a lado (restos 347)", async () => {
    stubFetch((url) => {
      if (url.includes("/gate")) {
        return {
          ok: true,
          body: {
            gate: {
              id: "gate-1",
              kind: "manual_login",
              platform: "www.mercadolivre.com.br",
              origin: "https://www.mercadolivre.com.br",
              accountLabel: null,
              expiresAt: null,
              createdAt: "2026-12-20T00:00:00.000Z",
              reason:
                "A sessão do navegador caiu antes de abrir o login do Mercado Livre. Login manual direto no navegador, sem guardar nem automatizar nada.",
            },
            run: {
              id: "run-1",
              status: "waiting_user",
              objective: "entrar no Mercado Livre",
              botId: "bot-loja",
              conversationId: "conv-loja",
            },
          },
        };
      }
      if (url.includes("/api/computer/")) {
        return { ok: true, body: { controller: "agent" } };
      }
      if (url.includes("/api/gates")) return { ok: true, body: { gates: [] } };
      return {
        ok: true,
        body: {
          ok: true,
          conversationId: "conv-loja",
          bot: { id: "bot-loja" },
          messages: [],
          cards: [],
        },
      };
    });
    render(<ChatTab onOpenTab={vi.fn()} />);
    expect(await screen.findByTestId("secure-credential-card")).toBeDefined();
    expect(await screen.findByTestId("computer-intervention-card")).toBeDefined();
    expect(screen.getByTestId("intervention-takeover")).toBeDefined();
    expect(screen.getByText(/Pause e assuma pelo botão abaixo/)).toBeDefined();
    // Manual: nenhum campo de senha/método no card seguro.
    expect(screen.queryByTestId("credential-password")).toBeNull();
    expect(screen.queryByTestId("credential-method-password")).toBeNull();
  });

  it("erro 502 mantém a mensagem na tela e o retry funciona", async () => {
    let posts = 0;
    stubFetch((url, init) => {
      if (init?.method === "POST") {
        posts += 1;
        if (posts === 1) {
          return {
            ok: false,
            status: 502,
            body: {
              ok: false,
              code: "MODEL_UNAVAILABLE",
              message: "Modelo indisponível agora.",
            },
          };
        }
        return {
          ok: true,
          body: {
            ok: true,
            userMessage: {
              id: "m1",
              role: "user",
              content: "oi bot",
              createdAt: "2026-12-12T17:05:00.000Z",
              reactions: [],
            },
            reply: {
              id: "m2",
              role: "assistant",
              content: "Oi! Voltei.",
              createdAt: "2026-12-12T17:05:05.000Z",
              reactions: [],
            },
            reaction: null,
          },
        };
      }
      return { ok: true, body: { ok: true, messages: [], cards: [] } };
    });
    render(<ChatTab onOpenTab={vi.fn()} />);
    await screen.findByText(/Nenhuma conversa ainda/);
    fireEvent.change(screen.getByPlaceholderText(/Mensagem para o Bot Loja/), {
      target: { value: "oi bot" },
    });
    fireEvent.click(screen.getByLabelText("Enviar mensagem"));
    expect(await screen.findByText(/Modelo indisponível agora/)).toBeDefined();
    // A mensagem do usuário continua na tela.
    expect(screen.getByText("oi bot")).toBeDefined();
    fireEvent.click(screen.getByText("Tentar de novo"));
    expect(await screen.findByText("Oi! Voltei.")).toBeDefined();
    expect(posts).toBe(2);
  });
});

describe("ApprovalsInbox + WriteGateCard expiresAt", () => {
  it("sem gates não renderiza nada", async () => {
    stubFetch(() => ({ ok: true, body: { gates: [] } }));
    const { container } = render(<ApprovalsInbox />);
    // Espera o fetch resolver.
    await act(async () => {});
    expect(container.textContent).toBe("");
  });

  it("com gate mostra só a barra; card e contagem só depois do Analisar", async () => {
    stubFetch(() => ({
      ok: true,
      body: {
        gates: [
          {
            id: "g1",
            provider: "mercadolivre",
            capability: "publish",
            target: "produto-x",
            summary: "Publicar anúncio",
            contentPreview: null,
            status: "pending",
            missionId: null,
            createdAt: "2026-12-12T17:00:00.000Z",
            expiresAt: new Date(Date.now() + 90_000).toISOString(),
          },
        ],
      },
    }));
    render(<ApprovalsInbox />);
    // Barra é a única entrada: nenhum card solto antes do Analisar.
    expect(await screen.findByText(/Uma tarefa precisa de análise/)).toBeDefined();
    expect(screen.queryByText("Publicar anúncio")).toBeNull();
    fireEvent.click(screen.getByText("Analisar"));
    expect(screen.getByText("Publicar anúncio")).toBeDefined();
    expect(screen.getByText(/expira em 01:(29|30)/)).toBeDefined();
  });

  it("gate expirado desabilita os botões; sem expiresAt não há contagem", () => {
    const { rerender } = render(
      <WriteGateCard
        gateId="g2"
        provider="github"
        capability="write"
        target="repo"
        summary="Abrir PR"
        expiresAt={new Date(Date.now() - 1_000).toISOString()}
      />
    );
    expect(screen.getByText("expirado")).toBeDefined();
    expect((screen.getByText("Aprovar") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByText("Recusar") as HTMLButtonElement).disabled).toBe(true);

    rerender(
      <WriteGateCard
        gateId="g3"
        provider="github"
        capability="write"
        target="repo"
        summary="Abrir PR"
      />
    );
    expect(screen.queryByText(/expira em/)).toBeNull();
    expect((screen.getByText("Aprovar") as HTMLButtonElement).disabled).toBe(false);
  });
});
