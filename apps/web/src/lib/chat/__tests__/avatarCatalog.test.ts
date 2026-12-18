import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PERSONA_AVATARS,
  PERSONA_AVATAR_IDS,
  resolveEffectiveAgentIdentity,
  resolvePersonaAvatarId,
  sanitizeAgentAvatar,
} from "@/lib/preferences/personalization";
import { parseAvatarCommand } from "@/lib/chat/avatarCommand";
import { pickAgentReaction } from "@/lib/chat/agentReaction";

describe("catálogo de avatares", () => {
  it("tem 24 opções nomeadas, organizadas e com imagem local no repo", () => {
    expect(PERSONA_AVATAR_IDS).toHaveLength(24);
    const labels = new Set<string>();
    for (const id of PERSONA_AVATAR_IDS) {
      const preset = PERSONA_AVATARS[id];
      expect(preset.label.length).toBeGreaterThan(1);
      expect(preset.description.length).toBeGreaterThan(5);
      expect(labels.has(preset.label)).toBe(false);
      labels.add(preset.label);
      expect(preset.src).toBe(`/avatars/${id}.webp`);
      expect(existsSync(join(process.cwd(), "apps/web/src/lib/avatars/data", `${id}.ts`))).toBe(true);
    }
  });

  it("ids legados de glifo migram para o avatar equivalente", () => {
    expect(resolvePersonaAvatarId("orbita")).toBe("orbito");
    expect(resolvePersonaAvatarId("chama")).toBe("orbe-ambar");
    expect(resolvePersonaAvatarId("lumen")).toBe("aurora");
    expect(resolvePersonaAvatarId("floresta")).toBe("mel");
    expect(resolvePersonaAvatarId("mono")).toBe("eclipse");
    expect(resolvePersonaAvatarId("https://evil.example/x.png")).toBeNull();
    expect(sanitizeAgentAvatar("vega")).toEqual({ ok: true, value: "vega" });
    expect(sanitizeAgentAvatar("desconhecido").ok).toBe(false);
  });

  it("avatar selecionado vale sem persona; persona ativa prevalece", () => {
    const base = { name: "Nix", identity: "operador", personality: null };
    expect(resolveEffectiveAgentIdentity(base, [], null, "raposa").avatar).toBe("raposa");
    expect(resolveEffectiveAgentIdentity(base, [], null).avatar).toBe("orbe");
    const persona = {
      id: "trabalho",
      name: "Trabalho",
      identity: "",
      personality: null,
      avatar: "vesper" as const,
      createdAt: null,
    };
    expect(resolveEffectiveAgentIdentity(base, [persona], "trabalho", "raposa").avatar).toBe(
      "vesper"
    );
  });
});

describe("troca de avatar pelo chat", () => {
  it("reconhece pedido explícito por nome", () => {
    expect(parseAvatarCommand("troca seu avatar para Vega")).toBe("vega");
    expect(parseAvatarCommand("muda o avatar pra Raposa")).toBe("raposa");
    expect(parseAvatarCommand("usa o avatar Orbe Âmbar")).toBe("orbe-ambar");
    expect(parseAvatarCommand("quero o avatar da Íris")).toBe("iris");
  });

  it("reconhece pela descrição", () => {
    expect(parseAvatarCommand("troca seu avatar para o robô anjo")).toBe("serafim");
    expect(parseAvatarCommand("muda meu avatar para a garota cacheada")).toBe("mel");
  });

  it("não intercepta conversa comum nem menção sem troca", () => {
    expect(parseAvatarCommand("o avatar da Vega é bonito")).toBeNull();
    expect(parseAvatarCommand("cria uma missão para amanhã")).toBeNull();
    expect(parseAvatarCommand("troca a cor do botão para azul")).toBeNull();
    expect(parseAvatarCommand("")).toBeNull();
  });
});

describe("reação do agente no chat principal", () => {
  it("reage ao contexto, com prioridade de conquista e problema", () => {
    expect(pickAgentReaction("consegui, deu certo!")).toBe("🎉");
    expect(pickAgentReaction("deu erro no link, como resolve?")).toBe("😬");
    expect(pickAgentReaction("obrigado!")).toBe("🙏");
    expect(pickAgentReaction("kkkk muito bom")).toBe("😂");
    expect(pickAgentReaction("tive uma ideia nova")).toBe("💡");
    expect(pickAgentReaction("bom dia!")).toBe("👋");
    expect(pickAgentReaction("oi, como faço isso?")).toBe("🤔");
  });

  it("não reage a tudo: tarefa e mensagem longa ficam sem reação", () => {
    expect(pickAgentReaction("cria um relatório com as vendas do mês")).toBeNull();
    expect(pickAgentReaction("organiza minha agenda de amanhã")).toBeNull();
    expect(pickAgentReaction("erro " + "x".repeat(300))).toBeNull();
    expect(pickAgentReaction("")).toBeNull();
  });
});
