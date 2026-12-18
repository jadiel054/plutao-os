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
