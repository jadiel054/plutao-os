import { describe, expect, it } from "vitest";
import { confirmationToastSuppressed } from "../GlobalPendingConfirmations";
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
});
