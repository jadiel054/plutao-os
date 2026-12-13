import { describe, expect, it } from "vitest";
import { pickStoreChatReaction } from "../storeChatReaction";

describe("pickStoreChatReaction", () => {
  it("🎉 para venda/lucro/conquista", () => {
    expect(pickStoreChatReaction("vendi o primeiro produto!")).toBe("🎉");
    expect(pickStoreChatReaction("saiu uma venda hoje")).toBe("🎉");
    expect(pickStoreChatReaction("ganhei minha primeira comissão")).toBe("🎉");
    expect(pickStoreChatReaction("deu lucro essa semana")).toBe("🎉");
    expect(pickStoreChatReaction("consegui aprovar os produtos")).toBe("🎉");
  });

  it("🛒 para produto/link/afiliado", () => {
    expect(pickStoreChatReaction("esse produto parece bom")).toBe("🛒");
    expect(pickStoreChatReaction("vou colar o link aqui")).toBe("🛒");
    expect(pickStoreChatReaction("sou afiliado do ML")).toBe("🛒");
  });

  it("🎬 para vídeo/roteiro", () => {
    expect(pickStoreChatReaction("o vídeo ficou pronto")).toBe("🎬");
    expect(pickStoreChatReaction("gostei do roteiro de hoje")).toBe("🎬");
  });

  it("😬 para erro/problema/frustração", () => {
    expect(pickStoreChatReaction("deu erro na rodada")).toBe("😬");
    expect(pickStoreChatReaction("tô com um problema aqui")).toBe("😬");
    expect(pickStoreChatReaction("quebrou de novo")).toBe("😬");
    expect(pickStoreChatReaction("estou frustrado com isso")).toBe("😬");
  });

  it("🙏 para agradecimento", () => {
    expect(pickStoreChatReaction("obrigado pela ajuda")).toBe("🙏");
    expect(pickStoreChatReaction("valeu demais")).toBe("🙏");
  });

  it("🤔 para dúvida", () => {
    expect(pickStoreChatReaction("tenho uma dúvida")).toBe("🤔");
    expect(pickStoreChatReaction("como funciona a fila?")).toBe("🤔");
  });

  it("👋 para saudação", () => {
    expect(pickStoreChatReaction("bom dia!")).toBe("👋");
    expect(pickStoreChatReaction("boa noite, bot")).toBe("👋");
    expect(pickStoreChatReaction("oi")).toBe("👋");
  });

  it("normaliza acento e caixa", () => {
    expect(pickStoreChatReaction("VÍDEO NOVO NO AR")).toBe("🎬");
    expect(pickStoreChatReaction("COMISSÃO CAIU")).toBe("🎉");
  });

  it("prioridade: conquista > problema > produto; saudação por último", () => {
    expect(pickStoreChatReaction("obrigado, consegui vender")).toBe("🎉");
    expect(pickStoreChatReaction("deu erro no link do produto")).toBe("😬");
    expect(pickStoreChatReaction("oi, como faço pra aprovar?")).toBe("🤔");
  });

  it("null sem match (não reage a tudo)", () => {
    expect(pickStoreChatReaction("beleza, depois eu vejo isso")).toBeNull();
    expect(pickStoreChatReaction("ok")).toBeNull();
    expect(pickStoreChatReaction("")).toBeNull();
    expect(pickStoreChatReaction("   ")).toBeNull();
  });

  it("não casa palavra dentro de outra (oi em 'coisa')", () => {
    expect(pickStoreChatReaction("que coisa estranha")).toBeNull();
  });
});
