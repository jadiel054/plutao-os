// @vitest-environment jsdom
/**
 * CARD SEGURO DE CREDENCIAL (F5 do teste de fogo).
 * Provas: aparece na conversa quando o checkpoint espera humano numa
 * tela de login, pergunta o método, salva direto na rota do cofre do
 * bot (valor nunca vira mensagem) e some da tela depois de guardado;
 * email/código não pede nem guarda código.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { SecureCredentialCard } from "@/components/SecureCredentialCard";

const waitingEvent = {
  source: "computer",
  type: "state_update",
  payload: {
    computer: true,
    state: "waiting_human",
    intervention: { reason: "Tela de login detectada" },
    checkpoint: {
      objective: "entrar na loja",
      currentStep: "login",
      completedActions: [],
      nextAction: "seguir após o login",
      pageUrl: "https://www.shopee.com.br/login",
      browserSession: { sessionId: "s-1", status: "ready" },
      humanIntervention: { note: null, resolvedAt: null },
      updatedAt: 1,
    },
  },
};

let vaultBodies: string[] = [];

beforeEach(() => {
  vaultBodies = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const reply = (body: unknown) => ({ ok: true, json: async () => body });
      if (url.includes("/events")) return reply({ events: [waitingEvent] });
      if (url.includes("/api/bots?")) return reply({ bots: [{ id: "bot-1", name: "Loja" }] });
      if (method === "GET" && url.includes("/vault")) return reply({ credentials: [] });
      if (url.includes("/api/computer/assisted-login")) return reply({ ok: true, message: "Login feito." });
      if (method === "POST" && url.includes("/vault")) {
        vaultBodies.push(String(init?.body ?? ""));
        return reply({
          ok: true,
          credential: { label: "www.shopee.com.br", usernameMasked: "j***m" },
        });
      }
      return reply({});
    })
  );
});

afterEach(() => vi.unstubAllGlobals());

describe("SecureCredentialCard", () => {
  it("pergunta o método e salva email/senha no cofre do bot", async () => {
    render(<SecureCredentialCard conversationId="conv-1" preferredBotId="bot-1" />);
    expect(await screen.findByTestId("secure-credential-card")).toBeTruthy();
    expect(screen.getByText(/shopee\.com\.br/)).toBeTruthy();

    fireEvent.click(screen.getByTestId("credential-method-password"));
    fireEvent.change(await screen.findByTestId("credential-username"), {
      target: { value: "jadiel@exemplo.com" },
    });
    fireEvent.change(screen.getByTestId("credential-password"), {
      target: { value: "minha-senha" },
    });
    fireEvent.click(screen.getByTestId("credential-save"));

    await waitFor(() => expect(screen.getByTestId("credential-feedback")).toBeTruthy());
    expect(screen.getByTestId("credential-feedback").textContent).toContain("Guardado no cofre");
    expect(vaultBodies).toHaveLength(1);
    const body = JSON.parse(vaultBodies[0]);
    expect(body).toMatchObject({
      purpose: "site_login",
      site: "https://www.shopee.com.br",
      username: "jadiel@exemplo.com",
      method: "email_password",
    });
    // Depois de guardado, o formulário (e a senha) sai da tela.
    expect(screen.queryByTestId("credential-password")).toBeNull();
  });

  it("email/código: sem campo de senha/código, guarda só email + método", async () => {
    render(<SecureCredentialCard conversationId="conv-1" preferredBotId="bot-1" />);
    await screen.findByTestId("secure-credential-card");
    fireEvent.click(screen.getByTestId("credential-method-code"));
    expect(screen.queryByTestId("credential-password")).toBeNull();
    fireEvent.change(await screen.findByTestId("credential-username"), {
      target: { value: "jadiel@exemplo.com" },
    });
    fireEvent.click(screen.getByTestId("credential-save"));
    await waitFor(() => expect(vaultBodies).toHaveLength(1));
    const body = JSON.parse(vaultBodies[0]);
    expect(body.method).toBe("email_code");
    expect(body.secret).toBe("");
  });
});

describe("SecureCredentialCard — gate de segurança", () => {
  it("Mercado Livre: variante manual sem guardar, sem método/senha/cofre", async () => {
    const mlEvent = {
      ...waitingEvent,
      payload: {
        ...waitingEvent.payload,
        checkpoint: {
          ...waitingEvent.payload.checkpoint,
          pageUrl: "https://www.mercadolivre.com.br/login",
        },
      },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const reply = (body: unknown) => ({ ok: true, json: async () => body });
        if (url.includes("/events")) return reply({ events: [mlEvent] });
        return reply({});
      })
    );
    render(<SecureCredentialCard conversationId="conv-1" preferredBotId="bot-1" />);
    expect(await screen.findByTestId("credential-manual-only")).toBeTruthy();
    expect(screen.queryByTestId("credential-method-password")).toBeNull();
    expect(screen.queryByTestId("credential-password")).toBeNull();
    expect(screen.queryByTestId("credential-save")).toBeNull();
    expect(vaultBodies).toHaveLength(0);
  });

  it("sem bot preferido e vários bots: não assume o primeiro", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        const reply = (body: unknown) => ({ ok: true, json: async () => body });
        if (url.includes("/events")) return reply({ events: [waitingEvent] });
        if (url.includes("/api/bots?"))
          return reply({ bots: [{ id: "bot-1", name: "Loja" }, { id: "bot-2", name: "Conteúdo" }] });
        if (method === "GET" && url.includes("/vault")) return reply({ credentials: [] });
        return reply({});
      })
    );
    render(<SecureCredentialCard conversationId="conv-1" />);
    const select = (await screen.findByTestId("credential-bot")) as HTMLSelectElement;
    expect(select.value).toBe("");
    fireEvent.click(screen.getByTestId("credential-method-password"));
    fireEvent.change(await screen.findByTestId("credential-username"), {
      target: { value: "jadiel@exemplo.com" },
    });
    fireEvent.change(screen.getByTestId("credential-password"), {
      target: { value: "minha-senha" },
    });
    expect((screen.getByTestId("credential-save") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(select, { target: { value: "bot-2" } });
    expect((screen.getByTestId("credential-save") as HTMLButtonElement).disabled).toBe(false);
  });

  it("várias contas guardadas: pergunta e usa a escolhida pelo id", async () => {
    const assistedBodies: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        const reply = (body: unknown) => ({ ok: true, json: async () => body });
        if (url.includes("/events")) return reply({ events: [waitingEvent] });
        if (url.includes("/api/bots?")) return reply({ bots: [{ id: "bot-1", name: "Loja" }] });
        if (method === "GET" && url.includes("/vault"))
          return reply({
            credentials: [
              { id: "cred-a", site: "https://www.shopee.com.br", label: "shopee", usernameMasked: "a***m", purpose: "site_login" },
              { id: "cred-b", site: "https://www.shopee.com.br", label: "shopee", usernameMasked: "b***m", purpose: "site_login" },
            ],
          });
        if (url.includes("/api/computer/assisted-login")) {
          assistedBodies.push(String(init?.body ?? ""));
          return reply({ ok: true, message: "Login feito com o cofre — tarefa retomada." });
        }
        return reply({});
      })
    );
    render(<SecureCredentialCard conversationId="conv-1" preferredBotId="bot-1" />);
    const buttons = await screen.findAllByTestId("credential-use-account");
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[1]!);
    await waitFor(() => expect(assistedBodies).toHaveLength(1));
    expect(JSON.parse(assistedBodies[0]!)).toMatchObject({ credentialId: "cred-b", botId: "bot-1" });
  });
});

describe("SecureCredentialCard — conversa longa (bateria 2026-12-19)", () => {
  it("lê a cauda dos eventos (latest=1) e renderiza o card do estado persistido", async () => {
    const urls: string[] = [];
    // Cauda real de conversa longa: muitos eventos antigos e o
    // waiting_human por último. Sem latest=1 a rota devolvia só os
    // primeiros 30 eventos e o card nunca aparecia.
    const tail = [
      ...Array.from({ length: 29 }, (_, i) => ({
        source: "computer",
        type: "state_update",
        payload: { computer: true, state: "working", detail: `passo ${i}` },
      })),
      waitingEvent,
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(url);
        const reply = (body: unknown) => ({ ok: true, json: async () => body });
        if (url.includes("/events")) return reply({ events: tail });
        if (url.includes("/api/bots?")) return reply({ bots: [{ id: "bot-1", name: "Loja" }] });
        return reply({ credentials: [] });
      })
    );
    render(<SecureCredentialCard conversationId="conv-longa" preferredBotId="bot-1" />);
    expect(await screen.findByTestId("secure-credential-card")).toBeTruthy();
    expect(screen.getByTestId("credential-method-password")).toBeTruthy();
    expect(urls.some((u) => u.includes("/events") && u.includes("latest=1"))).toBe(true);
  });
});
