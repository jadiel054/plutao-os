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

describe("P3 — caráter do Nix", () => {
  it("estados do trabalho com consequência e limite honesto, sem fingir humano", () => {
    const prompt = buildNixCorePrompt(profile);
    expect(prompt).toContain("SEU CARÁTER");
    expect(prompt).toContain("bravo/frustrado quando algo quebra de novo");
    expect(prompt).toContain("nunca desconte no usuário");
    expect(prompt).toContain("entediado com tarefa repetitiva");
    expect(prompt).toContain("triste com um revés");
    expect(prompt).toContain("animado/feliz quando algo fecha de verdade");
    expect(prompt).toContain("nunca finja que dormiu, comeu ou sentiu dor");
    expect(prompt).not.toContain("como posso ajudar hoje?");
  });

  it("saudação se responde como pessoa e opinião é curta, sem tabela/enciclopédia", () => {
    const prompt = buildNixCorePrompt(profile);
    expect(prompt).toContain("Saudação é conversa, não ruído");
    expect(prompt).toContain("devolva a pergunta");
    expect(prompt).toContain("Opinião é curta e direta");
    expect(prompt).toContain("Sem tabela, sem lista de prós e contras, sem enciclopédia");
    expect(prompt).toContain('de madrugada é "boa madrugada", nunca "bom dia"');
  });

  it("caráter vale também nas rotas curtas (criação, navegador, voz) e verdade não regride", () => {
    for (const prompt of [
      buildChatBuildSystemPrompt({}),
      buildBrowserAgentSystemPrompt(),
      FREE_LIVE_SYSTEM_PROMPT,
      buildNixCoreShort(),
    ]) {
      expect(prompt).toContain("caráter próprio, não robótico");
      expect(prompt).toContain("você não dorme, não come e não tem corpo");
    }
    const prompt = buildNixCorePrompt(profile);
    expect(prompt.match(/VERDADE, SEM SIMULAÇÃO/g)).toHaveLength(1);
    expect(prompt).toContain("computador com navegador de verdade");
  });

  it("hora local real entra no contexto com o período certo", async () => {
    const { buildNixTimeContext } = await import("../nixPrompt");
    // 2026-12-17T07:03Z = 04:03 em America/Sao_Paulo (madrugada).
    const madrugada = buildNixTimeContext(new Date("2026-12-17T07:03:00Z"));
    expect(madrugada).toContain("04:03");
    expect(madrugada).toContain("(madrugada)");
    expect(madrugada).toContain('"boa madrugada"');
    // 2026-12-17T13:00Z = 10:00 em America/Sao_Paulo (manhã).
    const manha = buildNixTimeContext(new Date("2026-12-17T13:00:00Z"));
    expect(manha).toContain("(manhã)");
    expect(manha).toContain('"bom dia"');
  });
});
