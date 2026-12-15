import { describe, expect, it, vi } from "vitest";
import {
  AGENT_TOOL_REGISTRY,
  getAgentTool,
  listAgentToolsByState,
  listExecutableAgentTools,
  resolveAgentToolAvailability,
  validateAgentToolRegistry,
} from "@plutao/domain";
import { detectToolEnvironment } from "../environment";
import { getCapabilityManifest } from "@/lib/capabilities/manifest";
import { decideSimulation } from "@/lib/chat/simulationGuard";
import {
  parseAvatarSwitchWithoutWord,
  runInternalToolTurn,
  type InternalToolDeps,
} from "../internalTools";

function deps(overrides: Partial<InternalToolDeps> = {}): InternalToolDeps {
  return {
    preferences: {},
    patchPreferences: vi.fn(async () => ({ ok: true as const })),
    profile: { name: "Jadiel", email: "jadiel@example.com", hasPhoto: false },
    agentName: "Nix",
    manifestSummary: "resumo do manifesto",
    ...overrides,
  };
}

describe("registro declarativo de ferramentas (categoria 1)", () => {
  it("tem as 320 ferramentas do estudo, válidas e sem duplicar", () => {
    expect(AGENT_TOOL_REGISTRY).toHaveLength(320);
    expect(validateAgentToolRegistry()).toEqual([]);
    expect(listAgentToolsByState("futuro-servidor")).toHaveLength(15);
  });

  it("futuro com servidor: condição de ambiente acende sozinha na VPS", () => {
    const future = listAgentToolsByState("futuro-servidor");
    for (const tool of future) {
      expect(tool.environment).toBe("servidor-persistente");
      const semServidor = resolveAgentToolAvailability(tool, {
        "servidor-persistente": false,
      });
      expect(semServidor.executable).toBe(false);
      expect(semServidor.reason).toContain("aguardando ambiente");
    }
    // Detecção automática: flag declarada ou computador self-hosted.
    expect(detectToolEnvironment({})["servidor-persistente"]).toBe(false);
    expect(
      detectToolEnvironment({ PLUTAO_PERSISTENT_SERVER: "true" })["servidor-persistente"]
    ).toBe(true);
    expect(
      detectToolEnvironment({ SELF_HOSTED_COMPUTER_ENDPOINT: "https://vps.example.com" })[
        "servidor-persistente"
      ]
    ).toBe(true);
    expect(
      detectToolEnvironment({ SELF_HOSTED_COMPUTER_ENDPOINT: "não-é-url" })[
        "servidor-persistente"
      ]
    ).toBe(false);
  });

  it("ferramenta existe tem executor; sem executor declara estado", () => {
    for (const tool of listExecutableAgentTools()) {
      expect(tool.state).toBe("existe");
      expect(tool.executor).not.toBe("nenhum");
    }
    expect(getAgentTool("system.avatar.set")?.state).toBe("existe");
    expect(getAgentTool("system.effort.set")?.state).toBe("precisa-funcionalidade");
    expect(getAgentTool("system.effort.set")?.executor).toBe("nenhum");
  });

  it("manifesto é gerado também do registro, com estado real", () => {
    const manifest = getCapabilityManifest();
    const entry = manifest.entries.find((e) => e.id === "ferramenta:system.avatar.set");
    expect(entry?.detail).toContain("estado: existe");
    const effort = manifest.entries.find((e) => e.id === "ferramenta:system.effort.set");
    expect(effort?.detail).toContain("precisa-funcionalidade");
  });
});

