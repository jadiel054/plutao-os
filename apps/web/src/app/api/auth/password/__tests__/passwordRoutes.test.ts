import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requestPasswordReset: vi.fn(),
  resetPassword: vi.fn(),
  isEmailAllowed: vi.fn(),
  recordAccessRequest: vi.fn(),
}));

vi.mock("@/lib/auth/passwordReset", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/auth/passwordReset")>();
  return {
    ...actual,
    requestPasswordReset: mocks.requestPasswordReset,
    resetPassword: mocks.resetPassword,
  };
});

vi.mock("@/lib/auth/access", () => ({
  isEmailAllowed: mocks.isEmailAllowed,
  recordAccessRequest: mocks.recordAccessRequest,
}));

import {
  PASSWORD_RESET_GENERIC_MESSAGE,
  PASSWORD_RESET_INVALID_CODE_MESSAGE,
  PASSWORD_RESET_RATE_LIMIT_MESSAGE,
  PASSWORD_RESET_SUCCESS_MESSAGE,
} from "@/lib/auth/passwordReset";
import { POST as requestRoute } from "../request/route";
import { POST as resetRoute } from "../reset/route";

function jsonRequest(path: string, body: unknown, ip = "203.0.113.20") {
  return new NextRequest(`https://plutao.test${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": ip,
    },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isEmailAllowed.mockResolvedValue(true);
  mocks.recordAccessRequest.mockResolvedValue(true);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/auth/password/request", () => {
  it("responde de forma idêntica para e-mail existente e inexistente", async () => {
    mocks.requestPasswordReset.mockResolvedValue({ status: 200 });

    const existing = await requestRoute(
      jsonRequest("/api/auth/password/request", {
        email: "existe@test.plutao.app",
      })
    );
    const unknown = await requestRoute(
      jsonRequest("/api/auth/password/request", {
        email: "nao-existe@test.plutao.app",
      })
    );

    expect(existing.status).toBe(200);
    expect(unknown.status).toBe(200);
    const existingBody = await existing.json();
    const unknownBody = await unknown.json();
    expect(existingBody).toEqual({ message: PASSWORD_RESET_GENERIC_MESSAGE });
    expect(unknownBody).toEqual(existingBody);
  });

  it("normaliza o e-mail e encaminha o IP do cliente", async () => {
    mocks.requestPasswordReset.mockResolvedValue({ status: 200 });

    await requestRoute(
      jsonRequest("/api/auth/password/request", {
        email: "  TESTE@PLUTAO.APP ",
      })
    );

    expect(mocks.requestPasswordReset).toHaveBeenCalledWith({
      email: "teste@plutao.app",
      ip: "203.0.113.20",
    });
  });

  it("retorna 400 para e-mail com formato inválido sem chamar o núcleo", async () => {
    const response = await requestRoute(
      jsonRequest("/api/auth/password/request", { email: "invalido" })
    );

    expect(response.status).toBe(400);
    expect(mocks.requestPasswordReset).not.toHaveBeenCalled();
  });

  it("retorna 429 com Retry-After e mensagem genérica no rate limit", async () => {
    mocks.requestPasswordReset.mockResolvedValue({
      status: 429,
      retryAfterSeconds: 120,
    });

    const response = await requestRoute(
      jsonRequest("/api/auth/password/request", {
        email: "existe@test.plutao.app",
      })
    );

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("120");
    const body = await response.json();
    expect(body.error).toBe(PASSWORD_RESET_RATE_LIMIT_MESSAGE);
    expect(body.message).toBe(PASSWORD_RESET_GENERIC_MESSAGE);
  });

  it("não vaza erro interno na resposta", async () => {
    mocks.requestPasswordReset.mockRejectedValue(
      new Error("database failure for existe@test.plutao.app")
    );

    const response = await requestRoute(
      jsonRequest("/api/auth/password/request", {
        email: "existe@test.plutao.app",
      })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      message: PASSWORD_RESET_GENERIC_MESSAGE,
    });
    const logged = vi
      .mocked(console.error)
      .mock.calls.flat()
      .map(String)
      .join(" ");
    expect(logged).not.toContain("existe@test.plutao.app");
    expect(logged).not.toContain("database failure");
  });

  it("rejeita corpo que não é JSON", async () => {
    const request = new NextRequest(
      "https://plutao.test/api/auth/password/request",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "not-json",
      }
    );

    const response = await requestRoute(request);
    expect(response.status).toBe(400);
  });
});

describe("POST /api/auth/password/reset", () => {
  const validBody = {
    email: "existe@test.plutao.app",
    code: "123456",
    password: "senha-nova-123",
    confirmPassword: "senha-nova-123",
  };

  it("retorna sucesso quando o código é válido", async () => {
    mocks.resetPassword.mockResolvedValue({ ok: true });

    const response = await resetRoute(
      jsonRequest("/api/auth/password/reset", validBody)
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      message: PASSWORD_RESET_SUCCESS_MESSAGE,
    });
    expect(mocks.resetPassword).toHaveBeenCalledWith({
      ...validBody,
      ip: "203.0.113.20",
    });
  });

  it("retorna 400 genérico para código inválido, expirado ou usado", async () => {
    mocks.resetPassword.mockResolvedValue({
      ok: false,
      status: 400,
      reason: "invalid_code",
      message: PASSWORD_RESET_INVALID_CODE_MESSAGE,
    });

    const response = await resetRoute(
      jsonRequest("/api/auth/password/reset", validBody)
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: PASSWORD_RESET_INVALID_CODE_MESSAGE,
      reason: "invalid_code",
    });
  });

  it("repassa confirmação vazia para o núcleo validar", async () => {
    mocks.resetPassword.mockResolvedValue({
      ok: false,
      status: 400,
      reason: "password_mismatch",
      message: "As senhas não conferem.",
    });

    const response = await resetRoute(
      jsonRequest("/api/auth/password/reset", {
        email: "existe@test.plutao.app",
        code: "123456",
        password: "senha-nova-123",
      })
    );

    expect(response.status).toBe(400);
    expect(mocks.resetPassword).toHaveBeenCalledWith(
      expect.objectContaining({ confirmPassword: "" })
    );
  });

  it("retorna 429 com Retry-After no limite de tentativas", async () => {
    mocks.resetPassword.mockResolvedValue({
      ok: false,
      status: 429,
      message: PASSWORD_RESET_RATE_LIMIT_MESSAGE,
      retryAfterSeconds: 300,
    });

    const response = await resetRoute(
      jsonRequest("/api/auth/password/reset", validBody)
    );

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("300");
    expect(await response.json()).toEqual({
      error: PASSWORD_RESET_RATE_LIMIT_MESSAGE,
    });
  });

  it("responde 500 sanitizado em falha inesperada", async () => {
    mocks.resetPassword.mockRejectedValue(
      new Error("boom para existe@test.plutao.app")
    );

    const response = await resetRoute(
      jsonRequest("/api/auth/password/reset", validBody)
    );

    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.error).toBe(
      "Não foi possível redefinir a senha agora. Tente novamente."
    );
    expect(JSON.stringify(body)).not.toContain("existe@test.plutao.app");
  });
});
