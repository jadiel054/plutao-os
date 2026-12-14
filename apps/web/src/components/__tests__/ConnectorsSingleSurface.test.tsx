// @vitest-environment jsdom
/**
 * Fatia A — Conectores sem duplicação.
 *
 * Uma lista, um estado, uma verdade: a página `/conectores`
 * (`ConnectorsExperience`). Configurações e a folha do chat são
 * ponteiros — não buscam `/api/connectors`, não embutem a lista e não
 * mantêm estado próprio. Estes testes travam essa convergência.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { SettingsConnectorsSection } from "@/components/SettingsConnectorsSection";
import { ConnectorsSheet } from "@/components/ConnectorsSheet";
import { CONNECTORS_HREF } from "@/lib/connectors/surface";

(globalThis as unknown as { React: typeof React }).React = React;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function source(rel: string): string {
  return readFileSync(path.join(process.cwd(), rel), "utf-8");
}

describe("superfície única de Conectores", () => {
  it("a rota canônica é /conectores", () => {
    expect(CONNECTORS_HREF).toBe("/conectores");
  });

  it("Configurações aponta para /conectores sem buscar nem listar conectores", () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error("não deveria buscar");
    });
    vi.stubGlobal("fetch", fetchSpy);

    render(<SettingsConnectorsSection />);

    const cta = screen.getByRole("link", { name: /Abrir Conectores/ });
    expect(cta.getAttribute("href")).toBe("/conectores");
    expect(cta.className).toContain("min-h-11");
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("folha do chat aponta para /conectores sem lista nem estado próprio", () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error("não deveria buscar");
    });
    vi.stubGlobal("fetch", fetchSpy);
    const onClose = vi.fn();

    render(<ConnectorsSheet open onClose={onClose} />);

    const dialog = screen.getByRole("dialog", { name: "Conectores" });
    expect(dialog).toBeTruthy();
    const cta = screen.getByRole("link", { name: /Abrir Conectores/ });
    expect(cta.getAttribute("href")).toBe("/conectores");
    expect(cta.className).toContain("min-h-11");
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();

    fireEvent.click(cta);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("folha fechada não renderiza nada e Escape fecha a aberta", () => {
    const onClose = vi.fn();
    const { rerender } = render(<ConnectorsSheet open={false} onClose={onClose} />);
    expect(screen.queryByRole("dialog")).toBeNull();

    rerender(<ConnectorsSheet open onClose={onClose} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("nenhuma tela admite ou mantém uma segunda lista de conectores", () => {
    const experience = source("apps/web/src/components/connectors/ConnectorsExperience.tsx");
    expect(experience).not.toContain("mesma lista");
    expect(experience).not.toContain("configuracoes?tab=conectores");
    expect(experience).not.toContain("embedded");

    for (const rel of [
      "apps/web/src/components/SettingsConnectorsSection.tsx",
      "apps/web/src/components/ConnectorsSheet.tsx",
    ]) {
      const text = source(rel);
      expect(text, rel).not.toMatch(/import[^;]*ConnectorsExperience/);
      expect(text, rel).not.toMatch(/import[^;]*CustomMcpServers/);
      expect(text, rel).not.toContain('fetch("/api/connectors');
      expect(text, rel).not.toContain("configuracoes?tab=conectores");
    }
  });

  it("pontos de entrada de navegação levam à superfície única", () => {
    for (const rel of [
      "apps/web/src/components/ChatHistoryDrawer.tsx",
      "apps/web/src/app/ajuda/page.tsx",
    ]) {
      const text = source(rel);
      expect(text, rel).toContain('"/conectores"');
      expect(text, rel).not.toContain("configuracoes?tab=conectores");
    }
  });
});
