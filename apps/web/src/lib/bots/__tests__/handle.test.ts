/**
 * Endereço interno corporativo dos bots (0037).
 *
 * Garantias: domínio lógico do Plutão (nunca e-mail externo), slug estável,
 * unicidade por usuário com sufixo determinístico e validação confinada.
 */
import { describe, expect, it } from "vitest";
import {
  BOT_HANDLE_DOMAIN,
  allocateBotHandle,
  botHandleFromName,
  displayBotHandle,
  isBotAutonomyLevel,
  isValidBotHandle,
  slugifyHandlePart,
} from "../handle";

describe("slugifyHandlePart", () => {
  it("remove acentos, espaços e caixa alta", () => {
    expect(slugifyHandlePart("Operadora de Campanhas")).toBe("operadora-de-campanhas");
    expect(slugifyHandlePart("Atenção Ao Cliente")).toBe("atencao-ao-cliente");
  });

  it("fallback para 'bot' quando não sobra nada", () => {
    expect(botHandleFromName("!!!")).toBe(`bot.${BOT_HANDLE_DOMAIN}`);
  });
});

describe("botHandleFromName / allocateBotHandle", () => {
  it("deriva endereço no domínio interno do Plutão", () => {
    const handle = botHandleFromName("Bot de Vendas");
    expect(handle).toBe(`bot-de-vendas.${BOT_HANDLE_DOMAIN}`);
    expect(handle).not.toContain("@");
  });

  it("é determinístico e sufixa colisões", () => {
    const first = allocateBotHandle("Vendas", []);
    const collision = allocateBotHandle("Vendas", [first]);
    expect(first).toBe(`vendas.${BOT_HANDLE_DOMAIN}`);
    expect(collision).toBe(`vendas-1.${BOT_HANDLE_DOMAIN}`);
    expect(allocateBotHandle("Vendas", [first, collision])).toBe(`vendas-2.${BOT_HANDLE_DOMAIN}`);
  });

  it("ignora caixa alta nos handles existentes", () => {
    expect(allocateBotHandle("Vendas", ["VENDAS.plutao.internal"])).toBe(
      `vendas-1.${BOT_HANDLE_DOMAIN}`
    );
  });
});

describe("isValidBotHandle", () => {
  it("aceita handles do domínio interno", () => {
    expect(isValidBotHandle(`vendas.${BOT_HANDLE_DOMAIN}`)).toBe(true);
  });

  it("recusa e-mail externo, domínio errado e caracteres inválidos", () => {
    expect(isValidBotHandle("vendas@empresa.com")).toBe(false);
    expect(isValidBotHandle("vendas.gmail.com")).toBe(false);
    expect(isValidBotHandle("-vendas.plutao.internal")).toBe(false);
    expect(isValidBotHandle("ven das.plutao.internal")).toBe(false);
    expect(isValidBotHandle(null)).toBe(false);
  });
});

describe("isBotAutonomyLevel", () => {
  it("aceita apenas níveis definidos", () => {
    expect(isBotAutonomyLevel("standard")).toBe(true);
    expect(isBotAutonomyLevel("god-mode")).toBe(false);
  });
});

describe("displayBotHandle — tela sem domínio interno", () => {
  it("mostra só o handle limpo com @", () => {
    expect(displayBotHandle("bot-loja.plutao.internal")).toBe("@bot-loja");
    expect(displayBotHandle("vendas.internal")).toBe("@vendas");
    expect(displayBotHandle("@vendas")).toBe("@vendas");
    expect(displayBotHandle(null)).toBeNull();
    expect(displayBotHandle("")).toBeNull();
  });
});
