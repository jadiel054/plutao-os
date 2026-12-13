/**
 * Detecção automática de provedor do navegador (decisão do Jadiel,
 * 2026-12-13): ativo é o executável/disponível no servidor, sem prioridade
 * fixa; PLUTAO_COMPUTER_PROVIDER é só preferência opcional.
 */
import { describe, expect, it } from "vitest";
import {
  describeComputerProviderStatus,
  detectComputerProviders,
  normalizeEnvValue,
  resolveComputerProvider,
} from "../workspace";

describe("detecção automática de provedor", () => {
  it("só Kernel configurado: Kernel ativo sem declarar preferência", () => {
    const resolved = resolveComputerProvider({ KERNEL_API_KEY: "chave" });
    expect(resolved.kind).toBe("kernel");
    expect(resolved.preferredKind).toBeNull();
    expect(resolved.reason).toMatch(/detectado automaticamente/);
  });

  it("só Browserless configurado: Browserless ativo", () => {
    expect(resolveComputerProvider({ BROWSERLESS_API_TOKEN: "tok" }).kind).toBe("browserless");
  });

  it("só self-hosted com endpoint válido: self-hosted ativo", () => {
    expect(
      resolveComputerProvider({ SELF_HOSTED_COMPUTER_ENDPOINT: "wss://mini.local/chromium" }).kind
    ).toBe("self-hosted");
  });

  it("ambos executáveis com preferência: preferência vence", () => {
    const env = {
      KERNEL_API_KEY: "chave",
      BROWSERLESS_API_TOKEN: "tok",
      PLUTAO_COMPUTER_PROVIDER: "browserless",
    };
    const resolved = resolveComputerProvider(env);
    expect(resolved.kind).toBe("browserless");
    expect(resolved.reason).toMatch(/preferência/);
  });

  it("preferência não executável cai para o disponível e explica", () => {
    const resolved = resolveComputerProvider({
      PLUTAO_COMPUTER_PROVIDER: "browserless",
      KERNEL_API_KEY: "chave",
    });
    expect(resolved.kind).toBe("kernel");
    expect(resolved.reason).toMatch(/não está executável/);
  });

  it("preferência inválida é ignorada e o executável assume", () => {
    const resolved = resolveComputerProvider({
      PLUTAO_COMPUTER_PROVIDER: "google",
      KERNEL_API_KEY: "chave",
    });
    expect(resolved.kind).toBe("kernel");
    expect(resolved.preferredKind).toBeNull();
  });

  it("nenhum executável: bloqueado listando o que falta por provedor", () => {
    const status = describeComputerProviderStatus({});
    expect(status.configured).toBe(false);
    expect(status.activeKind).toBeNull();
    const missingByKind = Object.fromEntries(
      status.detected.map((provider) => [provider.kind, provider.missingEnvNames])
    );
    expect(missingByKind).toEqual({
      kernel: ["KERNEL_API_KEY"],
      "self-hosted": ["SELF_HOSTED_COMPUTER_ENDPOINT"],
      browserless: ["BROWSERLESS_API_TOKEN"],
    });
  });

  it("endpoint self-hosted inválido na forma não conta como executável", () => {
    const detected = detectComputerProviders({
      SELF_HOSTED_COMPUTER_ENDPOINT: "mini-pc-sem-esquema",
    });
    const selfHosted = detected.find((provider) => provider.kind === "self-hosted");
    expect(selfHosted?.configured).toBe(false);
    expect(selfHosted?.invalidEnvNames).toEqual(["SELF_HOSTED_COMPUTER_ENDPOINT"]);
  });

  it("valor colado com aspas/espaços pelo celular é normalizado", () => {
    expect(normalizeEnvValue('  "kernel" ')).toBe("kernel");
    expect(normalizeEnvValue("'chave'")).toBe("chave");
    const resolved = resolveComputerProvider({
      PLUTAO_COMPUTER_PROVIDER: '"kernel"',
      KERNEL_API_KEY: ' "chave" ',
    });
    expect(resolved.kind).toBe("kernel");
    expect(resolved.preferredKind).toBe("kernel");
  });

  it("status não vaza valores das variáveis", () => {
    const status = describeComputerProviderStatus({
      KERNEL_API_KEY: "segredo-kernel",
      BROWSERLESS_API_TOKEN: "segredo-browserless",
    });
    const serialized = JSON.stringify(status);
    expect(serialized).not.toContain("segredo-kernel");
    expect(serialized).not.toContain("segredo-browserless");
  });
});
