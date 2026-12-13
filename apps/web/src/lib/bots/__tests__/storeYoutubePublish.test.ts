/**
 * Publicação YouTube (F5): título/descrição garantidos
 * (#Shorts/#publi/link/IA), credencial do cofre, publishAt, corpo do
 * videos.insert com marcações e cliente resumable com fetch mockado
 * (token → sessão → PUT → completo/incompleto/expirado; retomada).
 */
import { describe, expect, it, vi } from "vitest";
import { AI_DISCLOSURE_LINE } from "../storeInstagramPublish";
import {
  buildYoutubeDescription,
  buildYoutubeInsertBody,
  buildYoutubeTitle,
  downloadPublicMp4,
  initYoutubeUploadSession,
  parsePublishAt,
  parseYoutubeCredential,
  queryYoutubeUploadSession,
  refreshYoutubeAccessToken,
  uploadYoutubeBytes,
  youtubePermalink,
  YoutubeApiError,
  type YoutubeFetch,
} from "../storeYoutubePublish";

describe("buildYoutubeTitle", () => {
  it("garante #Shorts e respeita o teto de 100", () => {
    expect(buildYoutubeTitle("Kit 3 Gel Mata Barata")).toBe("Kit 3 Gel Mata Barata #Shorts");
    const long = buildYoutubeTitle("x".repeat(300));
    expect(long.length).toBeLessThanOrEqual(100);
    expect(long.endsWith("#Shorts")).toBe(true);
  });

  it("não duplica #Shorts existente", () => {
    expect(buildYoutubeTitle("Achado #Shorts")).toBe("Achado #Shorts");
  });
});

