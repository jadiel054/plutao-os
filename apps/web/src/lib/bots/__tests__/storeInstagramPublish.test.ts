/**
 * Publicação Instagram (F4): elegibilidade, legenda garantida
 * (#publi/link/IA), início do dia SP e cliente Graph com fetch
 * mockado (container → status → publish → permalink; erro 190).
 */
import { describe, expect, it, vi } from "vitest";
import {
  AI_DISCLOSURE_LINE,
  buildInstagramCaption,
  createReelContainer,
  evaluatePublishEligibility,
  getContainerStatus,
  getMediaPermalink,
  InstagramGraphError,
  publishContainer,
  startOfDaySaoPaulo,
  type GraphFetch,
} from "../storeInstagramPublish";

const eligibleVideo = {
  state: "approved",
  videoUrl: "https://github.com/jadiel054/plutao-os/releases/download/store-videos/v.mp4",
  affiliateLink: "https://mercadolivre.com.br/social/alja4907180",
  caption: "Achado do dia #publi — preço de 13/12/2026",
  productTitle: "Produto teste",
};

describe("evaluatePublishEligibility", () => {
  it("aprovado com link e MP4 público é elegível", () => {
    expect(evaluatePublishEligibility(eligibleVideo).ok).toBe(true);
  });
  it("não aprovado, sem link ou sem MP4 recusa com motivo", () => {
    const notApproved = evaluatePublishEligibility({ ...eligibleVideo, state: "generated" });
    expect(notApproved.ok).toBe(false);
    if (!notApproved.ok) expect(notApproved.code).toBe("VIDEO_NOT_APPROVED");

    const noLink = evaluatePublishEligibility({ ...eligibleVideo, affiliateLink: "" });
    expect(noLink.ok).toBe(false);
    if (!noLink.ok) expect(noLink.code).toBe("AFFILIATE_LINK_MISSING");

    const noUrl = evaluatePublishEligibility({ ...eligibleVideo, videoUrl: null });
    expect(noUrl.ok).toBe(false);
    if (!noUrl.ok) expect(noUrl.code).toBe("VIDEO_URL_MISSING");
  });
});

describe("buildInstagramCaption", () => {
  it("garante #publi, link e marcação de IA mesmo com legenda crua", () => {
    const caption = buildInstagramCaption({
      caption: "Olha esse achado!",
      productTitle: "Produto",
      affiliateLink: "https://meli.la/abc",
    });
    expect(caption).toContain("#publi");
    expect(caption).toContain("https://meli.la/abc");
    expect(caption).toContain(AI_DISCLOSURE_LINE);
  });

  it("não duplica o que a legenda da F1 já traz", () => {
    const caption = buildInstagramCaption({
      caption: `#publi preço de 13/12/2026\nLink: https://meli.la/abc\n${AI_DISCLOSURE_LINE}`,
      productTitle: "Produto",
      affiliateLink: "https://meli.la/abc",
    });
    expect(caption.match(/#publi/g)).toHaveLength(1);
    expect(caption.match(/meli\.la/g)).toHaveLength(1);
  });

  it("respeita o teto de 2200 sem cortar #publi/link/IA", () => {
    const caption = buildInstagramCaption({
      caption: "x".repeat(5000),
      productTitle: "Produto",
      affiliateLink: "https://meli.la/abc",
    });
    expect(caption.length).toBeLessThanOrEqual(2200);
    expect(caption).toContain("#publi");
    expect(caption).toContain("https://meli.la/abc");
    expect(caption).toContain(AI_DISCLOSURE_LINE);
  });
});

describe("startOfDaySaoPaulo", () => {
  it("meia-noite SP é 03:00 UTC (sem horário de verão)", () => {
    const start = startOfDaySaoPaulo(new Date("2026-12-13T15:00:00Z"));
    expect(start.toISOString()).toBe("2026-12-13T03:00:00.000Z");
  });
  it("antes das 03:00 UTC ainda é o dia anterior em SP", () => {
    const start = startOfDaySaoPaulo(new Date("2026-12-13T01:30:00Z"));
    expect(start.toISOString()).toBe("2026-12-12T03:00:00.000Z");
  });
});

function mockFetch(responses: Array<{ status?: number; body: unknown }>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const next = responses.shift() ?? { body: {} };
    return new Response(JSON.stringify(next.body), {
      status: next.status ?? 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as GraphFetch;
  return { fetchImpl, calls };
}

describe("cliente Graph API (fetch mockado)", () => {
  it("container → FINISHED → publish → permalink, token só no header", async () => {
    const { fetchImpl, calls } = mockFetch([
      { body: { id: "container-1" } },
      { body: { status_code: "FINISHED" } },
      { body: { id: "media-1" } },
      { body: { permalink: "https://www.instagram.com/reel/abc/" } },
    ]);
    const token = "EAAG-token-secreto";
    const containerId = await createReelContainer(fetchImpl, {
      igUserId: "17841400008460056",
      token,
      videoUrl: eligibleVideo.videoUrl,
      caption: "legenda #publi",
    });
    expect(containerId).toBe("container-1");
    expect(
      await getContainerStatus(fetchImpl, { containerId, token })
    ).toBe("FINISHED");
    const mediaId = await publishContainer(fetchImpl, {
      igUserId: "17841400008460056",
      token,
      containerId,
    });
    expect(mediaId).toBe("media-1");
    expect(await getMediaPermalink(fetchImpl, { mediaId, token })).toBe(
      "https://www.instagram.com/reel/abc/"
    );

    // Token nunca na URL nem no corpo — só no Authorization.
    for (const call of calls) {
      expect(call.url).not.toContain(token);
      expect(String(call.init?.body ?? "")).not.toContain(token);
      expect(
        (call.init?.headers as Record<string, string>).Authorization
      ).toBe(`Bearer ${token}`);
    }
    const containerBody = new URLSearchParams(String(calls[0].init?.body));
    expect(containerBody.get("media_type")).toBe("REELS");
    expect(containerBody.get("video_url")).toBe(eligibleVideo.videoUrl);
    expect(calls[0].url).toContain("/17841400008460056/media");
    expect(calls[2].url).toContain("/17841400008460056/media_publish");
  });

  it("erro do Graph vira InstagramGraphError com código (190 = token)", async () => {
    const { fetchImpl } = mockFetch([
      {
        status: 400,
        body: { error: { message: "Error validating access token", code: 190 } },
      },
    ]);
    await expect(
      createReelContainer(fetchImpl, {
        igUserId: "17841400008460056",
        token: "expirado",
        videoUrl: eligibleVideo.videoUrl,
        caption: "x",
      })
    ).rejects.toMatchObject({ name: "InstagramGraphError", graphCode: 190 });
    expect(InstagramGraphError).toBeDefined();
  });

  it("permalink é best-effort: falha devolve null, não derruba", async () => {
    const { fetchImpl } = mockFetch([{ status: 500, body: {} }]);
    expect(
      await getMediaPermalink(fetchImpl, { mediaId: "m1", token: "t" })
    ).toBeNull();
  });
});
