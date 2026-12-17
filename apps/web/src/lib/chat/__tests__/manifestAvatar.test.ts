import { describe, expect, it } from "vitest";
import {
  buildAvatarOptionsReply,
  detectAvatarRequestWithoutChoice,
  parseAvatarCommand,
} from "@/lib/chat/avatarCommand";
import {
  buildManifestSystemBlock,
  diffManifest,
  getCapabilityManifest,
  manifestHash,
  manifestSeenRecord,
  readManifestSeen,
} from "@/lib/capabilities/manifest";
import { PERSONA_AVATAR_IDS } from "@/lib/preferences/personalization";

describe("avatar sem escolha não simula troca", () => {
  it("detecta o caso reportado e variantes sem nome", () => {
    expect(detectAvatarRequestWithoutChoice("Troquei meu avatar")).toBe(true);
    expect(detectAvatarRequestWithoutChoice("troca seu avatar")).toBe(true);
    expect(detectAvatarRequestWithoutChoice("quero outro avatar")).toBe(true);
    expect(detectAvatarRequestWithoutChoice("quais avatares você tem?")).toBe(true);
  });

  it("com nome/descrição, a troca real tem precedência", () => {
    expect(parseAvatarCommand("troca seu avatar para Vega")).toBe("vega");
    expect(detectAvatarRequestWithoutChoice("troca seu avatar para Vega")).toBe(false);
    expect(detectAvatarRequestWithoutChoice("usa o avatar do robô anjo")).toBe(false);
  });

  it("conversa comum não é interceptada", () => {
    expect(detectAvatarRequestWithoutChoice("meu avatar ficou legal")).toBe(false);
    expect(detectAvatarRequestWithoutChoice("bom dia, tudo bem?")).toBe(false);
  });

  it("resposta lista o catálogo real inteiro e não confirma troca", () => {
    const reply = buildAvatarOptionsReply("Nix");
    expect(reply).toContain("Ainda não troquei nada");
    expect(reply).toContain(`${PERSONA_AVATAR_IDS.length} avatares`);
    expect(reply).toContain("Vega");
    expect(reply).toContain("Serafim");
    expect(reply).not.toContain("avatar atualizado");
  });
});

describe("manifesto de capacidades gerado do código", () => {
  it("inclui telas, avatares, capacidades e tools reais", () => {
    const manifest = getCapabilityManifest();
    const ids = new Set(manifest.entries.map((e) => e.id));
    expect(ids.has("tela:/chat")).toBe(true);
    expect(ids.has("avatar:vega")).toBe(true);
    expect(manifest.entries.some((e) => e.id.startsWith("capacidade:"))).toBe(true);
    expect(manifest.entries.some((e) => e.id.startsWith("tool:"))).toBe(true);
    expect(manifest.version).toHaveLength(8);
  });

  it("versão é hash do conteúdo: mudou entrada, mudou versão", () => {
    expect(manifestHash("a")).not.toBe(manifestHash("b"));
    expect(manifestHash("mesmo")).toBe(manifestHash("mesmo"));
  });

  it("diff detecta novidade e remoção; primeira vez não é novidade", () => {
    const manifest = getCapabilityManifest();
    const first = diffManifest(manifest, null);
    expect(first.firstSeen).toBe(true);
    expect(first.added).toHaveLength(0);

    const seen = manifestSeenRecord(manifest);
    expect(diffManifest(manifest, seen).changed).toBe(false);

    const oldSeen = {
      version: "00000000",
      ids: [...seen.ids.filter((id) => id !== "avatar:vega"), "tela:/sumiu"],
    };
    const diff = diffManifest(manifest, readManifestSeen(oldSeen));
    expect(diff.changed).toBe(true);
    expect(diff.added.map((e) => e.id)).toContain("avatar:vega");
    expect(diff.removedIds).toContain("tela:/sumiu");

    const block = buildManifestSystemBlock(manifest, diff);
    expect(block).toContain("NOVIDADES");
    expect(block).toContain("Vega");
    expect(block).toContain("declare o que não existe");
  });
});

