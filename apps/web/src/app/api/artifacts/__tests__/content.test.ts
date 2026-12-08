import { beforeEach, describe, expect, it, vi } from "vitest";
import { artifacts } from "@plutao/db";

const capturedEq = vi.hoisted(() => [] as unknown[][]);

vi.mock("@/lib/auth/session", () => ({ getSessionUser: vi.fn() }));
vi.mock("@/lib/db", () => ({ getDb: vi.fn() }));
vi.mock("@vercel/blob", () => ({ get: vi.fn() }));
vi.mock("drizzle-orm", async (importOriginal) => {
  const orig = (await importOriginal()) as Record<string, unknown>;
  const eq = (...args: unknown[]) => {
    capturedEq.push(args);
    return (orig.eq as (...a: unknown[]) => unknown)(...args);
  };
  return { ...orig, eq };
});

import { getSessionUser } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { GET } from "../[id]/content/route";

const OWNER = { id: "11111111-1111-4111-8111-111111111111" };
const OTHER = { id: "33333333-3333-4333-8333-333333333333" };
const ARTIFACT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function makeDb(rows: unknown[]) {
  const limit = vi.fn().mockResolvedValue(rows);
  const where = vi.fn().mockReturnValue({ limit });
  const from = vi.fn().mockReturnValue({ where });
  const select = vi.fn().mockReturnValue({ from });
  return { db: { select }, select, from, where, limit };
}

function callGet() {
  return GET(new Request("http://localhost/api/artifacts/x/content"), {
    params: Promise.resolve({ id: ARTIFACT_ID }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  capturedEq.length = 0;
  delete process.env.BLOB_READ_WRITE_TOKEN;
});

describe("GET /api/artifacts/[id]/content", () => {
  it("requires a signed-in session before touching persistence", async () => {
    vi.mocked(getSessionUser).mockResolvedValue(null);

    const response = await callGet();

    expect(response.status).toBe(401);
    expect(getDb).not.toHaveBeenCalled();
  });

  it("serves the owner's own text artifact as an attachment download", async () => {
    vi.mocked(getSessionUser).mockResolvedValue(OWNER as never);
    vi.mocked(getDb).mockReturnValue(
      makeDb([
        {
          name: "pagina.html",
          metadata: { source: "mission_export", path: "exports/pagina.html", format: "html" },
          type: "text/html",
          size: 27,
          content: "<!DOCTYPE html><p>oi</p>",
        },
      ]).db as never
    );

    const response = await callGet();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html");
    expect(response.headers.get("content-disposition")).toContain("attachment");
    expect(response.headers.get("content-disposition")).toContain('filename="pagina.html"');
    expect(await response.text()).toBe("<!DOCTYPE html><p>oi</p>");
  });

  it("serves the owner's own binary mission artifact decoded from base64", async () => {
    const pdfBytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]);
    vi.mocked(getSessionUser).mockResolvedValue(OWNER as never);
    vi.mocked(getDb).mockReturnValue(
      makeDb([
        {
          name: "doc.pdf",
          metadata: { source: "mission_export", path: "exports/doc.pdf", format: "pdf", isBinary: true, encoding: "base64" },
          type: "application/pdf",
          size: pdfBytes.length,
          content: pdfBytes.toString("base64"),
        },
      ]).db as never
    );

    const response = await callGet();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(pdfBytes);
  });

  it("another user cannot fetch the artifact: 404 and the query is owner-scoped", async () => {
    vi.mocked(getSessionUser).mockResolvedValue(OTHER as never);
    // Simula o banco real: a cláusula owner-scoped não devolve a linha alheia.
    vi.mocked(getDb).mockReturnValue(makeDb([]).db as never);

    const response = await callGet();

    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain("<!DOCTYPE html>");
    // Prova de que a rota filtra por userId da sessão (não só por id):
    const scoped = capturedEq.some((args) => args[0] === artifacts.userId && args[1] === OTHER.id);
    expect(scoped).toBe(true);
    const byId = capturedEq.some((args) => args[0] === artifacts.id && args[1] === ARTIFACT_ID);
    expect(byId).toBe(true);
  });

  it("keeps 404 for binary uploads whose only copy was the blob", async () => {
    vi.mocked(getSessionUser).mockResolvedValue(OWNER as never);
    vi.mocked(getDb).mockReturnValue(
      makeDb([
        {
          name: "foto.png",
          metadata: { isImage: true },
          type: "image/png",
          size: 10,
          content: "[Imagem anexada: foto.png]",
        },
      ]).db as never
    );

    const response = await callGet();

    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain("Imagem anexada");
  });
});
