import { describe, expect, it } from "vitest";
import { BRAND_ICONS } from "../iconData";
import { GET } from "@/app/brand/[file]/route";
import { DEFAULT_PERSONA_AVATAR } from "@/lib/preferences/personalization";

describe("identidade Órbita", () => {
  it("ícones decodificam como PNG/ICO reais", () => {
    for (const [name, icon] of Object.entries(BRAND_ICONS)) {
      const bytes = Buffer.from(icon.base64, "base64");
      expect(bytes.length).toBeGreaterThan(1000);
      if (name.endsWith(".png")) {
        expect(bytes.subarray(0, 8)).toEqual(
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
        );
        expect(icon.type).toBe("image/png");
      } else {
        expect(bytes.subarray(0, 4)).toEqual(Buffer.from([0, 0, 1, 0]));
        expect(icon.type).toBe("image/x-icon");
      }
    }
    expect(Object.keys(BRAND_ICONS).sort()).toEqual([
      "apple-icon.png",
      "favicon.ico",
      "icon-192.png",
      "icon-512.png",
    ]);
  });

  it("rota /brand serve o ícone e 404 para desconhecido", async () => {
    const ok = await GET(new Request("http://localhost/brand/icon-512.png"), {
      params: Promise.resolve({ file: "icon-512.png" }),
    });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("image/png");

    const missing = await GET(new Request("http://localhost/brand/x.png"), {
      params: Promise.resolve({ file: "x.png" }),
    });
    expect(missing.status).toBe(404);
  });

  it("nenhuma referência web aponta para o asset antigo em public/", async () => {
    const { readFile } = await import("node:fs/promises");
    const path = await import("node:path");
    const root = path.resolve(process.cwd(), "apps/web");
    const files = [
      "src/app/.well-known/oauth-authorization-server/route.ts",
      "src/app/.well-known/oauth-protected-resource/route.ts",
      "src/lib/notifications/notifyService.ts",
      "src/app/layout.tsx",
      "public/manifest.webmanifest",
    ];
    for (const file of files) {
      const text = await readFile(path.join(root, file), "utf8");
      expect(text).not.toContain("/icon.png");
      expect(text).not.toContain("/icons/icon_192.png");
      expect(text).not.toContain("apple-touch-icon.png");
    }
    const config = await readFile(path.join(root, "next.config.ts"), "utf8");
    expect(config).toContain('source: "/favicon.ico"');
    expect(config).toContain('destination: "/brand/favicon.ico"');
  });

  it("avatar padrão do agente é o Orbe", () => {
    expect(DEFAULT_PERSONA_AVATAR).toBe("orbe");
  });
});
