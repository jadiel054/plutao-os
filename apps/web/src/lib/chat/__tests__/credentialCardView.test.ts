import { describe, expect, it } from "vitest";
import {
  buildCredentialCardPayload,
  credentialCardStateFromEvents,
} from "../credentialCardView";

const waiting = (pageUrl: string | null) => [
  {
    source: "computer",
    type: "state_update",
    payload: {
      computer: true,
      state: "waiting_human",
      intervention: { reason: "Tela de login detectada" },
      checkpoint: { objective: "entrar na loja", pageUrl },
    },
  },
];

describe("credentialCardStateFromEvents", () => {
  it("waiting_human com página → card visível com origem identificada", () => {
    const state = credentialCardStateFromEvents(waiting("https://www.shopee.com.br/login?x=1"));
    expect(state.visible).toBe(true);
    expect(state.origin).toBe("https://www.shopee.com.br");
    expect(state.host).toBe("shopee.com.br");
    expect(state.objective).toBe("entrar na loja");
  });

  it("sem espera ou sem página identificável → card escondido", () => {
    expect(credentialCardStateFromEvents([]).visible).toBe(false);
    expect(credentialCardStateFromEvents(waiting(null)).visible).toBe(false);
    expect(credentialCardStateFromEvents(waiting("about:blank")).visible).toBe(false);
  });
});

describe("buildCredentialCardPayload", () => {
  it("email/senha: payload identificado para a rota do cofre", () => {
    const result = buildCredentialCardPayload("https://www.shopee.com.br", {
      method: "email_password",
      username: " jadiel@exemplo.com ",
      password: "segredo",
    });
    expect(result).toEqual({
      ok: true,
      body: {
        purpose: "site_login",
        site: "https://www.shopee.com.br",
        username: "jadiel@exemplo.com",
        secret: "segredo",
        method: "email_password",
      },
    });
  });

  it("email/código: nenhum código/senha no payload, só email + método", () => {
    const result = buildCredentialCardPayload("https://www.shopee.com.br", {
      method: "email_code",
      username: "jadiel@exemplo.com",
      password: "123456",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.body.secret).toBe("");
      expect(result.body.method).toBe("email_code");
      expect(JSON.stringify(result.body)).not.toContain("123456");
    }
  });

  it("faltando usuário ou senha → erro nomeado, sem payload", () => {
    expect(
      buildCredentialCardPayload("https://x.com.br", {
        method: "email_password",
        username: "",
        password: "a",
      }).ok
    ).toBe(false);
    expect(
      buildCredentialCardPayload("https://x.com.br", {
        method: "email_password",
        username: "a@b.com",
        password: "",
      }).ok
    ).toBe(false);
    expect(
      buildCredentialCardPayload(null, {
        method: "email_code",
        username: "a@b.com",
        password: "",
      }).ok
    ).toBe(false);
  });
});
