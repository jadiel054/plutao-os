// @vitest-environment jsdom
/**
 * UI moldável preview/undo (Telegram Dictator, fatia 3): tocar numa opção
 * edita só o rascunho/prévia — nada persiste nem muda no aparelho até
 * Aplicar; Descartar volta; Desfazer restaura o snapshot anterior; falha
 * ao salvar não aplica localmente (antes aplicava e só avisava o erro).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

(globalThis as unknown as { React: typeof React }).React = React;

const fetchPreferences = vi.fn();
const patchPreferences = vi.fn();
vi.mock("@/lib/preferences/client", () => ({
  fetchPreferences: (...args: unknown[]) => fetchPreferences(...args),
  patchPreferences: (...args: unknown[]) => patchPreferences(...args),
}));

import { AppearancePersonalization } from "@/components/personalization/AppearancePersonalization";
import { APPEARANCE_KEY } from "@/lib/appearance";

const stored = {
  appearance: { theme: "dark", fontScale: "default", palette: "noite-indigo" },
};

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  fetchPreferences.mockResolvedValue(stored);
  patchPreferences.mockResolvedValue({ ok: true, preferences: stored });
});
afterEach(() => cleanup());

async function renderReady() {
  render(<AppearancePersonalization onNotify={() => {}} />);
  await screen.findByText("Prévia");
}

function localPrefs() {
  return JSON.parse(window.localStorage.getItem(APPEARANCE_KEY) ?? "{}");
}

describe("AppearancePersonalization — prévia antes de aplicar", () => {
  it("tocar numa paleta só monta a prévia: não salva nem muda o aparelho", async () => {
    await renderReady();
    fireEvent.click(screen.getByRole("button", { name: /Papel Quente/ }));
    expect(screen.getByText("Ainda não aplicada")).toBeTruthy();
    expect(screen.getByText(/Paleta: Noite Índigo →/)).toBeTruthy();
    expect(patchPreferences).not.toHaveBeenCalled();
    expect(localPrefs().palette).toBe("noite-indigo");
    expect(document.documentElement.getAttribute("data-palette")).toBe("noite-indigo");
  });

  it("Descartar volta o rascunho ao aplicado sem salvar", async () => {
    await renderReady();
    fireEvent.click(screen.getByRole("button", { name: /Papel Quente/ }));
    fireEvent.click(screen.getByRole("button", { name: "Descartar" }));
    expect(screen.getByText("Como está agora")).toBeTruthy();
    expect(screen.getByText(/Nenhuma mudança pendente/)).toBeTruthy();
    expect(patchPreferences).not.toHaveBeenCalled();
  });

  it("Aplicar persiste e aplica; Desfazer restaura o anterior persistindo de novo", async () => {
    await renderReady();
    fireEvent.click(screen.getByRole("button", { name: /Papel Quente/ }));
    fireEvent.click(screen.getByRole("button", { name: "Aplicar" }));
    await waitFor(() => expect(screen.getByText("Como está agora")).toBeTruthy());
    expect(patchPreferences).toHaveBeenCalledWith({
      appearance: { theme: "dark", accent: null, fontScale: "default", palette: "papel-quente" },
    });
    expect(localPrefs().palette).toBe("papel-quente");

    fireEvent.click(screen.getByRole("button", { name: "Desfazer última aplicação" }));
    await waitFor(() => expect(localPrefs().palette).toBe("noite-indigo"));
    expect(patchPreferences).toHaveBeenLastCalledWith({
      appearance: { theme: "dark", accent: null, fontScale: "default", palette: "noite-indigo" },
    });
    expect(screen.queryByRole("button", { name: "Desfazer última aplicação" })).toBeNull();
  });

  it("falha ao salvar não aplica localmente e mantém o rascunho para tentar de novo", async () => {
    patchPreferences.mockResolvedValue({ ok: false, error: "sem rede" });
    await renderReady();
    fireEvent.click(screen.getByRole("button", { name: /Papel Quente/ }));
    fireEvent.click(screen.getByRole("button", { name: "Aplicar" }));
    await waitFor(() => expect(patchPreferences).toHaveBeenCalled());
    expect(screen.getByText("Ainda não aplicada")).toBeTruthy();
    expect(localPrefs().palette).toBe("noite-indigo");
    expect(screen.queryByRole("button", { name: "Desfazer última aplicação" })).toBeNull();
  });
});
