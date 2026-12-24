import { describe, expect, it } from "vitest";
import {
  AGENT_TOOL_REGISTRY,
  getAgentTool,
  listChatExecutableAgentTools,
  resolveHonestToolState,
} from "@plutao/domain";
import { buildCapabilitiesReply, buildManifestSystemBlock, getCapabilityManifest, diffManifest } from "../manifest";
import { botAllowsComputer, normalizeBotToolIds, serializeBotToolIds } from "@/lib/bots/constants";

const ENV = { "servidor-persistente": false } as const;

describe("capacidade honesta (PR-6)", () => {
  it("manifesto não promete 68 executáveis pelo chat", () => {
    const reply = buildCapabilitiesReply();
    expect(reply).not.toContain("executo de verdade 68");
    expect(reply).toContain(`executo de verdade ${listChatExecutableAgentTools().length}`);
    expect(reply).toContain("outra superfície");
    expect(reply).toContain("sem executor");
    expect(reply).toContain("link de afiliado continua etapa manual");
  });

  it("bloco de sistema separa executor-chat de registro", () => {
    const manifest = getCapabilityManifest();
    const block = buildManifestSystemBlock(manifest, diffManifest(manifest, null));
    expect(block).toContain("Executor real pelo chat (só estas");
    expect(block).toContain("system.avatar.set");
    expect(block).not.toContain("devops.db_migration_apply,");
    expect(block).toContain("Registrado não é provado");
  });

  it("estado honesto: chat, outra superfície, registro, indisponível", () => {
    expect(resolveHonestToolState(getAgentTool("system.avatar.set")!, ENV).state).toBe("executor-chat");
    expect(resolveHonestToolState(getAgentTool("system.bots.create")!, ENV).state).toBe("executor-chat");
    expect(resolveHonestToolState(getAgentTool("commerce.store_collect")!, ENV).state).toBe("outra-superficie");
    expect(resolveHonestToolState(getAgentTool("commerce.affiliate_link_batch")!, ENV).state).toBe("registro-sem-executor");
    expect(resolveHonestToolState(getAgentTool("system.effort.set")!, ENV).state).toBe("registro-sem-executor");
    const future = AGENT_TOOL_REGISTRY.find((t) => t.state === "futuro-servidor")!;
    expect(resolveHonestToolState(future, ENV).state).toBe("indisponivel");
    const total = ["executor-chat", "outra-superficie", "registro-sem-executor", "indisponivel"]
      .map((s) => AGENT_TOOL_REGISTRY.filter((t) => resolveHonestToolState(t, ENV).state === s).length)
      .reduce((a, b) => a + b, 0);
    expect(total).toBe(320);
  });

  it("computador na allowlist: legado ligado, marcador desliga, serializa", () => {
    expect(botAllowsComputer([])).toBe(true);
    expect(botAllowsComputer(["note", "filesystem"])).toBe(true);
    expect(normalizeBotToolIds(["note"])).toEqual(["note"]); // legado: quem decide é botAllowsComputer
    expect(botAllowsComputer(["note", "computer:off"])).toBe(false);
    expect(normalizeBotToolIds(["note", "computer:off"])).not.toContain("computer");
    expect(serializeBotToolIds(["note", "computer:off"])).toContain("computer:off");
    expect(serializeBotToolIds(["note", "computer"])).toContain("computer");
  });
});