describe("buildYoutubeDescription", () => {
  it("garante link, #publi, IA e #Shorts mesmo com legenda crua", () => {
    const description = buildYoutubeDescription({
      caption: "Olha esse achado!",
      productTitle: "Produto",
      affiliateLink: "https://meli.la/abc",
    });
    expect(description).toContain("https://meli.la/abc");
    expect(description).toContain("#publi");
    expect(description).toContain(AI_DISCLOSURE_LINE);
    expect(description).toContain("#Shorts");
  });

  it("não duplica o que a legenda da F1 já traz e respeita 5000", () => {
    const description = buildYoutubeDescription({
      caption: `#publi preço de 13/12/2026\nLink: https://meli.la/abc\n${AI_DISCLOSURE_LINE}\n#Shorts`,
      productTitle: "Produto",
      affiliateLink: "https://meli.la/abc",
    });
    expect(description.match(/#publi/g)).toHaveLength(1);
    expect(description.match(/meli\.la/g)).toHaveLength(1);

    const long = buildYoutubeDescription({
      caption: "y".repeat(9000),
      productTitle: "Produto",
      affiliateLink: "https://meli.la/abc",
    });
    expect(long.length).toBeLessThanOrEqual(5000);
    expect(long).toContain("#publi");
    expect(long).toContain("https://meli.la/abc");
  });
});

describe("parseYoutubeCredential", () => {
  it("lê clientId da metadata e segredos do JSON cifrado", () => {
    const credential = parseYoutubeCredential({
      secret: JSON.stringify({ clientSecret: "s3cr3t", refreshToken: "1//refresh" }),
      metadata: { clientId: "abc.apps.googleusercontent.com", channelHandle: "@canal" },
    });
    expect(credential).toEqual({
      clientId: "abc.apps.googleusercontent.com",
      clientSecret: "s3cr3t",
      refreshToken: "1//refresh",
      channelHandle: "canal",
    });
  });

  it("formato incompleto vira null sem vazar nada", () => {
    expect(parseYoutubeCredential({ secret: "não-json", metadata: { clientId: "x" } })).toBeNull();
    expect(
      parseYoutubeCredential({
        secret: JSON.stringify({ clientSecret: "s" }),
        metadata: { clientId: "x" },
      })
    ).toBeNull();
    expect(
      parseYoutubeCredential({
        secret: JSON.stringify({ clientSecret: "s", refreshToken: "r" }),
        metadata: {},
      })
    ).toBeNull();
  });
});

describe("parsePublishAt", () => {
  it("aceita futuro válido e recusa passado/inválido/ausente", () => {
    const now = new Date("2026-12-13T12:00:00Z");
    expect(parsePublishAt("2026-12-13T15:00:00Z", now)).toBe("2026-12-13T15:00:00.000Z");
    expect(parsePublishAt("2026-12-13T11:00:00Z", now)).toBeNull();
    expect(parsePublishAt("amanhã", now)).toBeNull();
    expect(parsePublishAt(null, now)).toBeNull();
  });
});

describe("buildYoutubeInsertBody", () => {
  it("marca IA e promoção paga; público sem agendamento", () => {
    const body = buildYoutubeInsertBody({
      title: "Título #Shorts",
      description: "Descrição #publi",
      tags: ["Shorts"],
      categoryId: "22",
      publishAt: null,
    }) as { status: Record<string, unknown> };
    expect(body.status.privacyStatus).toBe("public");
    expect(body.status.containsSyntheticMedia).toBe(true);
    expect(body.status.hasPaidProductPlacement).toBe(true);
    expect(body.status.selfDeclaredMadeForKids).toBe(false);
    expect(body.status.publishAt).toBeUndefined();
  });

  it("com publishAt nasce privado agendado", () => {
    const body = buildYoutubeInsertBody({
      title: "Título #Shorts",
      description: "Descrição #publi",
      tags: ["Shorts"],
      categoryId: "22",
      publishAt: "2026-12-14T12:00:00.000Z",
    }) as { status: Record<string, unknown> };
    expect(body.status.privacyStatus).toBe("private");
    expect(body.status.publishAt).toBe("2026-12-14T12:00:00.000Z");
  });
});

const credential = {
  clientId: "client-id",
  clientSecret: "client-secret",
  refreshToken: "refresh-token",
  channelHandle: "canal",
};

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("cliente YouTube com fetch mockado", () => {
  it("refresh token vira access token sem expor segredo na URL", async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://oauth2.googleapis.com/token");
      expect(String(init?.body)).toContain("grant_type=refresh_token");
      return jsonResponse(200, { access_token: "access-123" });
    }) as unknown as YoutubeFetch;
    await expect(refreshYoutubeAccessToken(fetchImpl, credential)).resolves.toBe("access-123");
  });

  it("refresh revogado vira erro tipado com reason", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(400, { error: "invalid_grant", error_description: "Token revoked" })
    ) as unknown as YoutubeFetch;
    await expect(refreshYoutubeAccessToken(fetchImpl, credential)).rejects.toBeInstanceOf(
      YoutubeApiError
    );
  });

  it("sessão resumable devolve a URI do header Location", async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toContain("uploadType=resumable");
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer access-123");
      expect(headers["X-Upload-Content-Length"]).toBe("10");
      return new Response(null, {
        status: 200,
        headers: { Location: "https://upload.youtube.com/session/abc" },
      });
    }) as unknown as YoutubeFetch;
    const session = await initYoutubeUploadSession(fetchImpl, {
      accessToken: "access-123",
      metadata: {
        title: "T #Shorts",
        description: "D #publi",
        tags: ["Shorts"],
        categoryId: "22",
        publishAt: null,
      },
      sizeBytes: 10,
    });
    expect(session).toBe("https://upload.youtube.com/session/abc");
  });

  it("PUT completo devolve o video id; 308 devolve bytes recebidos", async () => {
    const bytes = new Uint8Array(10);
    const completeFetch = vi.fn(async () =>
      jsonResponse(201, { id: "dQw4w9WgXcQ" })
    ) as unknown as YoutubeFetch;
    await expect(
      uploadYoutubeBytes(completeFetch, {
        accessToken: "a",
        sessionUri: "https://upload.youtube.com/session/abc",
        bytes,
      })
    ).resolves.toEqual({ state: "complete", videoId: "dQw4w9WgXcQ" });
    expect(youtubePermalink("dQw4w9WgXcQ")).toBe(
      "https://www.youtube.com/shorts/dQw4w9WgXcQ"
    );

    const partialFetch = vi.fn(async () =>
      new Response(null, { status: 308, headers: { Range: "bytes=0-3" } })
    ) as unknown as YoutubeFetch;
    await expect(
      queryYoutubeUploadSession(partialFetch, {
        accessToken: "a",
        sessionUri: "https://upload.youtube.com/session/abc",
        sizeBytes: 10,
      })
    ).resolves.toEqual({ state: "incomplete", receivedBytes: 4 });
  });

  it("sessão expirada (404) é retomável com sessão nova, sem lançar", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(404, { error: { message: "not found" } })
    ) as unknown as YoutubeFetch;
    await expect(
      queryYoutubeUploadSession(fetchImpl, {
        accessToken: "a",
        sessionUri: "https://upload.youtube.com/session/velha",
        sizeBytes: 10,
      })
    ).resolves.toEqual({ state: "session_expired" });
  });

  it("quota estourada vira erro com reason quotaExceeded", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(403, {
        error: { message: "quota", errors: [{ reason: "quotaExceeded" }] },
      })
    ) as unknown as YoutubeFetch;
    const error = await initYoutubeUploadSession(fetchImpl, {
      accessToken: "a",
      metadata: {
        title: "T",
        description: "D",
        tags: [],
        categoryId: "22",
        publishAt: null,
      },
      sizeBytes: 10,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(YoutubeApiError);
    expect((error as YoutubeApiError).reason).toBe("quotaExceeded");
  });

  it("download do MP4 público respeita teto e vazio", async () => {
    const okFetch = vi.fn(async () =>
      new Response(new Uint8Array([1, 2, 3]), { status: 200 })
    ) as unknown as YoutubeFetch;
    await expect(downloadPublicMp4(okFetch, "https://example.com/v.mp4")).resolves.toHaveLength(3);

    const emptyFetch = vi.fn(async () =>
      new Response(new Uint8Array(0), { status: 200 })
    ) as unknown as YoutubeFetch;
    await expect(downloadPublicMp4(emptyFetch, "https://example.com/v.mp4")).rejects.toBeInstanceOf(
      YoutubeApiError
    );
  });
});
