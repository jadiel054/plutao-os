/**
 * Gate de segurança do login assistido: decisão com peek (sem decifrar),
 * manual_only sem consultar cofre, várias contas perguntam.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  peek: vi.fn(),
  findForUse: vi.fn(),
  hasMandate: vi.fn(),
}));

vi.mock("@/lib/bots/botVault", () => ({
  peekBotSiteLogins: h.peek,
  findBotSiteLoginForUse: h.findForUse,
  siteLoginAccountHash: (u: string) => `hash:${u.trim().toLowerCase()}`,
}));
vi.mock("@/lib/bots/botMandate", () => ({
  assistedLoginMandateCovers: h.hasMandate,
}));

import { attemptAssistedLogin } from "../assistedLogin";
import type { ComputerSession } from "@/lib/computer/provider";

function session(fill = vi.fn(async () => ({ filled: true, submitted: true }))): ComputerSession {
  return {
    fillLoginForm: fill,
    refreshPageInfo: async () => ({ pageUrl: "https://kiwify.com.br/produtos", pageTitle: "Produtos" }),
    detectLoginDom: async () => ({
      visiblePasswordInputs: 0,
      visibleUsernameInputs: 0,
      visibleCodeInputs: 0,
      hasSubmit: false,
    }),
  } as unknown as ComputerSession;
}

const peek = (id: string, masked: string, method: "email_password" | "email_code" = "email_password") => ({
  id,
  origin: "https://kiwify.com.br",
  label: "kiwify.com.br",
  usernameMasked: masked,
  method,
  accountHash: `hash:${id}@exemplo.com`,
});

beforeEach(() => {
  h.peek.mockReset();
  h.findForUse.mockReset();
  h.hasMandate.mockReset();
  h.hasMandate.mockResolvedValue(false);
});

describe("attemptAssistedLogin — gate", () => {
  it("manual_only (ML) não consulta nem decifra cofre", async () => {
    const out = await attemptAssistedLogin({
      userId: "u1",
      botId: "bot-1",
      session: session(),
      pageUrl: "https://www.mercadolivre.com.br/login",
      consentNow: true,
    });
    expect(out.status).toBe("manual_only");
    expect(h.peek).not.toHaveBeenCalled();
    expect(h.findForUse).not.toHaveBeenCalled();
  });

  it("várias contas sem escolha → choose_account, nada decifrado/usado", async () => {
    h.peek.mockResolvedValue([peek("a", "a***m"), peek("b", "b***m")]);
    h.hasMandate.mockResolvedValue(true);
    const out = await attemptAssistedLogin({
      userId: "u1",
      botId: "bot-1",
      session: session(),
      pageUrl: "https://kiwify.com.br/login",
    });
    expect(out.status).toBe("choose_account");
    expect(out.detail).toContain("a***m");
    expect(h.findForUse).not.toHaveBeenCalled();
  });

  it("sem mandato nem consentimento → ask_card sem decifrar", async () => {
    h.peek.mockResolvedValue([peek("a", "a***m")]);
    const out = await attemptAssistedLogin({
      userId: "u1",
      botId: "bot-1",
      session: session(),
      pageUrl: "https://kiwify.com.br/login",
    });
    expect(out.status).toBe("ask_card");
    expect(h.findForUse).not.toHaveBeenCalled();
  });

  it("email/código → não decifra nem preenche", async () => {
    h.peek.mockResolvedValue([peek("a", "a***m", "email_code")]);
    const out = await attemptAssistedLogin({
      userId: "u1",
      botId: "bot-1",
      session: session(),
      pageUrl: "https://kiwify.com.br/login",
      consentNow: true,
    });
    expect(out.status).toBe("email_code");
    expect(h.findForUse).not.toHaveBeenCalled();
  });

  it("conta escolhida + consentimento → decifra só essa e loga", async () => {
    h.peek.mockResolvedValue([peek("a", "a***m"), peek("b", "b***m")]);
    h.findForUse.mockResolvedValue({
      id: "b",
      origin: "https://kiwify.com.br",
      label: "kiwify.com.br",
      username: "b@exemplo.com",
      password: "segredo",
      method: "email_password",
    });
    const fill = vi.fn(async () => ({ filled: true, submitted: true }));
    const out = await attemptAssistedLogin({
      userId: "u1",
      botId: "bot-1",
      session: session(fill),
      pageUrl: "https://kiwify.com.br/login",
      consentNow: true,
      credentialId: "b",
    });
    expect(out.status).toBe("logged_in");
    expect(h.findForUse).toHaveBeenCalledWith(
      "u1",
      "bot-1",
      "https://kiwify.com.br/login",
      null,
      "b"
    );
    expect(fill).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(out)).not.toContain("segredo");
  });
});

describe("attemptAssistedLogin — mandato escopado (PR-4)", () => {
  it("mandato fora do escopo (covers=false) → ask_card sem decifrar", async () => {
    h.peek.mockResolvedValue([peek("a", "a***m")]);
    h.hasMandate.mockResolvedValue(false);
    const out = await attemptAssistedLogin({
      userId: "u1", botId: "bot-1", session: session(),
      pageUrl: "https://kiwify.com.br/login",
    });
    expect(out.status).toBe("ask_card");
    expect(h.hasMandate).toHaveBeenCalledWith(expect.objectContaining({
      credentialId: "a", pageUrl: "https://kiwify.com.br/login",
    }));
    expect(h.findForUse).not.toHaveBeenCalled();
  });

  it("mandato cobre origem+conta → loga sozinho sem card", async () => {
    h.peek.mockResolvedValue([peek("a", "a***m")]);
    h.hasMandate.mockResolvedValue(true);
    h.findForUse.mockResolvedValue({
      id: "a", origin: "https://kiwify.com.br", label: "kiwify.com.br",
      username: "a@exemplo.com", password: "segredo", method: "email_password",
    });
    const out = await attemptAssistedLogin({
      userId: "u1", botId: "bot-1", session: session(),
      pageUrl: "https://kiwify.com.br/login",
    });
    expect(out.status).toBe("logged_in");
  });

  it("email/código com consentimento preenche email e pede código", async () => {
    h.peek.mockResolvedValue([peek("a", "a***m", "email_code")]);
    h.findForUse.mockResolvedValue({
      id: "a", origin: "https://kiwify.com.br", label: "kiwify.com.br",
      username: "a@exemplo.com", password: "", method: "email_code",
    });
    const fillEmail = vi.fn(async () => ({ filled: true, submitted: true }));
    const sess = { ...session(), fillEmailForm: fillEmail } as unknown as ComputerSession;
    const out = await attemptAssistedLogin({
      userId: "u1", botId: "bot-1", session: sess,
      pageUrl: "https://kiwify.com.br/login", consentNow: true,
    });
    expect(out.status).toBe("email_code");
    expect(fillEmail).toHaveBeenCalledWith("a@exemplo.com");
    expect(out.detail).toContain("código");
  });
});
