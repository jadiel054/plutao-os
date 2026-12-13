import { describe, expect, it } from "vitest";
import { nextStoreSlot } from "../storeRunHistoryView";

/**
 * Próxima rodada do Bot Loja (F2): 9h/14h/19h America/Sao_Paulo,
 * estritamente depois de `now`. Em dez/2026 São Paulo é UTC-3 (sem
 * horário de verão desde 2019) — os instantes abaixo são UTC.
 */
describe("nextStoreSlot", () => {
  it("antes das 9h (SP): triagem de hoje às 9h", () => {
    // 08:59 em São Paulo.
    expect(nextStoreSlot(new Date("2026-12-13T11:59:00.000Z"))).toEqual({
      slotId: "triage",
      label: "Triagem",
      atIso: "2026-12-13T12:00:00.000Z",
    });
    // Madrugada em SP (03:00), mesmo dia UTC.
    expect(nextStoreSlot(new Date("2026-12-13T06:00:00.000Z")).slotId).toBe("triage");
    // 23:00 em SP do dia 12 (02:00 UTC do dia 13): triagem do dia 13 SP.
    expect(nextStoreSlot(new Date("2026-12-13T02:00:00.000Z"))).toEqual({
      slotId: "triage",
      label: "Triagem",
      atIso: "2026-12-13T12:00:00.000Z",
    });
  });

  it("exatamente às 9:00 (SP): a próxima é o ranking das 14h (estritamente depois)", () => {
    expect(nextStoreSlot(new Date("2026-12-13T12:00:00.000Z"))).toEqual({
      slotId: "ranking",
      label: "Ranking",
      atIso: "2026-12-13T17:00:00.000Z",
    });
  });

  it("entre slots: 12h SP → ranking 14h; 15h SP → fechamento 19h", () => {
    expect(nextStoreSlot(new Date("2026-12-13T15:00:00.000Z"))).toEqual({
      slotId: "ranking",
      label: "Ranking",
      atIso: "2026-12-13T17:00:00.000Z",
    });
    expect(nextStoreSlot(new Date("2026-12-13T18:00:00.000Z"))).toEqual({
      slotId: "closing",
      label: "Fechamento",
      atIso: "2026-12-13T22:00:00.000Z",
    });
    // Exatamente às 14:00 SP → fechamento.
    expect(nextStoreSlot(new Date("2026-12-13T17:00:00.000Z")).slotId).toBe("closing");
  });

  it("depois das 19h (SP): triagem de amanhã às 9h, inclusive virada de ano", () => {
    expect(nextStoreSlot(new Date("2026-12-13T22:00:00.000Z"))).toEqual({
      slotId: "triage",
      label: "Triagem",
      atIso: "2026-12-14T12:00:00.000Z",
    });
    expect(nextStoreSlot(new Date("2026-12-13T23:30:00.000Z"))).toEqual({
      slotId: "triage",
      label: "Triagem",
      atIso: "2026-12-14T12:00:00.000Z",
    });
    // 20:00 SP de 31/dez → triagem de 1º/jan.
    expect(nextStoreSlot(new Date("2026-12-31T23:00:00.000Z"))).toEqual({
      slotId: "triage",
      label: "Triagem",
      atIso: "2027-01-01T12:00:00.000Z",
    });
  });

  it("conversão via Intl, sem offset hardcoded: horário de verão histórico (2018)", () => {
    // 03/nov/2018 20:00 SP (UTC-3, véspera do horário de verão).
    // 04/nov/2018 09:00 SP já é UTC-2 → 11:00 UTC, não 12:00.
    expect(nextStoreSlot(new Date("2018-11-03T23:00:00.000Z"))).toEqual({
      slotId: "triage",
      label: "Triagem",
      atIso: "2018-11-04T11:00:00.000Z",
    });
  });
});
