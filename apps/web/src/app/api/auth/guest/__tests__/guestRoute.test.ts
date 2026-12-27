import { describe, it, expect } from "vitest";
import { POST } from "../route";

describe("POST /api/auth/guest — allowlist", () => {
  it("não cria sessão de convidado: 403 ACCESS_NOT_ALLOWED", async () => {
    const res = await POST();
    expect(res.status).toBe(403);
    const data = await res.json();
    expect(data.code).toBe("ACCESS_NOT_ALLOWED");
    expect(data.error).toBe(
      "Seu acesso ainda não foi liberado. Você será notificado por e-mail quando liberarmos."
    );
    expect(data.guestSession).toBeUndefined();
  });
});
