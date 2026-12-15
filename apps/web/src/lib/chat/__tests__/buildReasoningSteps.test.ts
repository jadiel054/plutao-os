import { describe, it, expect } from "vitest";
import { buildReasoningSteps } from "../buildReasoningSteps";
import { detectSuggestedConnectors } from "../suggestConnectors";

const INTERNAL_TERMS = /manifesto|simulation_guard|intenção:|contexto:|caminho:|decisão:|lendo sua mensagem|sem ferramenta de conector/i;

describe("buildReasoningSteps — narrativa natural, sem termo interno", () => {
  it("GitHub conectado: narra o que vai consultar, sem checklist", () => {
    const steps = buildReasoningSteps({
      userMessage: "liste as issues do meu repositório plutao-os",
      githubConnected: true,
      githubLogin: "jadiel054",
    });
    const joined = steps.map((s) => s.text).join(" ");
    expect(joined).toContain("issues");
    expect(joined).toContain("jadiel054/plutao-os");
    expect(joined).not.toMatch(INTERNAL_TERMS);
  });

  it("GitHub desconectado: declara honestamente e orienta conectar", () => {
    const steps = buildReasoningSteps({
      userMessage: "liste as PRs do repositório plutao-os",
      githubConnected: false,
      githubLogin: null,
    });
    const joined = steps.map((s) => s.text).join(" ");
    expect(joined).toContain("conectar");
    expect(joined).not.toMatch(INTERNAL_TERMS);
  });

  it("Vercel conectada: narra a consulta real", () => {
    const steps = buildReasoningSteps({
      userMessage: "liste meus projetos na Vercel",
      snapshot: {
        connectors: [],
        systemBlock: "",
        githubConnected: false,
        githubLogin: null,
        vercelConnected: true,
        vercelLogin: "jadiel054",
        vercelToken: "vcl_123",
        supabaseConnected: false,
        telegramConnected: false,
        cloudflareConnected: false,
        renderConnected: false,
      },
    });
    const joined = steps.map((s) => s.text).join(" ");
    expect(joined).toContain("Vercel");
    expect(joined).not.toMatch(INTERNAL_TERMS);
  });

  it("avatar sem nome com saudação: narra que vai mostrar as opções", () => {
    const steps = buildReasoningSteps({
      userMessage:
        "Olá pluto, boa madrugada meu querido.. como você está? Troque meu avatar por favor.",
      manifestVersion: "29e180e7",
      manifestNovelties: 320,
    });
    const joined = steps.map((s) => s.text).join(" ");
    expect(joined).toContain("não disse para qual");
    expect(joined).not.toContain("29e180e7");
    expect(joined).not.toContain("320");
    expect(joined).not.toMatch(INTERNAL_TERMS);
  });

  it("conversa geral com anexo e missão: narrativa curta, sem burocracia", () => {
    const steps = buildReasoningSteps({
      userMessage: "bom dia, como você funciona?",
      githubConnected: true,
      githubLogin: "jadiel054",
      artifactsCount: 1,
      hasActiveMission: true,
    });
    const joined = steps.map((s) => s.text).join(" ");
    expect(joined).toContain("arquivo");
    expect(joined).toContain("missão ativa");
    expect(joined).not.toMatch(INTERNAL_TERMS);
  });
});

describe("detectSuggestedConnectors", () => {
  it("suggests GitHub connector when disconnected and query refers to GitHub", () => {
    const suggestions = detectSuggestedConnectors({
      lastUserText: "mostrar meus repositórios",
      assistantText: "Você precisa conectar o GitHub.",
      githubConnected: false,
    });
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0].provider).toBe("github");
  });

  it("suggests Vercel connector when disconnected and query refers to Vercel", () => {
    const suggestions = detectSuggestedConnectors({
      lastUserText: "liste meus projetos na vercel",
      assistantText: "A Vercel não está conectada.",
      vercelConnected: false,
    });
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0].provider).toBe("vercel");
  });
});
