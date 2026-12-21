import { describe, expect, it } from "vitest";
import {
  applyStoppedRunContextCut,
  cutHistoryAfterStopBoundary,
  dropStoppedObjectiveTurn,
  referencesObjective,
} from "../turnContext";
import { detectContinueRequest } from "../browserRequest";

const wikiHistory = [
  { role: "user" as const, content: "abra a Wikipedia e me diga o título da página" },
  {
    role: "assistant" as const,
    content:
      "Parei porque você pediu para parar. Nada mais foi executado depois do seu pedido — quando quiser, me peça para continuar que eu retomo a tarefa, sem repetir o pedido.",
  },
  { role: "user" as const, content: "qual a capital da França?" },
];

describe("fronteira pós-stop (restos pós-Fatia E)", () => {
  it("primeiro turno depois da parada não herda o contexto da Wikipedia", () => {
    expect(cutHistoryAfterStopBoundary(wikiHistory)).toEqual([wikiHistory[2]]);
    const cut = applyStoppedRunContextCut(
      wikiHistory,
      { status: "stopped", objective: "abra a Wikipedia e me diga o título da página" },
      { currentText: "qual a capital da França?" }
    );
    expect(cut.cut).toBe(true);
    expect(cut.history).toEqual([wikiHistory[2]]);
  });

  it("sem mensagem de parada, objetivo do run parado sai do contexto", () => {
    const history = [
      { role: "user" as const, content: "abra a Wikipedia e resuma o artigo" },
      { role: "assistant" as const, content: "Abri a Wikipedia (pt.wikipedia.org)." },
      { role: "user" as const, content: "me conta uma piada" },
    ];
    const cut = applyStoppedRunContextCut(
      history,
      { status: "superseded", objective: "abra a Wikipedia e resuma o artigo" },
      { currentText: "me conta uma piada" }
    );
    expect(cut.history).toEqual([history[2]]);
    expect(dropStoppedObjectiveTurn(history, history[0].content)).toEqual([history[2]]);
  });

  it("retomada explícita e referência ao objetivo preservam o contexto", () => {
    const run = { status: "stopped", objective: "abra a Wikipedia e resuma o artigo" };
    expect(
      applyStoppedRunContextCut(wikiHistory, run, { explicitResume: true }).history
    ).toEqual(wikiHistory);
    expect(referencesObjective("o que você viu na Wikipedia?", run.objective)).toBe(true);
    expect(
      applyStoppedRunContextCut(wikiHistory, run, {
        currentText: "o que você viu na Wikipedia?",
      }).cut
    ).toBe(false);
  });

  it("run terminal (concluído/falhou) corta objetivo sem referência; ativo não", () => {
    const history = [
      { role: "user" as const, content: "abra a Wikipedia e leia o artigo inteiro" },
      { role: "assistant" as const, content: "Li o artigo inteiro da Wikipedia." },
      { role: "user" as const, content: "responda só: MARCADOR-CERTO" },
    ];
    for (const status of ["completed", "failed"]) {
      const cut = applyStoppedRunContextCut(history, {
        status,
        objective: "abra a Wikipedia e leia o artigo inteiro",
      });
      expect(cut.cut).toBe(true);
      expect(cut.history.map((m) => m.content)).toEqual([
        "responda só: MARCADOR-CERTO",
      ]);
    }
  });

  it("run ativo não corta histórico normal", () => {
    const history = [
      { role: "user" as const, content: "abra a Wikipedia" },
      { role: "assistant" as const, content: "Abri." },
      { role: "user" as const, content: "e agora?" },
    ];
    for (const status of ["running", "waiting_user"]) {
      const cut = applyStoppedRunContextCut(history, { status, objective: "abra a Wikipedia" });
      expect(cut.history).toEqual(history);
      expect(cut.cut).toBe(false);
    }
  });

  it("continue com assunto novo não é retomada do checkpoint parado", () => {
    expect(detectContinueRequest("continue")).toBe(true);
    expect(detectContinueRequest("vai, continua aí")).toBe(true);
    expect(detectContinueRequest("pode continuar a tarefa")).toBe(true);
    expect(detectContinueRequest("continue falando de futebol")).toBe(false);
    expect(detectContinueRequest("vai comprar pão pra mim")).toBe(false);
    expect(detectContinueRequest("segue o plano novo de estudos")).toBe(false);
  });
});
