import { existsSync } from "node:fs";
import { execSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { executeBrowserSteps, getLocalBrowserConfig, HUMAN_LIKE_CONTEXT_OPTIONS } from "../browserExecutor";

/**
 * Prova end-to-end do backend mínimo de navegador: navigate + extract +
 * screenshot num site público real (https://example.com), com Chromium local
 * e perfil persistente. Só roda com opt-in explícito
 * (PLUTAO_BROWSER_E2E=1) e Chromium disponível — no e2-micro o binário é o
 * chromium do apt (ou o do cache do Playwright). Sem o opt-in o teste é
 * pulado: no CI do GitHub há um Chrome instalado, então o teste rodaria e
 * falharia por não conseguir navegar lá (foi o que quebrou o build da
 * PR #228); no sandbox ele já era pulado por falta de binário.
 */
function findChromium(): string | undefined {
  const fromEnv = process.env.PLAYWRIGHT_CHROMIUM_PATH?.trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  // Cache do Playwright (`npx playwright install chromium`).
  try {
    const cache = execSync("ls -d ~/.cache/ms-playwright/chromium-*/chrome-linux/chrome 2>/dev/null", {
      encoding: "utf8",
    })
      .split("\n")
      .map((s) => s.trim())
      .find((s) => s && existsSync(s));
    if (cache) return cache;
  } catch {
    /* sem cache do Playwright */
  }
  for (const candidate of ["/usr/bin/chromium", "/usr/bin/chromium-browser"]) {
    if (existsSync(candidate)) return candidate;
  }
  try {
    const found = execSync("which chromium chromium-browser google-chrome 2>/dev/null", {
      encoding: "utf8",
    })
      .split("\n")
      .map((s) => s.trim())
      .find(Boolean);
    if (found) return found;
  } catch {
    /* sem binário no PATH */
  }
  // NÃO usar /opt/meta-chromium/chrome: é o build gerenciado do Hatch e
  // recusa iniciar fora do contexto gerenciado ("Hatch WebGL domain policy
  // is required for browser startup"). No e2-micro o binário é o chromium
  // do apt (ou o do cache do Playwright), cobertos acima.
  return undefined;
}

const chromiumPath = findChromium();
const hasChromium = Boolean(chromiumPath);
// Opt-in explícito: o e2e real só roda onde há Chromium de verdade E a
// variável foi ligada (e2-micro). Sem ela, pula — inclusive no CI.
const runRealBrowserE2E = hasChromium && process.env.PLUTAO_BROWSER_E2E === "1";

describe("browserExecutor (local Playwright)", () => {
  it("opções de contexto human-like: UA de Chrome em Linux, locale e timezone pt-BR", () => {
    expect(HUMAN_LIKE_CONTEXT_OPTIONS.userAgent).toContain("X11; Linux x86_64");
    expect(HUMAN_LIKE_CONTEXT_OPTIONS.userAgent).toContain("Chrome/131.0.0.0");
    expect(HUMAN_LIKE_CONTEXT_OPTIONS.locale).toBe("pt-BR");
    expect(HUMAN_LIKE_CONTEXT_OPTIONS.timezoneId).toBe("America/Sao_Paulo");
    expect(HUMAN_LIKE_CONTEXT_OPTIONS.viewport).toEqual({ width: 1280, height: 720 });
    expect(HUMAN_LIKE_CONTEXT_OPTIONS.extraHTTPHeaders?.["Accept-Language"]).toContain("pt-BR");
  });

  it("desabilitado sem backend configurado", () => {
    const config = getLocalBrowserConfig();
    if (process.env.PLAYWRIGHT_CHROMIUM_PATH || process.env.PLUTAO_BROWSER_LOCAL) {
      expect(config.enabled).toBe(true);
    } else {
      expect(config.enabled).toBe(false);
    }
  });

  it.skipIf(!runRealBrowserE2E)("navigate + extract + screenshot em site público", async () => {
    const profileDir = path.join(os.tmpdir(), `plutao-browser-test-${Date.now()}`);
    const { results, ok } = await executeBrowserSteps(
      [
        { type: "navigate", url: "https://example.com" },
        { type: "extract", selector: "h1" },
        { type: "screenshot" },
      ],
      {
        config: {
          enabled: true,
          executablePath: chromiumPath,
          profileDir,
        },
      }
    );

    expect(ok).toBe(true);
    expect(results).toHaveLength(3);
    expect(results[0].ok).toBe(true);
    // example.com tem <h1>Example Domain</h1> — prova de extração real.
    expect(results[1].ok).toBe(true);
    expect(results[1].text).toContain("Example Domain");
    expect(results[2].ok).toBe(true);
    expect(results[2].screenshotBase64).toMatch(/^iVBOR/); // PNG em base64
  }, 60_000);

  it("rejeita URL bloqueada antes de executar (sem subir o navegador)", async () => {
    const profileDir = path.join(os.tmpdir(), `plutao-browser-test-${Date.now()}`);
    const { results, ok } = await executeBrowserSteps(
      [{ type: "navigate", url: "http://localhost:3000/admin" }],
      {
        config: { enabled: true, executablePath: chromiumPath, profileDir },
      }
    );
    expect(ok).toBe(false);
    expect(results[0].error).toBe("BROWSER_URL_BLOCKED");
  });

  it("rejeita IP privado (urlGuard) antes de executar, mesmo com host válido no planner", async () => {
    // validateBrowserUrl só bloqueia localhost/127.0.0.1; o urlGuard cobre
    // 10/8, 192.168/16, 169.254.169.254 (metadata) e loopback opaco.
    const profileDir = path.join(os.tmpdir(), `plutao-browser-test-${Date.now()}`);
    const { results, ok } = await executeBrowserSteps(
      [{ type: "navigate", url: "http://192.168.1.1/admin" }],
      {
        config: { enabled: true, executablePath: chromiumPath, profileDir },
      }
    );
    expect(ok).toBe(false);
    expect(results[0].error).toBe("BROWSER_URL_BLOCKED");
  });
});
