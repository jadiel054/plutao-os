// @vitest-environment jsdom
/**
 * CARD SEGURO DE CREDENCIAL (F5 do teste de fogo; Fatia B 2026-12-20).
 * Provas: o card é renderização do gate pendente
 * (GET /api/computer/[id]/gate) — nunca da janela de eventos —,
 * método pré-selecionado pelo kind, salva direto na rota do cofre do
 * bot (valor nunca vira mensagem), refresh do gate após
 * salvar/assisted, "Cancelar esta espera" posta cancel com gateId
 * (inclusive no manual) e manual (kind manual_login OU host
 * proibido) sem método/senha/cofre.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { SecureCredentialCard } from "@/components/SecureCredentialCard";
import type { PendingGateDto } from "@/lib/chat/credentialCardView";

function gateDto(
  overrides: { kind?: string; origin?: string; objective?: string } = {}
): PendingGateDto {
  return {
    gate: {
      id: "gate-1",
      kind: overrides.kind ?? "login_password",
      platform: "shopee",
      origin: overrides.origin ?? "https://www.shopee.com.br",
      accountLabel: null,
      expiresAt: "2026-12-20T03:30:00.000Z",
      createdAt: "2026-12-20T03:00:00.000Z",
      reason: "Tela de login detectada",
    },
    run: {
      id: "run-1",
      status: "waiting_user",
      objective: overrides.objective ?? "entrar na loja",
      botId: "bot-1",
      conversationId: "conv-1",
    },
  };
}

let vaultBodies: string[] = [];
let gatePosts: Array<{ url: string; body: Record<string, unknown> }> = [];
let urls: string[] = [];
let gateOpen = true;
let assistedBodies: string[] = [];

function installFetch(
  opts: {
    dto?: PendingGateDto;
    bots?: Array<{ id: string; name: string }>;
    credentials?: Array<Record<string, unknown>>;
  } = {}
) {
  gateOpen = true;
  const dto = opts.dto ?? gateDto();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      urls.push(url);
      const method = init?.method ?? "GET";
      const reply = (body: unknown) => ({ ok: true, json: async () => body });
      if (url.includes("/gate")) {
        if (method === "POST") {
          gatePosts.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
          gateOpen = false;
          return reply({ ok: true, gate: null });
        }
        return reply(gateOpen ? dto : { gate: null, run: null });
      }
      if (url.includes("/api/bots?"))
        return reply({ bots: opts.bots ?? [{ id: "bot-1", name: "Loja" }] });
      if (method === "GET" && url.includes("/vault"))
        return reply({ credentials: opts.credentials ?? [] });
      if (url.includes("/api/computer/assisted-login")) {
        assistedBodies.push(String(init?.body ?? ""));
        // Email/código: dispara o código, gate continua pendente.
        if (dto.gate?.kind === "login_code") {
          return reply({ ok: false, status: "email_code", message: "preenchi seu email e pedi o código" });
        }
        // Login assistido resolve o gate no backend.
        gateOpen = false;
        return reply({ ok: true, message: "Login feito com o cofre — tarefa retomada." });
      }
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
}

beforeEach(() => {
  vaultBodies = [];
  gatePosts = [];
  urls = [];
  assistedBodies = [];
  installFetch();
});

afterEach(() => vi.unstubAllGlobals());

describe("SecureCredentialCard — gate pendente (Fatia B)", () => {
  it("renderiza do gate (com botId), método pré-selecionado e salva email/senha no cofre", async () => {
    render(<SecureCredentialCard conversationId="conv-1" preferredBotId="bot-1" />);
    expect(await screen.findByTestId("secure-credential-card")).toBeTruthy();
    expect(screen.getByText(/Shopee/)).toBeTruthy();
    expect(screen.getByText(/entrar na loja/)).toBeTruthy();
    // Fonte única: /gate com botId, nenhum /events.
    expect(urls.some((u) => u === "/api/computer/conv-1/gate?botId=bot-1")).toBe(true);
    expect(urls.some((u) => u.includes("/events"))).toBe(false);

    // kind=login_password pré-seleciona email/senha: campos já abertos.
    fireEvent.change(await screen.findByTestId("credential-username"), {
      target: { value: "jadiel@exemplo.com" },
    });
    fireEvent.change(screen.getByTestId("credential-password"), {
      target: { value: "minha-senha" },
    });
    fireEvent.click(screen.getByTestId("credential-save"));

    await waitFor(() => expect(screen.getByTestId("credential-feedback")).toBeTruthy());
    expect(screen.getByTestId("credential-feedback").textContent).toContain("Guardado com segurança");
    expect(vaultBodies).toHaveLength(1);
    expect(JSON.parse(vaultBodies[0]!)).toMatchObject({
      purpose: "site_login",
      site: "https://www.shopee.com.br",
      username: "jadiel@exemplo.com",
      method: "email_password",
    });
    // Assisted resolveu o gate + refresh: card (e a senha) sai da tela,
    // a confirmação fica.
    await waitFor(() => expect(screen.queryByTestId("secure-credential-card")).toBeNull());
    expect(screen.queryByTestId("credential-password")).toBeNull();
  });

  it("kind=login_code pré-seleciona email/código: sem campo de senha, guarda só email + método", async () => {
    installFetch({ dto: gateDto({ kind: "login_code" }) });
    render(<SecureCredentialCard conversationId="conv-1" preferredBotId="bot-1" />);
    await screen.findByTestId("secure-credential-card");
    expect(screen.queryByTestId("credential-password")).toBeNull();
    fireEvent.change(await screen.findByTestId("credential-username"), {
      target: { value: "jadiel@exemplo.com" },
    });
    fireEvent.click(screen.getByTestId("credential-save"));
    await waitFor(() => expect(vaultBodies).toHaveLength(1));
    const body = JSON.parse(vaultBodies[0]!);
    expect(body.method).toBe("email_code");
    expect(body.secret).toBe("");
    // Gate continua pendente (aguardando o código): card segue, sem formulário.
    await waitFor(() => expect(screen.queryByTestId("credential-username")).toBeNull());
    expect(screen.getByTestId("secure-credential-card")).toBeTruthy();
    expect(screen.getByTestId("credential-cancel-wait")).toBeTruthy();
  });

  it("sem gate pendente → nenhum card", async () => {
    installFetch({ dto: { gate: null, run: null } });
    render(<SecureCredentialCard conversationId="conv-1" preferredBotId="bot-1" />);
    await waitFor(() => expect(urls.some((u) => u.includes("/gate"))).toBe(true));
    expect(screen.queryByTestId("secure-credential-card")).toBeNull();
  });

  it("Cancelar esta espera: POST cancel com gateId, card some e feedback confirma", async () => {
    render(<SecureCredentialCard conversationId="conv-1" preferredBotId="bot-1" />);
    fireEvent.click(await screen.findByTestId("credential-cancel-wait"));
    await waitFor(() => expect(gatePosts).toHaveLength(1));
    expect(gatePosts[0]!.url).toContain("/api/computer/conv-1/gate");
    expect(gatePosts[0]!.body).toEqual({ action: "cancel", gateId: "gate-1" });
    await waitFor(() => expect(screen.queryByTestId("secure-credential-card")).toBeNull());
    expect(screen.getByTestId("credential-feedback").textContent).toContain("Espera cancelada");
  });
});

describe("SecureCredentialCard — gate de segurança", () => {
  it("kind=manual_login (Mercado Livre): sem método/senha/cofre, cancelar visível e funciona", async () => {
    installFetch({
      dto: gateDto({ kind: "manual_login", origin: "https://www.mercadolivre.com.br" }),
    });
    render(<SecureCredentialCard conversationId="conv-1" preferredBotId="bot-1" />);
    expect(await screen.findByTestId("credential-manual-only")).toBeTruthy();
    expect(screen.queryByTestId("credential-method-password")).toBeNull();
    expect(screen.queryByTestId("credential-password")).toBeNull();
    expect(screen.queryByTestId("credential-save")).toBeNull();
    expect(vaultBodies).toHaveLength(0);
    fireEvent.click(screen.getByTestId("credential-cancel-wait"));
    await waitFor(() => expect(gatePosts).toHaveLength(1));
    expect(gatePosts[0]!.body).toEqual({ action: "cancel", gateId: "gate-1" });
    await waitFor(() => expect(screen.queryByTestId("secure-credential-card")).toBeNull());
  });

  it("defesa #338: host proibido vira manual mesmo com kind=login_password", async () => {
    installFetch({
      dto: gateDto({ kind: "login_password", origin: "https://www.mercadolivre.com.br" }),
    });
    render(<SecureCredentialCard conversationId="conv-1" preferredBotId="bot-1" />);
    expect(await screen.findByTestId("credential-manual-only")).toBeTruthy();
    expect(screen.queryByTestId("credential-method-password")).toBeNull();
    expect(screen.queryByTestId("credential-save")).toBeNull();
    expect(screen.getByTestId("credential-cancel-wait")).toBeTruthy();
  });

  it("sem bot preferido: cofre é o bot dono do run, sem nota contraditória", async () => {
    installFetch({
      bots: [
        { id: "bot-1", name: "Loja" },
        { id: "bot-2", name: "Conteúdo" },
      ],
    });
    render(<SecureCredentialCard conversationId="conv-1" />);
    const select = (await screen.findByTestId("credential-bot")) as HTMLSelectElement;
    // Run do DTO é do bot-1: identidade manda, não a ordem da lista.
    await waitFor(() => expect(select.value).toBe("bot-1"));
    expect(screen.queryByText(/Ainda não há bot/)).toBeNull();
    fireEvent.change(await screen.findByTestId("credential-username"), {
      target: { value: "jadiel@exemplo.com" },
    });
    fireEvent.change(screen.getByTestId("credential-password"), {
      target: { value: "minha-senha" },
    });
    expect((screen.getByTestId("credential-save") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.change(select, { target: { value: "bot-2" } });
    expect((screen.getByTestId("credential-save") as HTMLButtonElement).disabled).toBe(false);
    // Deixa a busca de contas do bot escolhido assentar dentro do teste.
    await waitFor(() =>
      expect(urls.some((u) => u.includes("/api/bots/bot-2/vault"))).toBe(true)
    );
  });

  it("várias contas guardadas: pergunta e usa a escolhida pelo id; gate resolvido some", async () => {
    installFetch({
      credentials: [
        { id: "cred-a", site: "https://www.shopee.com.br", label: "shopee", usernameMasked: "a***m", purpose: "site_login" },
        { id: "cred-b", site: "https://www.shopee.com.br", label: "shopee", usernameMasked: "b***m", purpose: "site_login" },
      ],
    });
    render(<SecureCredentialCard conversationId="conv-1" preferredBotId="bot-1" />);
    const buttons = await screen.findAllByTestId("credential-use-account");
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[1]!);
    await waitFor(() => expect(assistedBodies).toHaveLength(1));
    expect(JSON.parse(assistedBodies[0]!)).toMatchObject({ credentialId: "cred-b", botId: "bot-1" });
    await waitFor(() => expect(screen.queryByTestId("secure-credential-card")).toBeNull());
    expect(screen.getByTestId("credential-feedback").textContent).toContain("tarefa retomada");
  });
});
