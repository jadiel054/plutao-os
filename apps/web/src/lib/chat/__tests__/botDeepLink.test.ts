/**
 * /chat?bot=<id> abre a conversa de trabalho do bot (PR1 Sala do Bot):
 * sessão viva manda, depois a conversa de trabalho da API, depois a mais
 * recente do bot. Conversa genérica ou de outro bot nunca é aberta.
 */
import { describe, expect, it } from "vitest";
import { resolveBotDeepLinkConversation } from "../botDeepLink";

const CONVS = [
  { id: "conv-nix", botId: null },
  { id: "conv-bot-recente", botId: "bot-loja" },
  { id: "conv-outro-bot", botId: "bot-x" },
  { id: "conv-bot-sessao", botId: "bot-loja" },
];

describe("resolveBotDeepLinkConversation", () => {
  it("sessão viva do bot manda sobre a conversa mais recente", () => {
    expect(
      resolveBotDeepLinkConversation({
        botId: "bot-loja",
        conversations: CONVS,
        liveSessionConversationId: "conv-bot-sessao",
        workConversationId: "conv-bot-recente",
      })
    ).toBe("conv-bot-sessao");
  });

  it("sem sessão viva, usa a conversa de trabalho da API", () => {
    expect(
      resolveBotDeepLinkConversation({
        botId: "bot-loja",
        conversations: CONVS,
        liveSessionConversationId: null,
        workConversationId: "conv-bot-sessao",
      })
    ).toBe("conv-bot-sessao");
  });

  it("sem API, cai na conversa mais recente do bot", () => {
    expect(
      resolveBotDeepLinkConversation({ botId: "bot-loja", conversations: CONVS })
    ).toBe("conv-bot-recente");
  });

  it("id de conversa genérica ou de outro bot é recusado", () => {
    expect(
      resolveBotDeepLinkConversation({
        botId: "bot-loja",
        conversations: CONVS,
        liveSessionConversationId: "conv-nix",
        workConversationId: "conv-outro-bot",
      })
    ).toBe("conv-bot-recente");
  });

  it("bot sem conversa → null (conversa nova com o bot selecionado)", () => {
    expect(
      resolveBotDeepLinkConversation({ botId: "bot-novo", conversations: CONVS })
    ).toBeNull();
  });
});
