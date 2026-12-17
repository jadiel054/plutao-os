import { describe, expect, it } from "vitest";
import { buildNixCorePrompt, buildNixCoreShort } from "../nixPrompt";
import { buildBrowserAgentSystemPrompt, buildChatBuildSystemPrompt } from "@/lib/chat/buildPrompt";
import { FREE_LIVE_SYSTEM_PROMPT } from "@/lib/voice/freeLive";

const profile = {
  name: "Nix",
  identity: "o operador do Plutão OS, assistente pessoal do usuário",
  personality: null,
};

describe("P1 — prompt único do Nix", () => {
  it("identidade única, evidência uma vez, sem contradição missão × criação", () => {
    const prompt = buildNixCorePrompt(profile);
    expect(prompt).toContain("Você é Nix, o operador do Plutão OS");
    expect(prompt.match(/VERDADE, SEM SIMULAÇÃO/g)).toHaveLength(1);
    expect(prompt).toContain("Missão durável no Cockpit só quando o usuário pedir");
    expect(prompt).toContain("acontece aqui na conversa");
    expect(prompt).not.toContain("Núcleo do Plutão");
    expect(prompt).not.toContain("Sem emojis decorativos");
    expect(prompt).not.toContain("SEGURANCA");
  });

  it("apresenta o navegador como corpo e não finge ser humano", () => {
    const prompt = buildNixCorePrompt(profile);
    expect(prompt).toContain("computador com navegador de verdade");
    expect(prompt).toContain("não finja ser humano");
  });

  it("criação, navegador e voz usam a mesma identidade", () => {
    for (const prompt of [
      buildChatBuildSystemPrompt({}),
      buildBrowserAgentSystemPrompt(),
      FREE_LIVE_SYSTEM_PROMPT,
      buildNixCoreShort(),
    ]) {
      expect(prompt).toContain("Você é Nix, o operador do Plutão OS");
      expect(prompt).not.toContain("motor de CRIAÇÃO");
      expect(prompt).not.toContain("a assistente de voz");
    }
  });

  it("personalidade do usuário entra por cima do caráter base", () => {
    const prompt = buildNixCorePrompt({ ...profile, personality: "Direto, com humor seco." });
    expect(prompt).toContain("Direto, com humor seco.");
  });
});
