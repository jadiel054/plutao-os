import { describe, expect, it } from "vitest";
import { sanitizeAssistantHistoryContent, sanitizeHistoryMessages } from "../historySanitize";

describe("sanitizador central de histórico (R9)", () => {
  it("JSON cru antigo vira frase, sem URL longa", () => {
    const out = sanitizeAssistantHistoryContent(
      '{"status":"ACTION_OK","pageUrl":"https://www.mercadolivre.com.br/login?challenge=abc123456789&token=xyz","pageTitle":"Mercado Livre"}'
    );
    expect(out).not.toContain("ACTION_OK");
    expect(out).not.toContain("challenge=");
    expect(out).toContain("Mercado Livre");
  });
  it("JSON embutido em prosa e aninhado não escapa", () => {
    const out = sanitizeAssistantHistoryContent(
      'Resultado: {"status":"WAITING_HUMAN_LOGIN","detail":{"pageUrl":"https://dashboard.kiwify.com/login?x=1"}} pronto'
    );
    expect(out).not.toContain("WAITING_HUMAN");
    expect(out).not.toContain("{");
  });
  it("URL longa em texto encurta; mensagem do usuário intacta", () => {
    const msgs = sanitizeHistoryMessages([
      { role: "user", content: "abre https://example.com/a?token=segredo123456" },
      { role: "assistant", content: "Fui para https://example.com/a?token=segredo123456 agora" },
    ]);
    expect(msgs[0].content).toContain("token=segredo");
    expect(msgs[1].content).not.toContain("token=");
  });
});
