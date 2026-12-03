/**
 * Contrato @huggingface/transformers v4 (corrige CVE-2026-140252 / GHSA-25mm-r35j-6hgm).
 *
 * O repositório força `@huggingface/transformers@^4.3.2` via override de npm
 * (a cadeia antiga 3.x → onnxruntime-node 1.21 → tar@7.5.22 estava vulnerável
 * e o kokoro-js@1.2.1 ainda pede transformers ^3.5.1, sem correção upstream).
 *
 * Este teste garante que a versão instalada exporta TUDO o que o código do
 * Plutão e o kokoro-js usam:
 *  - LocalProvider / downloadManager: `pipeline`;
 *  - kokoro-js: `StyleTextToSpeech2Model`, `AutoTokenizer`, `Tensor`,
 *    `RawAudio`, `env`.
 * Se um upgrade futuro remover algum desses exports, o teste quebra ANTES de
 * a quebra silenciosa chegar ao usuário (voz/tts e modelos locais).
 */

import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

/** Localiza o package.json real do módulo (o subpath ./package.json não é exportado). */
function resolvePackageJson(): { version: string } {
  const require = createRequire(import.meta.url);
  const entry = require.resolve("@huggingface/transformers");
  let dir = dirname(entry);
  for (let i = 0; i < 10; i += 1) {
    const candidate = join(dir, "package.json");
    try {
      const parsed = JSON.parse(readFileSync(candidate, "utf8")) as { name?: string; version?: string };
      if (parsed.name === "@huggingface/transformers") return parsed as { version: string };
    } catch {
      // continua subindo
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error("package.json de @huggingface/transformers não encontrado a partir do entrypoint resolvido");
}

describe("contrato @huggingface/transformers v4", () => {
  it("exporta a API usada pelo LocalProvider, downloadManager e kokoro-js", async () => {
    const transformers = (await import("@huggingface/transformers")) as Record<string, unknown>;

    // Usado por packages/domain/src/runtime/providers/localProvider.ts e
    // apps/web/src/lib/localModels/downloadManager.ts
    expect(typeof transformers.pipeline).toBe("function");
    expect(transformers.env).toBeDefined();

    // Usado por kokoro-js (voz local, engine de TTS)
    expect(typeof transformers.StyleTextToSpeech2Model).toBe("function");
    expect(typeof transformers.AutoTokenizer).toBe("function");
    expect(typeof transformers.Tensor).toBe("function");
    expect(typeof transformers.RawAudio).toBe("function");
  });

  it("versão instalada é >= 4.x (faixa corrigida da cadeia do tar)", () => {
    const { version } = resolvePackageJson();
    const major = Number(version.split(".")[0]);
    expect(Number.isFinite(major)).toBe(true);
    expect(major).toBeGreaterThanOrEqual(4);
  });
});
