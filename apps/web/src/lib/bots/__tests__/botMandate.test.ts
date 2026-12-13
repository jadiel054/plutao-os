/**
 * Mandato de publicação (F4): constraints com padrões seguros e
 * avaliação pura (sem mandato/revogado/expirado/não declarada/teto).
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_INSTAGRAM_DAILY_CAP,
  evaluateInstagramMandate,
  evaluateYoutubeMandate,
  parseBotMandateBody,
  parseInstagramPublishConstraints,
  type BotMandateRecord,
} from "../botMandateView";

function mandate(overrides: Partial<BotMandateRecord> = {}): BotMandateRecord {
  return {
    id: "mandate-1",
    capability: "meta.instagram_publish_reel",
    constraints: { maxPerDay: 3, declaredAccount: true, accountUsername: "jadiel_a_ofc" },
    grantedBy: "jadiel",
    expiresAt: null,
    revokedAt: null,
    createdAt: "2026-12-13T00:00:00Z",
    updatedAt: "2026-12-13T00:00:00Z",
    ...overrides,
  };
}

describe("parseInstagramPublishConstraints", () => {
  it("padrão seguro: teto 3, não declarada", () => {
    expect(parseInstagramPublishConstraints(null)).toEqual({
      maxPerDay: DEFAULT_INSTAGRAM_DAILY_CAP,
      declaredAccount: false,
      accountUsername: null,
    });
  });
  it("clampa teto entre 1 e 10 e limpa @", () => {
    expect(
      parseInstagramPublishConstraints({
        maxPerDay: 99,
        declaredAccount: true,
        accountUsername: "@jadiel_a_ofc",
      })
    ).toEqual({ maxPerDay: 10, declaredAccount: true, accountUsername: "jadiel_a_ofc" });
    expect(parseInstagramPublishConstraints({ maxPerDay: 0 }).maxPerDay).toBe(1);
  });
});

describe("evaluateInstagramMandate", () => {
  it("sem mandato recusa explicando", () => {
    const result = evaluateInstagramMandate({ mandate: null, publishedToday: 0 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("MANDATE_MISSING");
  });

  it("revogado e expirado recusam", () => {
    const revoked = evaluateInstagramMandate({
      mandate: mandate({ revokedAt: "2026-12-13T01:00:00Z" }),
      publishedToday: 0,
    });
    expect(revoked.ok).toBe(false);
    if (!revoked.ok) expect(revoked.code).toBe("MANDATE_REVOKED");

    const expired = evaluateInstagramMandate({
      mandate: mandate({ expiresAt: "2026-12-12T00:00:00Z" }),
      publishedToday: 0,
      now: new Date("2026-12-13T00:00:00Z"),
    });
    expect(expired.ok).toBe(false);
    if (!expired.ok) expect(expired.code).toBe("MANDATE_EXPIRED");
  });

  it("conta não declarada não publica (regra do ML)", () => {
    const result = evaluateInstagramMandate({
      mandate: mandate({
        constraints: { maxPerDay: 3, declaredAccount: false, accountUsername: null },
      }),
      publishedToday: 0,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("ACCOUNT_NOT_DECLARED");
      expect(result.message).toContain("não paga comissão");
    }
  });

  it("teto do dia atingido recusa; abaixo do teto libera", () => {
    const atCap = evaluateInstagramMandate({ mandate: mandate(), publishedToday: 3 });
    expect(atCap.ok).toBe(false);
    if (!atCap.ok) expect(atCap.code).toBe("DAILY_CAP_REACHED");
    expect(evaluateInstagramMandate({ mandate: mandate(), publishedToday: 2 }).ok).toBe(true);
  });
});

describe("parseBotMandateBody", () => {
  it("payload completo e payload vazio degradam honestos", () => {
    const parsed = parseBotMandateBody({
      tableExists: true,
      mandate: mandate(),
      publishedToday: 1,
      hasInstagramCredential: true,
    });
    expect(parsed.mandate?.constraints.maxPerDay).toBe(3);
    expect(parsed.publishedToday).toBe(1);
    expect(parsed.hasInstagramCredential).toBe(true);
    expect(parseBotMandateBody(null)).toEqual({
      tableExists: false,
      mandate: null,
      publishedToday: 0,
      hasInstagramCredential: false,
      youtubeMandate: null,
      youtubePublishedToday: 0,
      hasYoutubeCredential: false,
    });
  });
});

describe("evaluateYoutubeMandate (F5)", () => {
  it("canal não declarado não publica e a mensagem fala do canal", () => {
    const result = evaluateYoutubeMandate({
      mandate: mandate({
        capability: "youtube.publish_short",
        constraints: { maxPerDay: 3, declaredAccount: false, accountUsername: "canal" },
      }),
      publishedToday: 0,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("ACCOUNT_NOT_DECLARED");
      expect(result.message).toContain("Canal");
    }
  });

  it("teto do YouTube é independente e libera abaixo dele", () => {
    const youtubeMandate = mandate({ capability: "youtube.publish_short" });
    expect(evaluateYoutubeMandate({ mandate: youtubeMandate, publishedToday: 2 }).ok).toBe(true);
    const capped = evaluateYoutubeMandate({ mandate: youtubeMandate, publishedToday: 3 });
    expect(capped.ok).toBe(false);
    if (!capped.ok) expect(capped.message).toContain("YouTube");
  });

  it("parser lê mandato e prontidão do YouTube; payload antigo degrada", () => {
    const parsed = parseBotMandateBody({
      tableExists: true,
      mandate: null,
      publishedToday: 1,
      hasInstagramCredential: true,
      youtubeMandate: {
        id: "yt-1",
        capability: "youtube.publish_short",
        constraints: { maxPerDay: 3, declaredAccount: true, accountUsername: "canal" },
      },
      youtubePublishedToday: 2,
      hasYoutubeCredential: true,
    });
    expect(parsed.youtubeMandate?.id).toBe("yt-1");
    expect(parsed.youtubePublishedToday).toBe(2);
    expect(parsed.hasYoutubeCredential).toBe(true);

    const legacy = parseBotMandateBody({ tableExists: true, mandate: null });
    expect(legacy.youtubeMandate).toBeNull();
    expect(legacy.youtubePublishedToday).toBe(0);
    expect(legacy.hasYoutubeCredential).toBe(false);
  });
});
