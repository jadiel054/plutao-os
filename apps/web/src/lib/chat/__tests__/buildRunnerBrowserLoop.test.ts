import { beforeEach, describe, expect, it, vi } from "vitest";

const chatCompletionMock = vi.fn();
const computerStepMock = vi.fn();

vi.mock("@/lib/runtime/model/client", () => ({
  chatCompletion: (...args: unknown[]) => chatCompletionMock(...args),
}));
vi.mock("../computerAgentTool", () => ({
  runComputerAgentStep: (...args: unknown[]) => computerStepMock(...args),
}));
vi.mock("@/lib/computer/sessionManager", () => ({
  computerSessions: {
    durableView: async () => ({ status: "live", sessionId: "s1", controller: "agent" }),
    durableViewForBot: async () => ({ status: "live", sessionId: "s1", controller: "agent" }),
    durableControllerState: async () => "agent",
    activeFor: () => null,
  },
}));
vi.mock("../computer", () => ({
  emitComputerState: async () => undefined,
  getComputerController: async () => "agent",
  tryAcquireConversationBuild: () => true,
  releaseConversationBuild: () => undefined,
}));
vi.mock("@/lib/events/appendConversationEvent", () => ({
  emitAction: async () => undefined,
  emitObservation: async () => undefined,
}));
// Fatia B: parada dura por identidade; sem espera pendente neste loop.
// (Erro de leitura lança e vira run_state_unavailable — coberto em
// gateView.integration/computerAgentTool; aqui o foco é o loop.)
vi.mock("../computerFlow", () => ({
  getPendingLoginIntervention: async () => null,
}));

import { runChatBuildFlow } from "../buildRunner";
import { FakeRunStore } from "@/lib/runs/fakeRunStore";
import { setRunStoreForTests } from "@/lib/runs/runStore";

const MODEL = { provider: "gemini" as const, apiKey: "k", model: "m", baseUrl: "http://127.0.0.1:9" };

function computerOk(output: Record<string, unknown>) {
  return { ok: true, tool: "computer", input: "", output: JSON.stringify(output), durationMs: 0 };
}

