/**
 * F3 do teste de fogo — parser do pedido "crie um bot chamado X para Y".
 * Determinístico: variantes razoáveis disparam, negação e pergunta de
 * como fazer nunca disparam, sem nome pede o nome (não inventa).
 */
import { describe, expect, it } from "vitest";
import {
  botCreateBodyFromRequest,
  botCreateDuplicateReply,
  botCreateGatePreview,
  botCreateGateSummary,
  botCreateMissingNameReply,
  botCreatePendingReply,
  parseBotCreateGatePayload,
  parseBotCreateRequest,
} from "@/lib/chat/botCreateRequest";
import { decideSimulation } from "@/lib/chat/simulationGuard";

describe("parseBotCreateRequest — pedidos com nome", () => {
  it.each([
    ["crie um bot chamado Atlas para cuidar da loja", "Atlas", "cuidar da loja"],
    ["cria um bot chamado Atlas para cuidar da loja", "Atlas", "cuidar da loja"],
    ["criar um bot chamado Atlas para cuidar da loja", "Atlas", "cuidar da loja"],
    ["crie bot chamado Atlas", "Atlas", null],
    ["cria um bot chamado Atlas", "Atlas", null],
    ["quero criar um bot chamado Atlas para vender ebooks", "Atlas", "vender ebooks"],
    ["pode criar um bot chamado Atlas pra cuidar da loja?", "Atlas", "cuidar da loja"],
    ["cria pra mim um bot chamado Atlas para cuidar da loja", "Atlas", "cuidar da loja"],
    ["crie um novo bot chamado Atlas", "Atlas", null],
    ["cria outro bot chamado Bia para responder clientes", "Bia", "responder clientes"],
    ['crie um bot chamado "Atlas Prime" para cuidar da loja', "Atlas Prime", "cuidar da loja"],
    ["crie um bot “Atlas” para cuidar da loja", "Atlas", "cuidar da loja"],
    ["crie um bot 'Atlas' para cuidar da loja", "Atlas", "cuidar da loja"],
    ["crie um bot Atlas para cuidar da loja", "Atlas", "cuidar da loja"],
    ["crie um bot Atlas", "Atlas", null],
    ["crie um bot chamada Bia para cuidar do Instagram", "Bia", "cuidar do Instagram"],
    ["crie um bot de nome Atlas para cuidar da loja", "Atlas", "cuidar da loja"],
    ["crie um bot com o nome Atlas para cuidar da loja", "Atlas", "cuidar da loja"],
    ["Crie um bot chamado Atlas para cuidar da loja.", "Atlas", "cuidar da loja"],
    ["crie um bot chamado Atlas, para cuidar da loja", "Atlas", "cuidar da loja"],
    ["crie um bot chamado Atlas que cuide da loja", "Atlas", "cuide da loja"],
  ])("%s", (message, name, purpose) => {
    expect(parseBotCreateRequest(message)).toEqual({ kind: "create", name, purpose });
  });

  it("preserva acentos e maiúsculas do nome", () => {
    expect(parseBotCreateRequest("crie um bot chamado Guardião para vigiar preços")).toEqual({
      kind: "create",
      name: "Guardião",
      purpose: "vigiar preços",
    });
  });
});

describe("parseBotCreateRequest — sem nome pede o nome", () => {
  it.each([
    ["crie um bot", null],
    ["cria um bot para cuidar da loja", "cuidar da loja"],
    ["crie um bot pra vender ebooks", "vender ebooks"],
    ["cria um bot de vendas", "vendas"],
    ["quero criar um bot novo", null],
    ["crie mais um bot", null],
  ])("%s", (message, purpose) => {
    expect(parseBotCreateRequest(message)).toEqual({ kind: "missing-name", purpose });
  });
});

describe("parseBotCreateRequest — nunca dispara", () => {
  it.each([
    "não crie um bot chamado Atlas",
    "nao cria bot nenhum",
    "nunca crie um bot para mim",
    "não quero criar um bot chamado Atlas",
    "sem criar bot por enquanto",
    "como crio um bot chamado Atlas?",
    "como criar um bot?",
    "criei um bot chamado Atlas ontem",
    "cria um botão chamado Atlas",
    "cria um sistema de vendas",
    "quais bots eu tenho?",
    "pausa o bot Atlas",
    "bom dia, tudo bem?",
    "",
  ])("%s", (message) => {
    expect(parseBotCreateRequest(message)).toBeNull();
  });
});

describe("textos do fluxo — honestos, sem afirmar criação antes do sim", () => {
  const request = { name: "Atlas", purpose: "cuidar da loja" };

  it("resposta do card não afirma bot criado e passa na trava anti-simulação", () => {
    const reply = botCreatePendingReply(request);
    expect(reply).toContain("Atlas");
    expect(reply).toContain("card de aprovação");
    expect(reply).not.toMatch(/bot (foi )?criado|nasceu|criei/i);
    expect(decideSimulation({ assistantText: reply, executedEvidence: [] }).blocked).toBe(false);
  });

  it("duplicado e sem-nome também não afirmam criação", () => {
    for (const reply of [botCreateDuplicateReply(request), botCreateMissingNameReply("cuidar da loja")]) {
      expect(decideSimulation({ assistantText: reply, executedEvidence: [] }).blocked).toBe(false);
    }
    expect(botCreateMissingNameReply("cuidar da loja")).toContain("cuidar da loja");
  });

  it("resumo e prévia do card são legíveis e declaram o cofre futuro", () => {
    expect(botCreateGateSummary(request)).toBe('Criar o bot "Atlas" para cuidar da loja');
    const preview = botCreateGatePreview(request);
    expect(preview).toContain("Atlas");
    expect(preview).toContain("próxima etapa");
    expect(preview).not.toMatch(/gate|payload|provider/i);
  });

  it("corpo de criação deriva descrição/instruções do propósito", () => {
    const body = botCreateBodyFromRequest(request);
    expect(body.name).toBe("Atlas");
    expect(body.description).toBe("cuidar da loja");
    expect(String(body.instructions)).toContain("cuidar da loja");
    expect(botCreateBodyFromRequest({ name: "Atlas", purpose: null }).description).toBeNull();
  });

  it("payload do gate é lido de forma defensiva", () => {
    expect(
      parseBotCreateGatePayload({ name: "Atlas", purpose: "loja", conversationId: "c1" })
    ).toEqual({ name: "Atlas", purpose: "loja", conversationId: "c1" });
    expect(parseBotCreateGatePayload({ purpose: "loja" })).toBeNull();
    expect(parseBotCreateGatePayload(null)).toBeNull();
    expect(parseBotCreateGatePayload("Atlas")).toBeNull();
  });
});
