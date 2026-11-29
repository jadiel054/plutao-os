// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, refresh: mocks.refresh }),
}));

vi.mock("@/lib/auth/mobileOAuth", () => ({
  isNativeCapacitor: () => false,
  openOAuthInSystemBrowser: vi.fn(),
}));

import RegisterPage from "../page";

function fillForm(password: string, confirmPassword: string) {
  fireEvent.change(screen.getByPlaceholderText("seu@email.com"), {
    target: { value: "cadastro@test.plutao.app" },
  });
  fireEvent.change(screen.getByLabelText("Senha (mín. 8)"), {
    target: { value: password },
  });
  fireEvent.change(screen.getByLabelText("Confirmar senha"), {
    target: { value: confirmPassword },
  });
  fireEvent.click(screen.getByRole("checkbox"));
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("página /register", () => {
  it("exibe erro acessível e não envia quando as senhas divergem", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    render(<RegisterPage />);

    fillForm("senha-segura-123", "outra-senha-123");
    fireEvent.click(screen.getByRole("button", { name: "Criar conta com e-mail" }));

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("As senhas não conferem.");
    expect(screen.getByLabelText("Confirmar senha").getAttribute("aria-invalid")).toBe(
      "true"
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("envia confirmPassword quando as senhas coincidem", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ user: { email: "cadastro@test.plutao.app" } }),
    } as unknown as Response);

    render(<RegisterPage />);
    fillForm("senha-segura-123", "senha-segura-123");
    fireEvent.click(screen.getByRole("button", { name: "Criar conta com e-mail" }));

    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    const [, init] = fetchSpy.mock.calls[0];
    expect(JSON.parse(String(init?.body))).toMatchObject({
      email: "cadastro@test.plutao.app",
      password: "senha-segura-123",
      confirmPassword: "senha-segura-123",
    });
  });
});