describe("loop browser — regressão da prova Kiwify (2026-12-19)", () => {
  beforeEach(() => {
    setRunStoreForTests(new FakeRunStore());
    chatCompletionMock.mockReset();
    computerStepMock.mockReset();
  });

  it("anunciar 'próximo passo' não encerra: loop força executar e para no login", async () => {
    // Passo determinístico: abre a Kiwify e lê a tela (snapshot com Login).
    computerStepMock
      .mockResolvedValueOnce(
        computerOk({
          status: "ACTION_OK",
          pageUrl: "https://kiwify.com.br/",
          pageTitle: "Kiwify",
          page: "[0] link \"Login\" [1] link \"Preços\"",
        })
      )
      // Modelo clica em Login → tela de login → parada dura.
      .mockResolvedValueOnce(
        computerOk({
          status: "WAITING_HUMAN_LOGIN",
          pageUrl: "https://dashboard.kiwify.com.br/login",
          pageTitle: "Entrar",
          page: "[0] input \"Email\" [1] input \"Senha\"",
        })
      );
    chatCompletionMock
      // A frase exata da falha no aparelho.
      .mockResolvedValueOnce({
        content: "Próximo passo: ler o conteúdo da tela para localizar o botão de login",
        toolProposal: null,
      })
      .mockResolvedValueOnce({
        content: "",
        toolProposal: {
          name: "computer",
          input: JSON.stringify({ kind: "click", label: "Login", objective: "entrar na Kiwify e listar produtos" }),
        },
      });

    const flow = await runChatBuildFlow({
      userId: "u1",
      conversationId: "c1",
      userText: "abra a Kiwify, faça login e liste meus produtos",
      history: [],
      modelConfig: MODEL,
      mode: "browser",
      targetUrl: "https://kiwify.com.br/",
    });
    if (!flow.executed) throw new Error("esperava fluxo executado");
    // Clique determinístico em "Login" chegou à tela de login sem
    // depender do modelo anunciar passo; parou DURO no gate.
    expect(chatCompletionMock).not.toHaveBeenCalled();
    expect(computerStepMock).toHaveBeenCalledTimes(2);
    // PR-2: stepSeq monotônico por turno em cada passo do loop.
    const seqs = computerStepMock.mock.calls.map(
      (call) => (call[0] as { stepSeq?: number }).stepSeq
    );
    expect(seqs[0]).toBeTypeOf("number");
    expect(seqs[1]).toBe((seqs[0] as number) + 1);
    expect(flow.status).toBe("waiting_login");
    expect(flow.loopState).toBe("esperando_login");
    expect(flow.finalText).toContain("card seguro");
    expect(flow.finalText).not.toContain("WAITING_HUMAN_LOGIN");
  });

  it("login já no passo determinístico nem chama o modelo", async () => {
    computerStepMock.mockResolvedValueOnce(
      computerOk({
        status: "WAITING_HUMAN_LOGIN",
        pageUrl: "https://dashboard.kiwify.com.br/login",
        page: "[0] input \"Email\"",
      })
    );
    const flow = await runChatBuildFlow({
      userId: "u1",
      conversationId: "c1",
      userText: "abra a Kiwify e faça login",
      history: [],
      modelConfig: MODEL,
      mode: "browser",
      targetUrl: "https://dashboard.kiwify.com.br/login",
    });
    if (!flow.executed) throw new Error("esperava fluxo executado");
    expect(chatCompletionMock).not.toHaveBeenCalled();
    expect(flow.status).toBe("waiting_login");
  });

  it("continuação retoma o contador de stepSeq persistido, sem reusar", async () => {
    computerStepMock.mockResolvedValueOnce(
      computerOk({
        status: "WAITING_HUMAN_LOGIN",
        pageUrl: "https://dashboard.kiwify.com.br/login",
        page: "[0] input \"Email\"",
      })
    );
    const flow = await runChatBuildFlow({
      userId: "u1",
      conversationId: "c1",
      userText: "abra a Kiwify e faça login",
      history: [],
      modelConfig: MODEL,
      mode: "browser",
      targetUrl: "https://dashboard.kiwify.com.br/login",
      initialState: {
        iterations: 2,
        files: [],
        toolContextMessages: [],
        computerStepSeq: 41,
      },
    });
    if (!flow.executed) throw new Error("esperava fluxo executado");
    expect(computerStepMock).toHaveBeenCalledWith(
      expect.objectContaining({ stepSeq: 41 })
    );
  });

  it("falha determinística SESSION_LIMIT bloqueia nomeada, zero chamadas ao modelo", async () => {
    computerStepMock.mockResolvedValueOnce({
      ok: false,
      tool: "computer",
      input: "",
      error: "SESSION_LIMIT",
      message: "O computador está aberto em outra conversa sob o seu controle.",
      durationMs: 0,
    });
    const flow = await runChatBuildFlow({
      userId: "u1",
      conversationId: "c1",
      userText: "abra a Shopee e entre na minha conta",
      history: [],
      modelConfig: MODEL,
      mode: "browser",
      targetUrl: "https://shopee.com.br/",
    });
    if (!flow.executed) throw new Error("esperava fluxo executado");
    expect(chatCompletionMock).not.toHaveBeenCalled();
    expect(flow.status).toBe("blocked");
    expect(flow.loopState).toBe("bloqueado_nomeado");
    expect(flow.finalText).toContain("outra conversa");
    expect(flow.finalText).not.toContain("resposta vazia");
  });

  it("modelo vazio após passo ok: retry no principal responde com evidência", async () => {
    computerStepMock.mockResolvedValueOnce(
      computerOk({
        status: "ACTION_OK",
        pageUrl: "https://example.com/",
        pageTitle: "Example Domain",
        page: "[0] link \"More information\"",
      })
    );
    chatCompletionMock
      .mockResolvedValueOnce({ content: "", toolProposal: null })
      .mockResolvedValueOnce({
        content: "A página é “Example Domain” (https://example.com/).",
        toolProposal: null,
      });
    const flow = await runChatBuildFlow({
      userId: "u1",
      conversationId: "c1",
      userText: "abra https://example.com e me diga o título",
      history: [],
      modelConfig: MODEL,
      mode: "browser",
    });
    if (!flow.executed) throw new Error("esperava fluxo executado");
    expect(chatCompletionMock.mock.calls.length).toBe(2);
    expect(flow.status).toBe("completed");
    expect(flow.finalText).toContain("Example Domain");
  });

  it("conclusão com evidência observada encerra como completed", async () => {
    computerStepMock.mockResolvedValueOnce(
      computerOk({
        status: "ACTION_OK",
        pageUrl: "https://example.com/",
        pageTitle: "Example Domain",
        page: "[0] link \"More information\"",
      })
    );
    chatCompletionMock.mockResolvedValueOnce({
      content: "A página é “Example Domain” (https://example.com/).",
      toolProposal: null,
    });
    const flow = await runChatBuildFlow({
      userId: "u1",
      conversationId: "c1",
      userText: "abra https://example.com e me diga o título",
      history: [],
      modelConfig: MODEL,
      mode: "browser",
    });
    if (!flow.executed) throw new Error("esperava fluxo executado");
    expect(flow.status).toBe("completed");
    expect(flow.loopState).toBe("concluido_evidencia");
    expect(flow.evidence?.pageTitle).toBe("Example Domain");
  });

  it("falha repetida vira bloqueio nomeado (anti-loop), não sucesso", async () => {
    computerStepMock
      .mockResolvedValueOnce(
        computerOk({ status: "ACTION_OK", pageUrl: "https://kiwify.com.br/", page: "[0] link \"Login\"" })
      )
      .mockResolvedValue({
        ok: false,
        tool: "computer",
        input: "",
        error: "ELEMENT_NOT_FOUND",
        message: "elemento não encontrado",
        durationMs: 0,
      });
    chatCompletionMock.mockResolvedValue({
      content: "",
      toolProposal: {
        name: "computer",
        input: JSON.stringify({ kind: "click", label: "Inexistente" }),
      },
    });
    const flow = await runChatBuildFlow({
      userId: "u1",
      conversationId: "c1",
      userText: "abra a Kiwify e liste meus produtos",
      history: [],
      modelConfig: MODEL,
      mode: "browser",
      targetUrl: "https://kiwify.com.br/",
    });
    if (!flow.executed) throw new Error("esperava fluxo executado");
    expect(flow.status).toBe("blocked");
    expect(flow.loopState).toBe("bloqueado_nomeado");
    expect(flow.finalText).toContain("bloqueio");
  });
});

