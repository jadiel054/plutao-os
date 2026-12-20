/**
 * FATIA E — stop do usuário dentro do loop (buildRunner).
 * Stop registrado no servidor durante o fluxo encerra antes do
 * próximo dispatch (nenhuma ferramenta executa depois), com texto
 * nomeado e sem checkpoint/retomada automática. Stop de execução
 * ANTERIOR (updatedAt antes do início do fluxo) não barra pedido novo.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const chatCompletionMock = vi.fn();
vi.mock("@/lib/runtime/model/client", () => ({
  chatCompletion: (...args: unknown[]) => chatCompletionMock(...args),
}));

import { InMemoryStorage, resetStorage, setStorageBackend } from "@/lib/runtime/tools/storage";
import { FakeRunStore } from "@/lib/runs/fakeRunStore";
import { appendRunEvent, createRun, setRunStoreForTests } from "@/lib/runs/runStore";
import { runChatBuildFlow, STOPPED_BY_USER_TEXT } from "../buildRunner";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const CONV_ID = "22222222-2222-4222-8222-222222222222";
const MODEL = { provider: "gemini" as const, apiKey: "k", model: "m", baseUrl: "http://127.0.0.1:9" };

let store: FakeRunStore;

/** Missão ativa na conversa + stop do usuário (como a rota /stop faz). */
async function stopRunNow() {
  const run = await createRun(store, {
    userId: USER_ID,
    botId: null,
    conversationId: CONV_ID,
    objective: "tarefa em andamento",
    createdBy: "user",
  });
  await appendRunEvent(store, {
    runId: run.id,
    epoch: run.epoch,
    type: "run_stopped",
    actor: "user",
    advanceEpoch: true,
    payload: { reason: "usuário pediu para parar" },
  });
  return run;
}

beforeEach(() => {
  setStorageBackend(new InMemoryStorage());
  chatCompletionMock.mockReset();
  store = new FakeRunStore();
  setRunStoreForTests(store);
});

afterEach(() => {
  setRunStoreForTests(null);
  resetStorage();
});

describe("runChatBuildFlow — stop do usuário (Fatia E)", () => {
  it("stop durante a chamada ao modelo: ferramenta proposta NÃO executa", async () => {
    chatCompletionMock.mockImplementation(async () => {
      await stopRunNow();
      return {
        content: "",
        toolProposal: {
          name: "filesystem",
          input: JSON.stringify({ action: "write", payload: { path: "index.html", content: "<h1>oi</h1>" } }),
        },
      };
    });
    const flow = await runChatBuildFlow({
      userId: USER_ID,
      conversationId: CONV_ID,
      userText: "crie um site",
      history: [],
      modelConfig: MODEL,
    });
    if (!flow.executed) throw new Error("esperava fluxo executado");
    expect(flow.status).toBe("stopped");
    expect(flow.steps).toHaveLength(0);
    expect(flow.finalText).toBe(STOPPED_BY_USER_TEXT);
    expect(flow.finalText).not.toMatch(/checkpoint|run|epoch|gate/i);
    expect(flow.continuationState).toBeUndefined();
    expect(flow.loopState).toBe("bloqueado_nomeado");
  });

  it("stop após um passo: topo da próxima iteração encerra sem chamar o modelo de novo", async () => {
    chatCompletionMock.mockResolvedValue({
      content: "",
      toolProposal: {
        name: "filesystem",
        input: JSON.stringify({ action: "write", payload: { path: "index.html", content: "<h1>oi</h1>" } }),
      },
    });
    const flow = await runChatBuildFlow({
      userId: USER_ID,
      conversationId: CONV_ID,
      userText: "crie um site",
      history: [],
      modelConfig: MODEL,
      onStep: async () => {
        await stopRunNow();
      },
    });
    if (!flow.executed) throw new Error("esperava fluxo executado");
    expect(flow.status).toBe("stopped");
    expect(flow.steps).toHaveLength(1);
    expect(chatCompletionMock).toHaveBeenCalledTimes(1);
    expect(flow.finalText).toBe(STOPPED_BY_USER_TEXT);
    expect(flow.continuationState).toBeUndefined();
  });

  it("stop de execução anterior não barra pedido novo posterior", async () => {
    const run = await stopRunNow();
    // Parada antiga: updatedAt bem antes do início deste fluxo.
    const record = store.runs.get(run.id)!;
    record.updatedAt = new Date(Date.now() - 60_000);
    chatCompletionMock.mockResolvedValue({ content: "pronto, segui com o pedido novo", toolProposal: null });
    const flow = await runChatBuildFlow({
      userId: USER_ID,
      conversationId: CONV_ID,
      userText: "novo pedido depois do stop",
      history: [],
      modelConfig: MODEL,
    });
    if (!flow.executed) throw new Error("esperava fluxo executado");
    expect(flow.status).not.toBe("stopped");
    expect(flow.finalText).toContain("pronto, segui com o pedido novo");
  });
});
