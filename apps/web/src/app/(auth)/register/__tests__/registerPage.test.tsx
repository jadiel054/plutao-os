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

function fillForm() {
  fireEvent.change(screen.getByLabelText("E-mail"), {
    target: { value: "cadastro@test.plutao.app" },
  });
  fireEvent.change(screen.getByLabelText("Senha"), {
    target: { value: "senha-segura-123" },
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

describe("página /register — nova home/login", () => {
  it("mostra Google em destaque e força da senha ao digitar", () => {
    render(<RegisterPage />);
    expect(screen.getByText("Continuar com Google")).toBeTruthy();
    fillForm();
    expect(screen.getByLabelText(/Força da senha/)).toBeTruthy();
  });

  it("cadastro pede confirmação por código de 6 dígitos", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ needsConfirmation: true, email: "cadastro@test.plutao.app" }),
    } as unknown as Response);

    render(<RegisterPage />);
    fillForm();
    fireEvent.click(screen.getByRole("button", { name: "Criar conta" }));

    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Confirme seu e-mail")).toBeTruthy();
    expect(screen.getByLabelText("Dígito 1 do código")).toBeTruthy();
    expect(screen.getByLabelText("Dígito 6 do código")).toBeTruthy();
  });
});
