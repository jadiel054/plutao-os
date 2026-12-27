import { describe, expect, it } from "vitest";
import { memoryTokens, rankMemories } from "../memories";

const now = new Date("2026-12-27T12:00:00Z");
const m = (content: string, kind: string, daysAgo: number) => ({
  content, kind, createdAt: new Date(now.getTime() - daysAgo * 86400000),
});

describe("memória profunda: ranking por relevância", () => {
  it("fato antigo pertinente vence ruído recente", () => {
    const ranked = rankMemories([
      m("prefere café sem açúcar", "confirmed", 0),
      m("loja Mercado Livre afiliado comissão janela sete dias", "confirmed", 90),
    ], "comissão de afiliado no Mercado Livre", now);
    expect(ranked[0].content).toContain("Mercado Livre");
  });
  it("sem consulta mantém ordem de recência recebida", () => {
    const list = [m("recente", "inferred", 0), m("antiga", "confirmed", 30)];
    expect(rankMemories(list, null, now)).toEqual(list);
    expect(rankMemories(list, "de a o", now)).toEqual(list);
  });
  it("confirmada vence inferida com mesma relevância; acento não quebra", () => {
    const ranked = rankMemories([
      m("comissão shopee", "inferred", 0),
      m("comissao shopee", "confirmed", 0),
    ], "comissão Shopee", now);
    expect(ranked[0].kind).toBe("confirmed");
    expect(memoryTokens("Comissão, afiliado!")).toEqual(new Set(["comissao", "afiliado"]));
  });
});