describe("prova da fatia: avatar pelo chat com evidência", () => {
  it("'troque para o serafim' (sem a palavra avatar) troca de verdade", async () => {
    const patch = vi.fn(async () => ({ ok: true as const }));
    const result = await runInternalToolTurn("troque para o serafim", deps({ patchPreferences: patch }));
    expect(result?.tool).toBe("system.avatar.set");
    expect(patch).toHaveBeenCalledWith({ agentAvatar: "serafim" });
    expect(result?.reply).toContain("Serafim");
    expect(result?.uiEffect).toEqual({ type: "avatar", avatar: "serafim" });
    // Trava anti-simulação: com evidência, a confirmação passa.
    const decision = decideSimulation({
      assistantText: result!.reply,
      executedEvidence: [result!.evidence],
    });
    expect(decision.blocked).toBe(false);
  });

  it("com palavra avatar e descrição continua funcionando", async () => {
    const result = await runInternalToolTurn("usa o avatar do robô anjo", deps());
    expect(result?.tool).toBe("system.avatar.set");
    expect(result?.uiEffect).toEqual({ type: "avatar", avatar: "serafim" });
  });

  it("persona ativa também troca o avatar dela", async () => {
    const patch = vi.fn(async () => ({ ok: true as const }));
    await runInternalToolTurn(
      "troca seu avatar para Vega",
      deps({
        patchPreferences: patch,
        preferences: {
          activePersonaId: "p1",
          personas: [{ id: "p1", name: "Vega", avatar: "nix" }],
        },
      })
    );
    expect(patch).toHaveBeenCalledWith({
      agentAvatar: "vega",
      personas: [{ id: "p1", name: "Vega", avatar: "vega" }],
    });
  });

  it("falha ao salvar vira resposta honesta, sem confirmar troca", async () => {
    const result = await runInternalToolTurn(
      "troque para o serafim",
      deps({ patchPreferences: async () => ({ ok: false as const, error: "banco fora" }) })
    );
    expect(result?.reply).toContain("não consegui salvar");
    expect(result?.uiEffect).toBeUndefined();
  });

  it("'quais avatares tem?' lista os reais sem simular", async () => {
    const result = await runInternalToolTurn("quais avatares tem?", deps());
    expect(result?.tool).toBe("system.avatar.list");
    expect(result?.reply).toContain("Serafim");
    expect(result?.reply).toContain("24 avatares");
  });

  it("conversa comum não é interceptada", async () => {
    expect(await runInternalToolTurn("bom dia, tudo bem?", deps())).toBeNull();
    expect(parseAvatarSwitchWithoutWord("o serafim é bonito")).toBeNull();
  });
});

describe("tema, perfil, navegação e declaração honesta", () => {
  it("troca paleta pelo nome e devolve efeito de UI", async () => {
    const patch = vi.fn(async () => ({ ok: true as const }));
    const result = await runInternalToolTurn(
      "troca o tema para oceano noturno",
      deps({ patchPreferences: patch })
    );
    expect(result?.tool).toBe("system.theme.set");
    expect(patch).toHaveBeenCalledWith({ appearance: { palette: "oceano-noturno" } });
    expect(result?.uiEffect).toEqual({ type: "palette", palette: "oceano-noturno" });
  });

  it("lista paletas reais", async () => {
    const result = await runInternalToolTurn("quais temas tem?", deps());
    expect(result?.tool).toBe("system.theme.list");
    expect(result?.reply).toContain("Noite Índigo");
  });

  it("perfil vem do registro, não do modelo", async () => {
    const result = await runInternalToolTurn("qual meu nome e email cadastrados?", deps());
    expect(result?.tool).toBe("system.profile.get");
    expect(result?.reply).toContain("jadiel@example.com");
  });

  it("navega para tela real do navModel", async () => {
    const result = await runInternalToolTurn("abre o cockpit", deps());
    expect(result?.tool).toBe("system.navigate");
    expect(result?.uiEffect).toEqual({ type: "navigate", route: "/cockpit" });
  });

  it("esforço declara estado real em vez de simular (sobreposição F4)", async () => {
    const result = await runInternalToolTurn("coloca esforço alto", deps());
    expect(result?.tool).toBe("system.effort.set");
    expect(result?.reply).toContain("precisa-funcionalidade");
    expect(result?.reply).toContain("não vou fingir");
  });

  it("capacidades respondem do manifesto", async () => {
    const result = await runInternalToolTurn("o que você consegue fazer?", deps());
    expect(result?.tool).toBe("system.capabilities.manifest");
    expect(result?.reply).toBe("resumo do manifesto");
  });
});
