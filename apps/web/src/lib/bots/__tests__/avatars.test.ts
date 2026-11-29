/**
 * Biblioteca de avatares de robôs (0037).
 *
 * Garantias: catálogo mínimo exigido pelo produto (14 avatares, 7 femininos
 * e 7 masculinos), ids únicos e validação server-side fail-closed.
 */
import { describe, expect, it } from "vitest";
import {
  BOT_AVATAR_IDS,
  BOT_AVATAR_LIBRARY,
  isBotAvatarId,
  normalizeBotAvatar,
} from "../avatars";

describe("BOT_AVATAR_LIBRARY", () => {
  it("tem pelo menos 14 avatares com ids únicos", () => {
    expect(BOT_AVATAR_LIBRARY.length).toBeGreaterThanOrEqual(14);
    expect(new Set(BOT_AVATAR_IDS).size).toBe(BOT_AVATAR_IDS.length);
  });

  it("tem 7 com apresentação feminina e 7 com masculina", () => {
    const feminina = BOT_AVATAR_LIBRARY.filter((e) => e.presentation === "feminina");
    const masculina = BOT_AVATAR_LIBRARY.filter((e) => e.presentation === "masculina");
    expect(feminina.length).toBe(7);
    expect(masculina.length).toBe(7);
  });

  it("cada entrada tem label e accent definidos", () => {
    for (const entry of BOT_AVATAR_LIBRARY) {
      expect(entry.label.trim().length).toBeGreaterThan(0);
      expect(entry.accent).toMatch(/^#[0-9a-fA-F]{6}$/);
    }
  });
});

describe("isBotAvatarId / normalizeBotAvatar", () => {
  it("aceita apenas ids da biblioteca", () => {
    expect(isBotAvatarId("aurora")).toBe(true);
    expect(isBotAvatarId("atlas")).toBe(true);
    expect(isBotAvatarId("inexistente")).toBe(false);
    expect(isBotAvatarId(null)).toBe(false);
    expect(isBotAvatarId(42)).toBe(false);
  });

  it("normaliza id válido e mantém emoji curto", () => {
    expect(normalizeBotAvatar(" nova ")).toBe("nova");
    expect(normalizeBotAvatar("🤖")).toBe("🤖");
    expect(normalizeBotAvatar("🤖".repeat(5))).toBe("🤖🤖🤖🤖🤖");
    expect(normalizeBotAvatar("🤖".repeat(9))).toBeNull();
    expect(normalizeBotAvatar("")).toBeNull();
    expect(normalizeBotAvatar(undefined)).toBeNull();
  });
});
