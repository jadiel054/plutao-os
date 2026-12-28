import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  attemptBuildStepModel,
  dispatchChatBuildTool,
  extractBuildFiles,
  findLoginEntryLabel,
  humanizeComputerToolOutput,
  runChatBuildFlow,
  scrubRawComputerJson,
} from "../buildRunner";
import type { ModelConfig, ModelStepResult } from "@/lib/runtime/model/types";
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

describe("findLoginEntryLabel — variantes Entre/Acesse + href (restos 349)", () => {
  const objective = "entre no Mercado Livre e veja meus afiliados";
  it("rótulos reais de cabeçalho são entrada de login", () => {
    for (const label of [
      "Entre",
      "Acesse",
      "Entrar",
      "Acessar",
      "Entre na sua conta",
      "Acesse sua conta",
      "Acesse a conta",
      "Faça login",
      "Já tenho conta",
      "Minha conta",
    ]) {
      const snapshot = `[1] link "Ofertas" [2] link "${label}" [3] link "Compras"`;
      expect(findLoginEntryLabel(snapshot, objective), label).toBe(label);
    }
  });

  it("rótulo genérico com href de login é entrada; cadastro/contato não", () => {
    expect(
      findLoginEntryLabel(
        '[1] link "Crie a sua conta" (href=https://www.mercadolivre.com.br/registration) [2] link "Conta" (href=https://www.mercadolivre.com.br/lgz/login?platform=ml)',
        objective
      )
    ).toBe("Conta");
    expect(
      findLoginEntryLabel(
        '[1] link "Entre em contato" (href=https://exemplo.com/contato) [2] link "Crie a sua conta" (href=https://exemplo.com/cadastro)',
        objective
      )
    ).toBeNull();
    expect(
      findLoginEntryLabel(
        '[1] link "Ajuda" (href=https://exemplo.com/ajuda/login)',
        objective
      )
    ).toBeNull();
  });

  it("sem objetivo de conta, não clica em login; passado Kiwify preservado", () => {
    expect(
      findLoginEntryLabel('[1] link "Entre"', "abra o site e liste as ofertas públicas")
    ).toBeNull();
    expect(
      findLoginEntryLabel(
        '[1] button "Entrar" [2] link "Já tenho conta"',
        "abra a Kiwify, faça login e liste meus produtos"
      )
    ).toBe("Entrar");
  });

  it("scrub: dump de tela truncado vira frase humanizada, nunca JSON cru", () => {
    const fallback = "Executei no navegador e a página atual é o Mercado Livre.";
    const dump =
      '{"title":"Mercado Livre","text":"Entre","elements":[{"label":"Entre","href":"https://www.mercadolivre.com.br/login?sig=segredo"}';
    expect(scrubRawComputerJson(dump, fallback)).toBe(fallback);
    expect(
      scrubRawComputerJson("O título exato da página é “Wikipédia, a enciclopédia livre”.", fallback)
    ).toContain("Wikipédia");
  });
});

describe("attemptBuildStepModel — contingência por passo (restos 349)", () => {
  const primary: ModelConfig = {
    provider: "openai",
    apiKey: "chave-primaria",
    model: "modelo-primario",
    baseUrl: "https://provedor-morto.exemplo/v1",
  };
  const groq: ModelConfig = {
    provider: "openai",
    apiKey: "chave-groq",
    model: "openai/gpt-oss-20b",
    baseUrl: "https://api.groq.com/openai/v1",
  };
  const okStep = (model: string): ModelStepResult => ({
    provider: "openai",
    model,
    content: "passo executado",
    toolProposal: null,
    latencyMs: 1,
  });
  const httpError = (status: number) =>
    Object.assign(new Error(`HTTP ${status}`), { httpStatus: status });

  it("primária morta (402) avança para a contingência e adota a config que respondeu", async () => {
    const tried: string[] = [];
    const attempt = await attemptBuildStepModel({
      config: primary,
      messages: [{ role: "user", content: "continue" }],
      fallbackConfigs: () => [groq],
      complete: async (config) => {
        tried.push(config.model);
        if (config === primary) throw httpError(402);
        return okStep(config.model);
      },
    });
    expect(attempt.ok).toBe(true);
    expect(tried).toEqual(["modelo-primario", "openai/gpt-oss-20b"]);
    if (attempt.ok) {
      expect(attempt.usedFallback).toBe(true);
      expect(attempt.usedConfig).toBe(groq);
    }
  });

  it("candidato morto não encerra o passo: próximo da cadeia responde", async () => {
    const dead: ModelConfig = { ...groq, model: "modelo-morto", baseUrl: "https://morto.exemplo/v1", apiKey: "k2" };
    const attempt = await attemptBuildStepModel({
      config: primary,
      messages: [{ role: "user", content: "continue" }],
      fallbackConfigs: () => [dead, groq],
      complete: async (config) => {
        if (config !== groq) throw httpError(401);
        return okStep(config.model);
      },
    });
    expect(attempt.ok).toBe(true);
    if (attempt.ok) expect(attempt.usedConfig).toBe(groq);
  });

  it("vazio sem tool é falha da rota: contingência responde (emptyIsFailure)", async () => {
    const tried: string[] = [];
    const attempt = await attemptBuildStepModel({
      config: primary,
      messages: [{ role: "user", content: "continue" }],
      fallbackConfigs: () => [groq],
      emptyIsFailure: true,
      complete: async (config) => {
        tried.push(config.model);
        if (config === primary) {
          return { provider: "openai", model: config.model, content: "", toolProposal: null, latencyMs: 1 };
        }
        return okStep(config.model);
      },
    });
    expect(attempt.ok).toBe(true);
    expect(tried).toEqual(["modelo-primario", "openai/gpt-oss-20b"]);
    if (attempt.ok) expect(attempt.usedConfig).toBe(groq);
  });

  it("contingência desligada não tenta outra rota; cadeia esgotada falha nomeada uma vez", async () => {
    let calls = 0;
    const off = await attemptBuildStepModel({
      config: primary,
      messages: [{ role: "user", content: "continue" }],
      autoFallback: false,
      fallbackConfigs: () => [groq],
      complete: async () => {
        calls++;
        throw httpError(402);
      },
    });
    expect(off.ok).toBe(false);
    expect(calls).toBe(1);
    if (!off.ok) expect(off.fallbackAttempted).toBe(false);

    const exhausted = await attemptBuildStepModel({
      config: primary,
      messages: [{ role: "user", content: "continue" }],
      fallbackConfigs: () => [groq],
      complete: async () => {
        throw httpError(402);
      },
    });
    expect(exhausted.ok).toBe(false);
    if (!exhausted.ok) {
      expect(exhausted.fallbackAttempted).toBe(true);
      expect(exhausted.usedConfig).toBeNull();
    }
  });
});
