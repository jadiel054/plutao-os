import { describe, expect, it } from "vitest";
import {
  humanizeActivityText,
  humanizeStateLabel,
  humanizeToolName,
} from "../humanizeActivity";
import { sanitizeAssistantHistoryContent } from "../historySanitize";

const INTERNAL =
  /waiting_human|human_control|checkpoint|sandbox|estado:\s*erro|browser_navigate|\.internal|ACTION_OK|WAITING_HUMAN|SESSION_UNAVAILABLE|sem bot da conversa|\{"status"/i;

describe("humanizeActivity — R9, zero termo interno/JSON cru", () => {
  it("frases exatas da bateria C viram português simples", () => {
    const samples = [
      "computador: waiting_human — Parei numa tela de login",
      "computador: human_control — usuário assumiu",
      "estado: erro",
      '#188 browser_navigate {"action":"navigate","url":"https://dashboard.kiwify.com/login?token=abc123456789"}',
      "bot-loja.plutao.internal checkpoint sandbox",
      "sem bot da conversa — card seguro pede o bot do cofre",
      "controle devolvido — login ainda aguardando você (gate mantido)",
      "Transmissão cancelada — peça para continuar que eu retomo do checkpoint",
      '{"status":"ACTION_OK","pageUrl":"https://pt.wikipedia.org/wiki/Plut%C3%A3o?x=1","pageTitle":"Plutão"}',
      '{"status":"WAITING_HUMAN_LOGIN","pageUrl":"https://dashboard.kiwify.com/login"}',
      "SESSION_UNAVAILABLE",
    ];
    for (const sample of samples) {
      expect(humanizeActivityText(sample), sample).not.toMatch(INTERNAL);
    }
  });

  it("JSON aninhado de tool não aparece; exemplo de código legítimo fica", () => {
    const nested =
      'resultado {"tool":"browser_navigate","input":{"url":"https://exemplo.com/a?b=c"},"ok":true} fim';
    expect(humanizeActivityText(nested)).not.toContain("{");
    const legit = 'exemplo: {"nome":"Plutão","idade":3}';
    expect(humanizeActivityText(legit)).toContain('"nome"');
  });

  it("tool e estado têm nome humano", () => {
    expect(humanizeToolName("browser_navigate")).toBe("abrir página");
    expect(humanizeToolName("browser_snapshot")).toBe("ler a tela");
    expect(humanizeStateLabel("waiting_human")).toBe("aguardando você");
    expect(humanizeStateLabel("RUNNING")).toBe("trabalhando");
    expect(humanizeStateLabel("superseded")).toContain("substituída");
  });

  it("histórico antigo sanitizado na leitura (mesmo humanizador)", () => {
    const old =
      'ACTION_OK {"status":"ACTION_OK","pageUrl":"https://www.mercadolivre.com.br/login?challenge=xyz"} waiting_human checkpoint';
    expect(sanitizeAssistantHistoryContent(old)).not.toMatch(INTERNAL);
  });
});
