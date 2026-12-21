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

describe("humanizeActivity — termos da bateria D", () => {
  it("computer solto, write gate, standard e sandbox viram pt-BR", () => {
    expect(humanizeActivityText("Computer")).toBe("computador");
    expect(humanizeActivityText("usando o computer agora")).toBe("usando o computador agora");
    expect(humanizeActivityText("aguardando Write Gate")).toContain("confirmação antes de gravar");
    expect(humanizeActivityText("Write Gates pendentes")).toContain("confirmações antes de gravar");
    expect(humanizeActivityText("Autonomia: standard")).toBe("Autonomia padrão");
    expect(humanizeActivityText("Terminal sandbox no sandbox isolado")).toBe(
      "terminal isolado no ambiente isolado"
    );
    expect(humanizeStateLabel("standard")).toBe("padrão");
    expect(humanizeStateLabel("computer")).toBe("navegador");
    expect(humanizeStateLabel("write_gate")).toBe("confirmação antes de gravar");
    expect(humanizeToolName("Computer")).toBe("navegador");
  });

  it("não quebra URL com computer no host", () => {
    expect(humanizeActivityText("abriu https://computer.exemplo.com/pagina")).toContain(
      "computer.exemplo.com/pagina"
    );
  });
});

describe("humanizeActivity — restos 347 (termos/dump)", () => {
  it("host pelado dashboard.*.kiwify.* vira Kiwify nomeada", () => {
    expect(
      humanizeActivityText("Parei numa tela de login em dashboard.kiwify.com.br.")
    ).toBe("Parei numa tela de login na Kiwify.");
    expect(humanizeActivityText("login da dashboard.app.kiwify.com")).toBe(
      "login na Kiwify"
    );
    expect(humanizeActivityText("abri dashboard.kiwify.com.br/produtos")).not.toContain(
      "dashboard"
    );
  });

  it("'conectores indisponíveis' e 'computador do bot' não vão crus", () => {
    expect(humanizeActivityText("Conectores indisponíveis no momento.")).toBe(
      "conexões não confirmadas aqui no momento."
    );
    expect(humanizeActivityText("o computador do bot caiu")).toBe("o navegador caiu");
    expect(humanizeActivityText("bot-loja.plutao.internal")).toBe("navegador");
  });

  it("esforço não narra configuração (sem pensamento equilibrado)", () => {
    for (const raw of [
      "Vou no esforço médio, com as últimas 10 mensagens de contexto.",
      "esforço médio aplicado",
      "esforço baixo",
      "esforço alto",
      "esforço máximo",
    ]) {
      const out = humanizeActivityText(raw);
      expect(out, raw).not.toMatch(/esforço|pensamento (equilibrado|rápido|aprofundado|máximo)/i);
    }
    expect(humanizeActivityText("esforço médio aplicado")).toBe("aplicado");
  });

  it("dump model/org/organization/modelId/orgId/providerId nunca aparece", () => {
    const dump =
      '{"model":"gpt-oss-120b","org":"org_123","organization":"acme","modelId":"m-1","orgId":"o-1","providerId":"p-1"}';
    const out = humanizeActivityText(`resultado ${dump} fim`);
    expect(out).not.toMatch(/gpt-oss|org_123|acme|m-1|o-1|p-1|\{/);
    expect(sanitizeAssistantHistoryContent(dump)).not.toMatch(/gpt-oss|org_123|\{/);
  });
});

describe("humanizeActivity — restos 349 (JSON de tela/termos/provedor)", () => {
  it("JSON title/text/elements/href/screenshot/name/value nunca vai cru nem vaza valor", () => {
    const samples = [
      '{"title":"Mercado Livre","text":"Entre Crie a sua conta","elements":[{"index":1,"role":"link","label":"Entre","href":"https://www.mercadolivre.com.br/login?x=segredo"}],"screenshot":"data:image/png;base64,iVBORw0KGgo="}',
      '{"elements":[{"name":"email","value":"jadiel@exemplo.com"}]}',
      '{"name":"senha","value":"nao-vaza"}',
      '{"href":"https://exemplo.com/login?token=abc"}',
      '{"screenshot":"iVBORw0KGgoAAAANSUhEUg"}',
      '[{"index":2,"role":"link","label":"Entre","href":"https://exemplo.com/login"}]',
    ];
    for (const sample of samples) {
      const out = humanizeActivityText(sample);
      expect(out, sample).not.toMatch(/\{|\[|href|screenshot|segredo|nao-vaza|jadiel@|iVBOR|elements/);
    }
    expect(humanizeActivityText(samples[0])).toContain("Mercado Livre");
  });

  it("snapshot truncado (JSON sem fechamento) não vaza o resto", () => {
    const truncated =
      'Li a tela: {"title":"Mercado Livre","text":"Entre","elements":[{"label":"Entre","href":"https://www.mercadolivre.com.br/login?sig=segredo"},{"label":"Compr';
    const out = humanizeActivityText(truncated);
    expect(out).not.toMatch(/\{|href|segredo|elements|sig=/);
    expect(out).toContain("Mercado Livre");
    const noTitle = humanizeActivityText('{"elements":[{"label":"Entre","href":"https://x/login');
    expect(noTitle).not.toMatch(/\{|href|elements/);
  });

  it("exemplo de código legítimo continua preservado", () => {
    expect(humanizeActivityText('exemplo: {"nome":"Plutão","idade":3}')).toContain('"nome"');
    expect(humanizeActivityText("itens [1, 2, 3] da lista")).toContain("[1, 2, 3]");
  });

  it("termos waiting_login/manual_login/gate_pending/ids/epoch/snapshot/fallback/streaming/modelo somem", () => {
    const out = humanizeActivityText(
      "waiting_login manual_login gate_pending runId: abc-123 gateId=xyz-789 epoch 4 snapshot fallback streaming modelo openai/gpt-oss-20b grok-4.6 gemini-3.1-flash-lite"
    );
    expect(out).not.toMatch(
      /waiting_login|manual_login|gate_pending|runId|gateId|abc-123|xyz-789|epoch|snapshot|fallback|streaming|gpt-oss|grok-4|gemini-3/i
    );
    expect(out).toContain("esperando seu login");
    expect(out).toContain("login manual");
    expect(out).toContain("aguardando sua aprovação");
    expect(out).toContain("leitura da tela");
    expect(out).toContain("contingência");
    expect(humanizeStateLabel("waiting_login")).toBe("esperando seu login");
    expect(humanizeStateLabel("manual_login")).toBe("login manual");
    expect(humanizeStateLabel("gate_pending")).toBe("aguardando sua aprovação");
    expect(humanizeStateLabel("snapshot")).toBe("leitura da tela");
    expect(humanizeStateLabel("fallback")).toBe("contingência");
    expect(humanizeStateLabel("streaming")).toBe("transmissão");
  });
});
