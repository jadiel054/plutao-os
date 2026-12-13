/**
 * Card de aprovação detalhado (requisito 2026-12-13): faz/não-faz/
 * conta/reversível/quem pediu a partir da capability + payload real;
 * desconhecida degrada sem inventar; barra de pendência aparece/some.
 */
import { describe, expect, it } from "vitest";
import {
  describeWriteGate,
  parseWriteGateDetail,
  pendingApprovalBarLabel,
} from "../gateDetailView";

describe("describeWriteGate", () => {
  it("publicação YouTube explica faz/não-faz/conta/reversível/quem pediu", () => {
    const detail = describeWriteGate({
      provider: "youtube",
      capability: "publish_short",
      target: "youtube:canal",
      summary: "Publicar Short no YouTube: Kit Gel",
      payload: { accountUsername: "achadinhos", botId: "bot-1", decidedBy: "mandate" },
    });
    expect(detail.known).toBe(true);
    expect(detail.does.join(" ")).toContain("Short");
    expect(detail.doesNot.join(" ")).toContain("Mercado Livre");
    expect(detail.account).toBe("YouTube @achadinhos");
    expect(detail.reversible).toContain("apagar");
    expect(detail.requestedBy).toContain("Bot Loja");
    expect(detail.requestedBy).toContain("mandato");
  });

  it("publicação Instagram idem, com a conta do payload", () => {
    const detail = describeWriteGate({
      provider: "meta",
      capability: "instagram_publish_reel",
      target: "instagram:123",
      summary: "Publicar Reel",
      payload: { accountUsername: "loja.oficial", botId: "bot-1" },
    });
    expect(detail.known).toBe(true);
    expect(detail.account).toBe("Instagram @loja.oficial");
    expect(detail.doesNot.length).toBeGreaterThan(0);
  });

  it("push de arquivos lista repo, branch e arquivos do payload", () => {
    const detail = describeWriteGate({
      provider: "github",
      capability: "push_files",
      target: "jadiel054/plutao-os",
      summary: "Enviar arquivos",
      payload: {
        owner: "jadiel054",
        repo: "plutao-os",
        branch: "feat/x",
        files: [{ path: "apps/web/a.ts" }, { path: "docs/b.md" }],
      },
      missionId: "mission-1",
    });
    expect(detail.known).toBe(true);
    expect(detail.does.join(" ")).toContain("jadiel054/plutao-os");
    expect(detail.does.join(" ")).toContain("apps/web/a.ts");
    expect(detail.doesNot.join(" ")).toContain("merge");
    expect(detail.requestedBy).toContain("missão");
  });

  it("abrir PR deixa claro que não faz merge", () => {
    const detail = describeWriteGate({
      provider: "github",
      capability: "prs_create",
      target: "jadiel054/plutao-os",
      summary: "Abrir PR",
      payload: { owner: "jadiel054", repo: "plutao-os", head: "feat/x", base: "main" },
    });
    expect(detail.does.join(" ")).toContain("feat/x");
    expect(detail.doesNot.join(" ")).toContain("Não faz merge");
    expect(detail.requestedBy).toContain("chat");
  });

  it("SQL avisa que pode não ser reversível", () => {
    const detail = describeWriteGate({
      provider: "supabase",
      capability: "sql_exec",
      target: "project:abc",
      summary: "Executar SQL",
      payload: {},
    });
    expect(detail.known).toBe(true);
    expect(detail.reversible).toContain("NÃO ser reversível");
  });

  it("capability desconhecida degrada para o resumo, sem inventar", () => {
    const detail = describeWriteGate({
      provider: "desconhecido",
      capability: "faz_algo",
      target: "alvo",
      summary: "Fazer algo novo",
      payload: { segredo: "não pode vazar" },
    });
    expect(detail.known).toBe(false);
    expect(detail.does).toEqual(["Fazer algo novo"]);
    expect(detail.doesNot).toEqual([]);
    expect(JSON.stringify(detail)).not.toContain("não pode vazar");
  });

  it("payload com segredo não vaza no detalhe de capability conhecida", () => {
    const detail = describeWriteGate({
      provider: "youtube",
      capability: "publish_short",
      target: "youtube:canal",
      summary: "Publicar Short",
      payload: { refreshToken: "segredo-123", clientSecret: "outro-segredo" },
    });
    expect(JSON.stringify(detail)).not.toContain("segredo-123");
    expect(JSON.stringify(detail)).not.toContain("outro-segredo");
  });
});

describe("parseWriteGateDetail", () => {
  it("aceita detalhe válido e recusa lixo", () => {
    const detail = describeWriteGate({
      provider: "youtube",
      capability: "publish_short",
      target: "youtube:canal",
      summary: "Publicar Short",
      payload: {},
    });
    expect(parseWriteGateDetail(detail)?.known).toBe(true);
    expect(parseWriteGateDetail(null)).toBeNull();
    expect(parseWriteGateDetail({ does: [] })).toBeNull();
    expect(parseWriteGateDetail("texto")).toBeNull();
  });
});

describe("pendingApprovalBarLabel", () => {
  it("sem pendência a barra some; com pendência mostra o rótulo", () => {
    expect(pendingApprovalBarLabel(0)).toBeNull();
    expect(pendingApprovalBarLabel(-1)).toBeNull();
    expect(pendingApprovalBarLabel(1)).toBe("Uma tarefa precisa de análise");
    expect(pendingApprovalBarLabel(3)).toBe("3 tarefas precisam de análise");
  });
});
