import { describe, expect, it } from "vitest";
import { sanitizeAssistantHistoryContent, sanitizeHistoryMessages } from "../historySanitize";

describe("sanitizador central de histórico (R9)", () => {
  it("texto vazio/espaços continua vazio (validação 400 da rota local)", () => {
    expect(sanitizeAssistantHistoryContent("")).toBe("");
    expect(sanitizeAssistantHistoryContent("  ")).toBe("  ");
  });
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

describe("evidência como JSON no histórico da sala (restos pós-Fatia E)", () => {
  it("objeto de evidência Wikipedia vira prosa com título/texto, sem JSON", () => {
    const out = sanitizeAssistantHistoryContent(
      '{"title":"Wikipédia","url":"https://pt.wikipedia.org/wiki/Wikip%C3%A9dia?x=1","extract":"A Wikipédia é uma enciclopédia livre."}'
    );
    expect(out).toContain("Wikipédia");
    expect(out).toContain("enciclopédia livre");
    expect(out).not.toContain("{");
    expect(out).not.toContain("extract");
    expect(out).not.toContain("?x=1");
  });

  it("array, bloco cercado e {evidence:{...}} também não escapam", () => {
    const arr = sanitizeAssistantHistoryContent(
      '[{"title":"Wikipédia","url":"https://pt.wikipedia.org/","snippet":"Enciclopédia livre"}]'
    );
    expect(arr).toContain("Enciclopédia livre");
    expect(arr).not.toContain("[{");
    const fenced = sanitizeAssistantHistoryContent(
      'Evidência:\n```json\n{"evidence":{"pageTitle":"Wikipédia","pageUrl":"https://pt.wikipedia.org/"}}\n```'
    );
    expect(fenced).toContain("Wikipédia");
    expect(fenced).not.toContain("```");
    expect(fenced).not.toContain("pageTitle");
  });

  it("JSON legítimo de conteúdo (exemplo pedido) é preservado", () => {
    const out = sanitizeAssistantHistoryContent(
      'Exemplo: {"nome":"Ana","idade":30} é um objeto válido.'
    );
    expect(out).toContain('{"nome":"Ana","idade":30}');
  });

  it("metadata.steps com fullOutput JSON sai humanizada; identidade intacta", () => {
    const msgs = sanitizeHistoryMessages([
      {
        role: "assistant",
        content: "Abri a página.",
        metadata: {
          steps: [
            {
              type: "tool_call",
              toolCall: {
                id: "step-1",
                provider: "computer",
                capability: "browser_navigate",
                status: "ok",
                gateId: "gate-123",
                fullOutput:
                  '{"status":"ACTION_OK","pageTitle":"Wikipédia","pageUrl":"https://pt.wikipedia.org/?token=abc"}',
                summaryOutput: '{"title":"Wikipédia","url":"https://pt.wikipedia.org/","extract":"Enciclopédia livre"}',
              },
            },
          ],
        },
      },
    ]);
    const meta = JSON.stringify(msgs[0].metadata);
    expect(meta).not.toContain("ACTION_OK");
    expect(meta).not.toContain("pageTitle");
    expect(meta).not.toContain("token=abc");
    expect(meta).toContain("Wikipédia");
    expect(meta).toContain("gate-123");
    expect(meta).toContain('"status":"ok"');
  });
});

describe("dump model/org na metadata (restos 347)", () => {
  it("chaves internas somem em qualquer profundidade; identidade do gate fica", () => {
    const msgs = sanitizeHistoryMessages([
      {
        role: "assistant",
        content: "Pronto.",
        metadata: {
          model: "gpt-oss-120b",
          steps: [
            {
              type: "tool_call",
              toolCall: {
                id: "step-1",
                provider: "computer",
                gateId: "gate-123",
                fullOutput: {
                  model: "gpt-oss-120b",
                  org: "org_123",
                  organization: "acme",
                  modelId: "m-1",
                  orgId: "o-1",
                  providerId: "p-1",
                },
              },
            },
          ],
        },
      },
    ]);
    const meta = JSON.stringify(msgs[0].metadata);
    expect(meta).not.toMatch(/gpt-oss|org_123|acme|modelId|orgId|providerId|"model"|"org"/);
    expect(meta).toContain("gate-123");
    expect(meta).toContain('"provider":"computer"');
  });
});
