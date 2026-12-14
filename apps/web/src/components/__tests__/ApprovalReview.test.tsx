// @vitest-environment jsdom
/**
 * Revisão de aprovação (Jadiel, 2026-12-14): a barra é a única
 * entrada — card escondido até clicar em Analisar, folha abre um gate
 * por vez, decidir avança para o próximo ou fecha, fechar sem decidir
 * mantém a barra com a contagem.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React, { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PendingApprovalBar } from "@/components/PendingApprovalBar";
import {
  ApprovalReviewSheet,
  useApprovalReview,
  type ApprovalReviewGate,
  type GateResolution,
} from "@/components/ApprovalReview";
import { ApprovalsInbox } from "@/components/bots/store/ApprovalsInbox";
import { ChatTab } from "@/components/bots/store/ChatTab";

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

function makeGate(id: string, summary: string): ApprovalReviewGate {
  return {
    id,
    provider: "github",
    capability: "write",
    target: "repo",
    summary,
    contentPreview: null,
    expiresAt: null,
    detail: {
      known: true,
      does: [`Faz: ${summary}`],
      doesNot: ["Não apaga nada"],
      account: "jadiel054/plutao-os",
      reversible: "Sim, revertendo o commit",
      requestedBy: "Nix",
    },
  };
}

/** Pai mínimo com a mesma fiação dos chats: barra + folha + avanço. */
function Harness({ initial }: { initial: ApprovalReviewGate[] }) {
  const [gates, setGates] = useState(initial);
  const review = useApprovalReview(gates);
  const onResolved = (gate: ApprovalReviewGate, result: GateResolution) => {
    if (result.status === "approved") return;
    review.advanceAfter(gate.id);
    setGates((current) => current.filter((item) => item.id !== gate.id));
  };
  return (
    <div>
      <PendingApprovalBar count={gates.length} onAnalyze={() => review.open()} />
      <ApprovalReviewSheet
        gate={review.reviewGate}
        position={review.position}
        total={review.total}
        onClose={review.close}
        onResolved={onResolved}
      />
    </div>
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

describe("ApprovalReview (barra + folha)", () => {
  it("card fica escondido até clicar em Analisar; barra mostra a contagem", () => {
    render(<Harness initial={[makeGate("g1", "Abrir PR"), makeGate("g2", "Publicar anúncio")]} />);
    expect(screen.getByText(/2 tarefas precisam de análise/)).toBeDefined();
    expect(screen.queryByText("Abrir PR")).toBeNull();
    expect(screen.queryByText("Publicar anúncio")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByText("Analisar"));
    expect(screen.getByRole("dialog")).toBeDefined();
    expect(screen.getByText("Abrir PR")).toBeDefined();
    expect(screen.getByText(/1 de 2/)).toBeDefined();
    // Um por vez: o segundo continua escondido.
    expect(screen.queryByText("Publicar anúncio")).toBeNull();
    // Detalhe completo dentro da folha.
    expect(screen.getByText("O QUE FAZ")).toBeDefined();
    expect(screen.getByText("O QUE NÃO FAZ")).toBeDefined();
  });

  it("fechar sem decidir esconde o card e mantém a barra", () => {
    render(<Harness initial={[makeGate("g1", "Abrir PR")]} />);
    fireEvent.click(screen.getByText("Analisar"));
    expect(screen.getByText("Abrir PR")).toBeDefined();
    fireEvent.click(screen.getByLabelText("Fechar"));
    expect(screen.queryByText("Abrir PR")).toBeNull();
    expect(screen.getByText(/Uma tarefa precisa de análise/)).toBeDefined();
  });

  it("aprovar avança para o próximo pendente e fecha ao acabar", async () => {
    stubFetch(() => ({ ok: true, body: { ok: true, status: "executed", output: "feito" } }));
    render(<Harness initial={[makeGate("g1", "Abrir PR"), makeGate("g2", "Publicar anúncio")]} />);
    fireEvent.click(screen.getByText("Analisar"));
    await act(async () => {
      fireEvent.click(screen.getByText("Aprovar"));
    });
    // Avançou: segundo gate na folha, barra com 1 pendência.
    expect(screen.getByText("Publicar anúncio")).toBeDefined();
    expect(screen.queryByText("Abrir PR")).toBeNull();
    expect(screen.getByText(/Uma tarefa precisa de análise/)).toBeDefined();

    await act(async () => {
      fireEvent.click(screen.getByText("Recusar"));
    });
    // Acabou: folha fechada e barra some.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(/precisa de análise/)).toBeNull();
  });
});

describe("Bot Loja: barra do chat abre a folha da caixa", () => {
  it("sem card solto; Analisar no chat do bot abre o detalhe", async () => {
    const gate = {
      id: "g1",
      provider: "mercadolivre",
      capability: "publish",
      target: "produto-x",
      summary: "Publicar anúncio",
      contentPreview: null,
      status: "pending",
      missionId: null,
      createdAt: "2026-12-14T03:00:00.000Z",
      expiresAt: null,
      detail: null,
    };
    stubFetch((url) => {
      if (url.includes("/api/bots/store/chat")) {
        return { ok: true, body: { ok: true, messages: [], cards: [] } };
      }
      return { ok: true, body: { gates: [gate] } };
    });
    render(
      <div>
        <ApprovalsInbox hideBar />
        <ChatTab onOpenTab={() => {}} />
      </div>
    );
    // Barra acima do campo aparece; nenhum card solto na tela.
    expect(await screen.findByText(/Uma tarefa precisa de análise/)).toBeDefined();
    expect(screen.queryByText("Publicar anúncio")).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByText("Analisar"));
    });
    expect(await screen.findByText("Publicar anúncio")).toBeDefined();
    expect(screen.getByRole("dialog")).toBeDefined();
  });
});
