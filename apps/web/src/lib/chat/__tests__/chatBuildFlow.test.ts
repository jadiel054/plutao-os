import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  dispatchChatBuildTool,
  extractBuildFiles,
  humanizeComputerToolOutput,
  runChatBuildFlow,
  scrubRawComputerJson,
} from "../buildRunner";
import { InMemoryStorage, setStorageBackend, resetStorage } from "@/lib/runtime/tools/storage";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const CONV_ID = "22222222-2222-4222-8222-222222222222";

describe("Chat Build Runtime (criação na conversa, sem missão)", () => {
  beforeEach(() => {
    setStorageBackend(new InMemoryStorage());
  });

  afterEach(() => {
    resetStorage();
  });

  it("cria arquivos no sandbox da conversa via tool filesystem (namespace da conversa)", async () => {
    const write = await dispatchChatBuildTool({
      name: "filesystem",
      input: JSON.stringify({ action: "write", payload: { path: "index.html", content: "<h1>Padaria</h1>" } }),
      userId: USER_ID,
      conversationId: CONV_ID,
    });
    expect(write.ok).toBe(true);

    const list = await dispatchChatBuildTool({
      name: "filesystem",
      input: JSON.stringify({ action: "list", payload: { path: "." } }),
      userId: USER_ID,
      conversationId: CONV_ID,
    });
    expect(list.ok).toBe(true);
    if (!list.ok) throw new Error("list falhou");
    const entries = (JSON.parse(list.output) as { entries: Array<{ name: string }> }).entries;
    expect(entries.some((e) => e.name === "index.html")).toBe(true);
  });

  it("segurança preservada: '/' é rejeitado e '../' bloqueado no fluxo de criação", async () => {
    const abs = await dispatchChatBuildTool({
      name: "filesystem",
      input: JSON.stringify({ action: "list", payload: { path: "/" } }),
      userId: USER_ID,
      conversationId: CONV_ID,
    });
    expect(abs.ok).toBe(false);
    if (!abs.ok) expect(abs.error).toBe("PATH_OUTSIDE_SANDBOX");

    const traversal = await dispatchChatBuildTool({
      name: "filesystem",
      input: JSON.stringify({ action: "read", payload: { path: "../segredo.txt" } }),
      userId: USER_ID,
      conversationId: CONV_ID,
    });
    expect(traversal.ok).toBe(false);
    if (!traversal.ok) expect(traversal.error).toBe("PATH_TRAVERSAL");
  });

  it("tools externas (github) agora fazem parte do fluxo de criação e falham com erro de conector/gate — nunca TOOL_NOT_AVAILABLE_IN_BUILD", async () => {
    const res = await dispatchChatBuildTool({
      name: "github",
      input: JSON.stringify({ action: "repo_create", name: "x" }),
      userId: USER_ID,
      conversationId: CONV_ID,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).not.toBe("TOOL_NOT_AVAILABLE_IN_BUILD");
  });

  it("extrai arquivos escritos/gerados do resultado das tools", () => {
    const writeResult = {
      ok: true as const,
      tool: "filesystem" as const,
      input: "",
      output: JSON.stringify({ path: "src/app.js", size: 120 }),
      durationMs: 1,
    };
    const exportResult = {
      ok: true as const,
      tool: "files.export_markdown" as const,
      input: "",
      output: JSON.stringify({ path: "docs.md", sizeBytes: 300, format: "markdown" }),
      durationMs: 1,
    };
    expect(extractBuildFiles(writeResult)).toEqual([{ path: "src/app.js", size: 120 }]);
    expect(extractBuildFiles(exportResult)).toEqual([{ path: "docs.md", size: 300 }]);
    expect(extractBuildFiles({ ok: false, tool: "filesystem", input: "", error: "X", durationMs: 0 })).toEqual([]);
  });

  it("fluxo sem tool proposals encerra com resultado na conversa (sem missão)", async () => {
    const flow = await runChatBuildFlow({
      userId: USER_ID,
      conversationId: CONV_ID,
      userText: "crie um site de padaria",
      history: [],
      modelConfig: {
        provider: "gemini",
        apiKey: "test-key",
        model: "test-model",
        baseUrl: "http://127.0.0.1:19999",
      },
    });

    if (flow.executed) {
      expect(typeof flow.notice).toBe("string");
      expect(flow.notice).toContain("Nenhuma missão foi criada");
    }
  });
});

describe("humanizeComputerToolOutput — JSON interno nunca vai para a tela", () => {
  it("ACTION_OK vira frase PT-BR com URL/título reais, sem status cru", () => {
    const text = humanizeComputerToolOutput(
      JSON.stringify({ status: "ACTION_OK", pageUrl: "https://kiwify.com.br/", pageTitle: "Kiwify" })
    );
    expect(text).toContain("kiwify.com.br");
    expect(text).not.toContain("https://kiwify.com.br/");
    expect(text).toContain("Kiwify");
    expect(text).not.toContain("ACTION_OK");
    expect(text).not.toContain("{");
  });

  it("WAITING_HUMAN_LOGIN explica o card seguro e a continuação", () => {
    const text = humanizeComputerToolOutput(
      JSON.stringify({ status: "WAITING_HUMAN_LOGIN", pageUrl: "https://kiwify.com.br/login", detail: "interno" })
    );
    expect(text).toContain("tela de login");
    expect(text).toContain("card seguro");
    expect(text).not.toContain("WAITING_HUMAN_LOGIN");
  });

  it("ML manual: sem guardar, card manual nomeado, sem URL longa de challenge", () => {
    const text = humanizeComputerToolOutput(
      JSON.stringify({
        status: "WAITING_HUMAN_LOGIN",
        pageUrl: "https://www.mercadolivre.com.br/login?challenge=abc123&redirect=/ofertas?x=1",
      })
    );
    expect(text).toContain("login manual");
    expect(text).toContain("sem guardar");
    expect(text).not.toContain("guardar o login");
    expect(text).not.toContain("challenge=");
    expect(text).not.toContain("?");
  });

  it("login dashboard.kiwify.* nomeia 'da Kiwify', nunca o hostname", () => {
    const text = humanizeComputerToolOutput(
      JSON.stringify({
        status: "WAITING_HUMAN_LOGIN",
        pageUrl: "https://dashboard.kiwify.com.br/login?x=1",
      })
    );
    expect(text).toContain("da Kiwify");
    expect(text).not.toContain("dashboard");
    expect(text).not.toContain("kiwify.com");
  });

  it("sessão caiu + manual (ML): orientação manual nomeada, sem guardar", () => {
    const text = humanizeComputerToolOutput(
      JSON.stringify({
        status: "WAITING_HUMAN_LOGIN",
        pageUrl: "https://www.mercadolivre.com.br/login",
        manualLogin: true,
        sessionLost: true,
      })
    );
    expect(text).toContain("sessão do navegador caiu");
    expect(text).toContain("Mercado Livre");
    expect(text).toContain("sem guardar nem automatizar");
    expect(text).toContain("assuma o navegador pelo card ao lado");
    expect(text).not.toContain("guardar o login");
  });

  it("saída ilegível não vaza texto cru", () => {
    expect(humanizeComputerToolOutput("lixo {")).toBe("Executei a ação no navegador.");
  });

  it("scrub remove eco do JSON e mantém frase boa do modelo", () => {
    const fallback = "Executei no navegador e a página atual é a Kiwify.";
    expect(
      scrubRawComputerJson('{"status":"ACTION_OK","pageUrl":"https://kiwify.com.br/"}', fallback)
    ).toBe(fallback);
    const good =
      'Abri a Kiwify para você e já li a tela inicial. {"status":"ACTION_OK"}';
    const scrubbed = scrubRawComputerJson(good, fallback);
    expect(scrubbed).toContain("Abri a Kiwify");
    expect(scrubbed).not.toContain("ACTION_OK");
    expect(scrubRawComputerJson("Resposta normal.", fallback)).toBe("Resposta normal.");
  });
});
