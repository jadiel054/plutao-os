import { describe, expect, it } from "vitest";
import {
  confirmationToastSuppressed,
  runGateConfirmTarget,
  selectNextConfirmation,
  visibleConfirmationQueue,
} from "../GlobalPendingConfirmations";
import { humanizeActivityText } from "@/lib/chat/humanizeActivity";

describe("confirmação em qualquer tela", () => {
  it("toast fora da conversa; card na conversa suprime o toast", () => {
    expect(confirmationToastSuppressed("/conectores")).toBe(false);
    expect(confirmationToastSuppressed("/configuracoes")).toBe(false);
    expect(confirmationToastSuppressed("/escritorio")).toBe(false);
    expect(confirmationToastSuppressed("/chat")).toBe(true);
    expect(confirmationToastSuppressed("/escritorio/abc")).toBe(true);
    expect(confirmationToastSuppressed("/bots/abc")).toBe(true);
  });

  it("termos internos da bateria #348 não saem na tela", () => {
    const out = humanizeActivityText(
      "Bloqueio de Orçamento de Passos: orçamento de passos/tempo, agente executando, checkpoint"
    );
    expect(out.toLowerCase()).not.toContain("orçamento");
    expect(out.toLowerCase()).not.toContain("agente executando");
    expect(out.toLowerCase()).not.toContain("checkpoint");
  });

  it("login novo + write antigo + snoozed: abre o login (sem prioridade write)", () => {
    const writeGates = [
      { id: "write-snoozed-mais-novo", createdAt: "2026-12-21T03:00:00.000Z" },
      { id: "write-antigo", createdAt: "2026-12-21T01:00:00.000Z" },
    ];
    const runGates = [
      { id: "login-novo", createdAt: "2026-12-21T02:00:00.000Z" },
    ];
    const snoozed = new Set(["write-snoozed-mais-novo"]);
    expect(selectNextConfirmation(writeGates, runGates, snoozed)).toEqual({
      type: "run",
      id: "login-novo",
      createdAt: "2026-12-21T02:00:00.000Z",
    });
    // Fila única visível, desc por createdAt, snoozed fora.
    expect(
      visibleConfirmationQueue(writeGates, runGates, snoozed).map((i) => i.id)
    ).toEqual(["login-novo", "write-antigo"]);
    // Write mais recente que o login abre o write (só createdAt manda).
    expect(
      selectNextConfirmation(
        [{ id: "write-novo", createdAt: "2026-12-21T04:00:00.000Z" }],
        runGates,
        new Set()
      )?.type
    ).toBe("write");
    expect(selectNextConfirmation([], [], new Set())).toBeNull();
  });

  it("confirmar da folha de login é nomeado com link, nunca só rejeitar", () => {
    expect(
      runGateConfirmTarget({
        kind: "manual_login",
        conversationId: "conv-1",
        botId: "bot-1",
      })
    ).toEqual({
      heading: "Confirmar — login manual no navegador",
      href: "/escritorio/bot-1",
      linkLabel: "Abrir a sala do bot para confirmar o login",
    });
    expect(
      runGateConfirmTarget({
        kind: "login_password",
        conversationId: "conv-1",
        botId: null,
      })
    ).toMatchObject({
      heading: "Confirmar — entrar no card seguro",
      href: "/chat?conversation=conv-1",
    });
  });
});