describe("passo determinístico sem URL é pedido novo (restos 349)", () => {
  beforeEach(() => {
    setRunStoreForTests(new FakeRunStore());
    chatCompletionMock.mockReset();
    computerStepMock.mockReset();
  });

  it("read sem URL carrega explicitNewRequest; retomada pós-login não", async () => {
    computerStepMock.mockResolvedValue(
      computerOk({
        status: "ACTION_OK",
        pageUrl: "https://example.com/",
        pageTitle: "Example Domain",
        page: '[0] link "More information"',
      })
    );
    chatCompletionMock.mockResolvedValue({
      content: "A página é “Example Domain”.",
      toolProposal: null,
    });

    const fresh = await runChatBuildFlow({
      userId: "u1",
      conversationId: "c-sem-url",
      userText: "me diga o título exato desta página",
      history: [],
      modelConfig: MODEL,
      mode: "browser",
    });
    if (!fresh.executed) throw new Error("esperava fluxo executado");
    const freshInput = JSON.parse(
      (computerStepMock.mock.calls[0][0] as { input: string }).input
    ) as { kind: string; explicitNewRequest?: boolean };
    expect(freshInput.kind).toBe("read");
    expect(freshInput.explicitNewRequest).toBe(true);

    const resumed = await runChatBuildFlow({
      userId: "u1",
      conversationId: "c-retomada",
      userText: "continue depois do login",
      history: [],
      modelConfig: MODEL,
      mode: "browser",
      resumeLivePage: true,
    });
    if (!resumed.executed) throw new Error("esperava fluxo executado");
    const resumedInput = JSON.parse(
      (computerStepMock.mock.calls[1][0] as { input: string }).input
    ) as { kind: string; explicitNewRequest?: boolean };
    expect(resumedInput.kind).toBe("read");
    expect(resumedInput.explicitNewRequest).toBeUndefined();
  });
});

