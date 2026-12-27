// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, refresh: mocks.refresh }),
}));
vi.mock("@/lib/auth/mobileOAuth", () => ({
  isNativeCapacitor: () => false,
  openOAuthInSystemBrowser: vi.fn(),
}));

import { ACCESS_NOT_ALLOWED_TEXT, AuthExperience } from "../AuthExperience";

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("AuthExperience — allowlist", () => {
  it("sem criar conta e sem convidado; métodos de entrada continuam", () => {
    render(<AuthExperience initialMode="enter" />);
    expect(screen.queryByText("Criar conta")).toBeNull();
    expect(screen.queryByText("Não tem conta?")).toBeNull();
    expect(screen.queryByText("Explorar como convidado")).toBeNull();
    expect(screen.getByText("Continuar com Google")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Entrar" })).toBeTruthy();
    expect(screen.queryByText(ACCESS_NOT_ALLOWED_TEXT)).toBeNull();
  });

  it("?error=AccessNotAllowed (initialError) mostra o card de acesso não liberado", () => {
    render(<AuthExperience initialMode="enter" initialError="AccessNotAllowed" />);
    expect(screen.getByText(ACCESS_NOT_ALLOWED_TEXT)).toBeTruthy();
  });

  it("login 403 ACCESS_NOT_ALLOWED mostra o card, não erro genérico", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({ error: ACCESS_NOT_ALLOWED_TEXT, code: "ACCESS_NOT_ALLOWED" }),
    } as unknown as Response);

    render(<AuthExperience initialMode="enter" />);
    fireEvent.change(screen.getByLabelText("E-mail"), {
      target: { value: "pessoa@test.app" },
    });
    fireEvent.change(screen.getByLabelText("Senha"), {
      target: { value: "senha-certa-123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));

    await waitFor(() =>
      expect(screen.getByText(ACCESS_NOT_ALLOWED_TEXT)).toBeTruthy()
    );
    expect(mocks.push).not.toHaveBeenCalled();
  });
});
