import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  createSession: vi.fn(),
  setSessionCookie: vi.fn(),
  handleGuestMigrationOnAuth: vi.fn(),
  isEmailAllowed: vi.fn(),
  recordAccessRequest: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));
vi.mock("@/lib/auth/session", () => ({ createSession: mocks.createSession }));
vi.mock("@/lib/auth/cookies", () => ({
  setSessionCookie: mocks.setSessionCookie,
}));
vi.mock("@/lib/auth/guest", () => ({
  handleGuestMigrationOnAuth: mocks.handleGuestMigrationOnAuth,
}));
vi.mock("@/lib/auth/access", () => ({
  ACCESS_NOT_ALLOWED_CODE: "ACCESS_NOT_ALLOWED",
  ACCESS_NOT_ALLOWED_MESSAGE:
    "Seu acesso ainda não foi liberado. Você será notificado por e-mail quando liberarmos.",
  isEmailAllowed: mocks.isEmailAllowed,
  recordAccessRequest: mocks.recordAccessRequest,
}));

import { POST } from "../route";

function registerRequest(body: Record<string, unknown>) {
  return new NextRequest("https://plutao.test/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const baseBody = {
  name: "Teste",
  email: "cadastro@test.plutao.app",
  password: "senha-segura-123",
  termsAccepted: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isEmailAllowed.mockResolvedValue(true);
  mocks.recordAccessRequest.mockResolvedValue(true);
  vi.spyOn(console, "error").mockImplementation(() => {});
  // Falha controlada após a validação: prova que a requisição chegou ao banco.
  mocks.getDb.mockImplementation(() => {
    throw new Error("db unavailable");
  });
});

describe("POST /api/auth/register — confirmação de senha", () => {
  it("rejeita confirmação divergente antes de tocar o banco", async () => {
    const response = await POST(
      registerRequest({
        ...baseBody,
        confirmPassword: "outra-senha-123",
      })
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "As senhas não conferem",
    });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("aceita confirmação igual e segue para o cadastro", async () => {
    const response = await POST(
      registerRequest({
        ...baseBody,
        confirmPassword: baseBody.password,
      })
    );

    // getDb lança de propósito; o importante é que a validação deixou passar.
    expect(response.status).toBe(500);
    expect(mocks.getDb).toHaveBeenCalledTimes(1);
  });

  it("mantém compatibilidade com clientes antigos sem confirmPassword", async () => {
    const response = await POST(registerRequest(baseBody));

    expect(response.status).toBe(500);
    expect(mocks.getDb).toHaveBeenCalledTimes(1);
  });

  it("valida a senha mínima antes da confirmação", async () => {
    const response = await POST(
      registerRequest({
        ...baseBody,
        password: "curta",
        confirmPassword: "curta",
      })
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "Senha deve ter no mínimo 8 caracteres",
    });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
});