describe("fluxo completo pós-bateria 2026-12-19", () => {
  beforeEach(() => {
    setRunStoreForTests(new FakeRunStore());
    chatCompletionMock.mockReset();
    computerStepMock.mockReset();
  });

  it("clique determinístico em Entrar chega ao login sem depender do modelo", async () => {
    computerStepMock
      .mockResolvedValueOnce(
        computerOk({
          status: "ACTION_OK",
          pageUrl: "https://kiwify.com.br/",
          pageTitle: "Kiwify",
          page: '[0] link "Entrar" [1] link "Preços"',
        })
      )
      .mockResolvedValueOnce(
        computerOk({
          status: "WAITING_HUMAN_LOGIN",
          pageUrl: "https://dashboard.kiwify.com.br/login",
          page: '[0] input "Email"',
        })
      );
    const flow = await runChatBuildFlow({
      userId: "u1",
      conversationId: "c1",
      userText: "abra a Kiwify e liste meus produtos e checkout, só lendo",
      history: [],
      modelConfig: MODEL,
      mode: "browser",
      targetUrl: "https://kiwify.com.br/",
    });
    if (!flow.executed) throw new Error("esperava fluxo executado");
    expect(chatCompletionMock).not.toHaveBeenCalled();
    expect(flow.status).toBe("waiting_login");
    const clickInput = JSON.parse(computerStepMock.mock.calls[1][0].input ?? computerStepMock.mock.calls[1][1] ?? "{}");
    expect(JSON.stringify(computerStepMock.mock.calls[1])).toContain("Entrar");
    void clickInput;
  });

  it("orçamento esgotado com progresso continua sozinho (continuing), sem pedir continue", async () => {
    computerStepMock.mockResolvedValue(
      computerOk({
        status: "ACTION_OK",
        pageUrl: "https://kiwify.com.br/",
        pageTitle: "Kiwify",
        page: '[0] link "Preços"',
      })
    );
    chatCompletionMock.mockResolvedValue({
      content: "",
      toolProposal: {
        name: "computer",
        input: JSON.stringify({ kind: "read", objective: "listar produtos" }),
      },
    });
    const flow = await runChatBuildFlow({
      userId: "u1",
      conversationId: "c1",
      userText: "abra a Kiwify e liste meus produtos",
      history: [],
      modelConfig: MODEL,
      mode: "browser",
      targetUrl: "https://kiwify.com.br/",
      maxIterations: 2,
    });
    if (!flow.executed) throw new Error("esperava fluxo executado");
    expect(flow.status).toBe("continuing");
    expect(flow.continuationState?.browserSlices).toBe(1);
    expect(flow.finalText).toContain("Continuando automaticamente");
    expect(flow.finalText).not.toContain("me peça para continuar");
  });

  it("erro tool-choice do modelo recupera com retry e não vaza texto cru (Wikipedia, bateria 3)", async () => {
    computerStepMock.mockResolvedValueOnce(
      computerOk({
        status: "ACTION_OK",
        pageUrl: "https://pt.wikipedia.org/wiki/Plut%C3%A3o",
        pageTitle: "Plutão",
        page: '[0] link "Artigo"',
      })
    );
    chatCompletionMock
      .mockRejectedValueOnce(new Error("Tool choice is none, but model called a tool"))
      .mockResolvedValueOnce({
        content: "A página aberta é “Plutão” na Wikipedia.",
        toolProposal: null,
      });
    const flow = await runChatBuildFlow({
      userId: "u1",
      conversationId: "c1",
      userText: "abra a Wikipedia e me diga o título da página",
      history: [],
      modelConfig: MODEL,
      mode: "browser",
      targetUrl: "https://pt.wikipedia.org/wiki/Plut%C3%A3o",
    });
    if (!flow.executed) throw new Error("esperava fluxo executado");
    expect(chatCompletionMock).toHaveBeenCalledTimes(2);
    expect(flow.finalText).toContain("Plutão");
    expect(flow.finalText).not.toContain("Tool choice");
  });
});
