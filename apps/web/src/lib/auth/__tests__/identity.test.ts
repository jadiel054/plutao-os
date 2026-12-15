import { describe, expect, it } from "vitest";
import { userDisplayName, userInitial } from "../identity";
import { sanitizeSocialAvatarUrl, validateAvatarBytes } from "../avatarImage";

describe("identidade do usuário", () => {
  it("nome real vence em todas as telas", () => {
    expect(userDisplayName({ name: "Jadiel Alves", email: "jadiel@exemplo.com" })).toBe(
      "Jadiel Alves"
    );
    expect(userInitial({ name: "Jadiel Alves", email: "x@exemplo.com" })).toBe("J");
  });

  it("sem nome usa a parte local do email, nunca 'Usuário'/'U'", () => {
    expect(userDisplayName({ name: null, email: "jadiel.alves@exemplo.com" })).toBe(
      "jadiel.alves"
    );
    expect(userInitial({ name: "  ", email: "jadiel@exemplo.com" })).toBe("J");
  });

  it("sem nome e sem email cai para Conta Plutão", () => {
    expect(userDisplayName({})).toBe("Conta Plutão");
    expect(userInitial({})).toBe("C");
  });
});

describe("foto de perfil", () => {
  it("aceita PNG pela assinatura", () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
    expect(validateAvatarBytes(png)).toEqual({ ok: true, mime: "image/png" });
  });

  it("recusa arquivo disfarçado e arquivo grande", () => {
    const fake = new TextEncoder().encode("<html>oi</html>");
    expect(validateAvatarBytes(fake).ok).toBe(false);
    const big = new Uint8Array(2 * 1024 * 1024 + 1);
    big.set([0x89, 0x50, 0x4e, 0x47]);
    const result = validateAvatarBytes(big);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(413);
  });

  it("URL social só https", () => {
    expect(sanitizeSocialAvatarUrl("https://lh3.googleusercontent.com/a/foto")).toContain(
      "https://"
    );
    expect(sanitizeSocialAvatarUrl("http://exemplo.com/foto.png")).toBeNull();
    expect(sanitizeSocialAvatarUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeSocialAvatarUrl(null)).toBeNull();
  });
});
