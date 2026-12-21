import { describe, expect, it } from "vitest";
import {
  buildCredentialCardPayload,
  credentialCardStateFromEvents,
  credentialCardStateFromGate,
  type PendingGateDto,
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

const gateDto = (
  gate: Partial<NonNullable<PendingGateDto["gate"]>> = {},
  run: PendingGateDto["run"] = {
    id: "run-1",
    status: "waiting_user",
    objective: "ver produtos na loja",
    botId: "bot-1",
    conversationId: "conv-1",
  }
): PendingGateDto => ({
  gate: {
    id: "gate-1",
    kind: "login_password",
    platform: "shopee",
    origin: "https://www.shopee.com.br",
    accountLabel: null,
    expiresAt: "2026-12-20T03:30:00.000Z",
    createdAt: "2026-12-20T03:00:00.000Z",
    reason: "Tela de login detectada",
    ...gate,
  },
  run,
});

describe("credentialCardStateFromGate (Fatia B)", () => {
  it("gate login_password → visível, identidade/expiração no estado, método pré-selecionado, objetivo do run", () => {
    const state = credentialCardStateFromGate(
      gateDto({ origin: "https://www.shopee.com.br/login?x=1" })
    );
    expect(state.visible).toBe(true);
    expect(state.origin).toBe("https://www.shopee.com.br");
    expect(state.host).toBe("shopee.com.br");
    expect(state.gateId).toBe("gate-1");
    expect(state.kind).toBe("login_password");
    expect(state.expiresAt).toBe("2026-12-20T03:30:00.000Z");
    expect(state.manualOnly).toBe(false);
    expect(state.preselectedMethod).toBe("email_password");
    expect(state.objective).toBe("ver produtos na loja");
    expect(state.reason).toBe("Tela de login detectada");
  });

  it("gate login_code → método email/código pré-selecionado", () => {
    const state = credentialCardStateFromGate(gateDto({ kind: "login_code" }));
    expect(state.visible).toBe(true);
    expect(state.manualOnly).toBe(false);
    expect(state.preselectedMethod).toBe("email_code");
  });

  it("gate manual_login → manualOnly, sem método pré-selecionado", () => {
    const state = credentialCardStateFromGate(
      gateDto({ kind: "manual_login", origin: "https://www.mercadolivre.com.br" })
    );
    expect(state.visible).toBe(true);
    expect(state.manualOnly).toBe(true);
    expect(state.preselectedMethod).toBeNull();
    expect(state.host).toBe("mercadolivre.com.br");
  });

  it("sem gate → escondido, mesmo com run presente; dto nulo também", () => {
    const semGate = credentialCardStateFromGate({ gate: null, run: gateDto().run });
    expect(semGate.visible).toBe(false);
    expect(semGate.gateId).toBeNull();
    // Fatia D: run executando sem gate NÃO é retomada (fantasma
    // pós-cancelamento/reload); objetivo/bot preservados.
    expect(semGate.resuming).toBe(false);
    expect(semGate.objective).toBe("ver produtos na loja");
    expect(semGate.runBotId).toBeTruthy();
    expect(credentialCardStateFromGate(null).visible).toBe(false);
    expect(credentialCardStateFromGate(undefined).visible).toBe(false);
  });

  it("gate sem origem identificável → escondido, mas identidade preservada", () => {
    for (const origin of [null, "about:blank", ""]) {
      const state = credentialCardStateFromGate(gateDto({ origin }));
      expect(state.visible).toBe(false);
      expect(state.origin).toBeNull();
      expect(state.gateId).toBe("gate-1");
    }
  });

  it("run ausente/sem objetivo → objetivo nulo, card segue do gate", () => {
    expect(credentialCardStateFromGate(gateDto({}, null)).objective).toBeNull();
    expect(credentialCardStateFromGate(gateDto({}, null)).visible).toBe(true);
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

describe("credentialCardStateFromGate — manual sem origin (restos 349)", () => {
  it("manual_login do ML sem origin aparece nomeado pela plataforma, sem sintetizar origin", () => {
    const state = credentialCardStateFromGate(
      gateDto({ kind: "manual_login", platform: "mercadolivre.com.br", origin: null })
    );
    expect(state.visible).toBe(true);
    expect(state.manualOnly).toBe(true);
    expect(state.origin).toBeNull();
    expect(state.host).toBe("mercadolivre.com.br");
    expect(state.preselectedMethod).toBeNull();
    expect(state.gateId).toBe("gate-1");
  });

  it("manual só com nome da plataforma também aparece", () => {
    const state = credentialCardStateFromGate(
      gateDto({ kind: "manual_login", platform: "mercadolivre", origin: "" })
    );
    expect(state.visible).toBe(true);
    expect(state.host).toBe("Mercado Livre");
    expect(state.origin).toBeNull();
  });

  it("segurança #338: ML com kind errado vira manual e nunca oferece método", () => {
    const state = credentialCardStateFromGate(
      gateDto({ kind: "login_password", platform: "mercadolivre.com.br", origin: null })
    );
    expect(state.visible).toBe(true);
    expect(state.manualOnly).toBe(true);
    expect(state.preselectedMethod).toBeNull();
    expect(state.origin).toBeNull();
  });

  it("manual sem origin e sem plataforma identificável continua escondido", () => {
    for (const platform of [null, "dashboard", "plutao.internal"]) {
      const state = credentialCardStateFromGate(
        gateDto({ kind: "manual_login", platform, origin: null })
      );
      expect(state.visible, String(platform)).toBe(false);
      expect(state.gateId).toBe("gate-1");
    }
  });

  it("passado preservado: card seguro da Kiwify com origin segue visível com método", () => {
    const state = credentialCardStateFromGate(
      gateDto({
        kind: "login_password",
        platform: "dashboard.kiwify.com.br",
        origin: "https://dashboard.kiwify.com.br/login?next=/produtos",
      })
    );
    expect(state.visible).toBe(true);
    expect(state.manualOnly).toBe(false);
    expect(state.preselectedMethod).toBe("email_password");
    expect(state.host).toBe("dashboard.kiwify.com.br");
  });
});
