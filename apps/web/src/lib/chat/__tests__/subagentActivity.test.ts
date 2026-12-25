/**
 * Subagentes visíveis no chat principal: projeção honesta da missão
 * delegada real — estado nomeado, evidência só do executor (#361),
 * sem JSON cru/termo interno, sem cartão inventado.
 */
import { describe, expect, it } from "vitest";
import {
  normalizeSubagentActivityPayload,
  projectSubagentActivity,
  sortSubagentActivity,
  subagentStateOf,
  summarizeSubagentEvidence,
  type SubagentMissionRow,
} from "../subagentActivity";

const BOT = { name: "Bot Loja", avatar: null, avatarUrl: null };

function mission(over: Partial<SubagentMissionRow> = {}): SubagentMissionRow {
  return {
    id: "mission-1",
    botId: "bot-1",
    objective: "Pesquisar preços de fones no Mercado Livre",
    status: "EXECUTING",
    currentState: "EXECUTING",
    delegationRole: "pesquisa de preços",
    parentMissionId: null,
    evidence: [],
    errors: [],
    updatedAt: new Date("2026-12-25T12:00:00Z"),
    ...over,
  };
}

describe("subagentStateOf", () => {
  it("mapeia estados reais para executando/ajudando/concluído/falhou", () => {
    expect(subagentStateOf("EXECUTING").state).toBe("executando");
    expect(subagentStateOf("VERIFYING").detail).toContain("verificando");
    expect(subagentStateOf("CREATED").state).toBe("ajudando");
    expect(subagentStateOf("CREATED").detail).toContain("na fila");
    expect(subagentStateOf("BLOCKED").state).toBe("ajudando");
    expect(subagentStateOf("COMPLETED").state).toBe("concluído");
    expect(subagentStateOf("FAILED").state).toBe("falhou");
    expect(subagentStateOf("CANCELLED").detail).toContain("cancelada");
    expect(subagentStateOf("INCONCLUSIVE").state).toBe("falhou");
    expect(subagentStateOf("INCONCLUSIVE").detail).toContain("sem prova suficiente");
  });

  it("estado desconhecido não finge execução", () => {
    const view = subagentStateOf("ESTADO_LEGADO_XYZ");
    expect(view.state).toBe("ajudando");
    expect(view.detail).toContain("ainda não confirmado");
    expect(view.detail).not.toContain("ESTADO_LEGADO_XYZ");
  });
});

describe("summarizeSubagentEvidence", () => {
  it("só evidência produzida pelo executor conta como prova (#361)", () => {
    const summary = summarizeSubagentEvidence([
      { type: "model_step", source: "model", content: "Pesquisei e entreguei." },
      { type: "tool_result", producer: "model", content: "tool:x → inventado" },
    ]);
    expect(summary).toBe("Sem evidência verificada registrada ainda.");
  });

  it("resume a última evidência verificada sem prefixo interno nem JSON cru", () => {
    const summary = summarizeSubagentEvidence([
      {
        type: "tool_result",
        producer: "runtime_executor",
        content: 'tool:browser.snapshot → {"status":"ACTION_OK","pageTitle":"Fones","pageUrl":"https://lista.mercadolivre.com.br/fones"}',
      },
    ]);
    expect(summary).toContain("1 evidência verificada");
    expect(summary).not.toContain("tool:");
    expect(summary).not.toContain("{");
    expect(summary).not.toContain("ACTION_OK");
  });

  it("evidência malformada não quebra nem inventa prova", () => {
    expect(summarizeSubagentEvidence(null)).toContain("Sem evidência verificada");
    expect(summarizeSubagentEvidence([null, 42, "x"])).toContain("Sem evidência verificada");
  });
});

describe("projectSubagentActivity", () => {
  it("projeta nome, estado, tarefa e evidência da delegação real", () => {
    const view = projectSubagentActivity({
      mission: mission({
        evidence: [
          { type: "tool_result", producer: "runtime_executor", content: "tool:search → 12 anúncios coletados" },
        ],
      }),
      bot: BOT,
    });
    expect(view).toMatchObject({
      botName: "Bot Loja",
      state: "executando",
      task: "pesquisa de preços",
    });
    expect(view?.evidenceSummary).toContain("12 anúncios coletados");
  });

  it("sem bot resolvido ou sem botId não há cartão (nada inventado)", () => {
    expect(projectSubagentActivity({ mission: mission(), bot: null })).toBeNull();
    expect(projectSubagentActivity({ mission: mission({ botId: null }), bot: BOT })).toBeNull();
  });

  it("falha mostra o motivo registrado humanizado; relatório é rotulado como relatório", () => {
    const failed = projectSubagentActivity({
      mission: mission({
        status: "FAILED",
        currentState: "FAILED",
        errors: [{ message: "WAITING_HUMAN_LOGIN na Kiwify" }],
      }),
      bot: BOT,
    });
    expect(failed?.state).toBe("falhou");
    expect(failed?.resultSummary).toContain("Motivo registrado:");
    expect(failed?.resultSummary).not.toContain("WAITING_HUMAN_LOGIN");

    const done = projectSubagentActivity({
      mission: mission({ status: "COMPLETED", currentState: "COMPLETED" }),
      bot: BOT,
      reportBody: "Coletei 12 anúncios e ranqueei os 5 melhores.",
    });
    expect(done?.resultSummary).toContain("Relatório de Bot Loja:");
    expect(done?.evidenceSummary).toContain("Sem evidência verificada");
  });
});

describe("sortSubagentActivity + normalizeSubagentActivityPayload", () => {
  it("vivos primeiro, terminais depois", () => {
    const done = projectSubagentActivity({
      mission: mission({ id: "m-done", status: "COMPLETED", currentState: "COMPLETED", updatedAt: new Date("2026-12-25T13:00:00Z") }),
      bot: BOT,
    })!;
    const running = projectSubagentActivity({ mission: mission({ id: "m-run" }), bot: BOT })!;
    expect(sortSubagentActivity([done, running]).map((v) => v.id)).toEqual(["m-run", "m-done"]);
  });

  it("payload malformado é descartado item a item, nunca vira cartão", () => {
    expect(normalizeSubagentActivityPayload(null)).toEqual([]);
    expect(normalizeSubagentActivityPayload({ subagents: "x" })).toEqual([]);
    const views = normalizeSubagentActivityPayload({
      subagents: [
        null,
        { id: "m1", botId: "b1", botName: "Vendas", state: "executando", detail: "d", task: "t", evidenceSummary: "e" },
        { id: "m2", botId: "b2", botName: "", state: "executando" },
        { id: "m3", botId: "b3", botName: "Loja", state: "inventado" },
      ],
    });
    expect(views.map((v) => v.id)).toEqual(["m1"]);
  });
});
