import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/session", () => ({ getSessionUser: vi.fn() }));
vi.mock("@/lib/db", () => ({ getDb: vi.fn() }));

import { NextRequest } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { GET } from "../[id]/preview/route";

const OWNER = { id: "11111111-1111-4111-8111-111111111111" };

function makeDb(rows: unknown[]) {
  const limit = vi.fn().mockResolvedValue(rows);
  const where = vi.fn().mockReturnValue({ limit });
  const from = vi.fn().mockReturnValue({ where });
  const select = vi.fn().mockReturnValue({ from });
  return { db: { select } };
}

function callGet() {
  return GET(new NextRequest("http://localhost/api/artifacts/x/preview"), {
    params: Promise.resolve({ id: "artifact-1" }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getSessionUser).mockResolvedValue(OWNER as never);
});

describe("GET /api/artifacts/[id]/preview", () => {
  it("returns the stored text of the owner's html artifact", async () => {
    vi.mocked(getDb).mockReturnValue(
      makeDb([
        {
          name: "pagina.html",
          type: "text/html",
          size: 27,
          content: "<!DOCTYPE html><p>oi</p>",
          metadata: { source: "mission_export", format: "html" },
        },
      ]).db as never
    );

    const response = await callGet();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.text).toBe("<!DOCTYPE html><p>oi</p>");
    expect(body.truncated).toBe(false);
  });

  it("refuses base64 binary artifacts as text preview (415)", async () => {
    vi.mocked(getDb).mockReturnValue(
      makeDb([
        {
          name: "planilha.xlsx",
          type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          size: 12,
          content: Buffer.from("PK...").toString("base64"),
          metadata: { source: "mission_export", format: "xlsx", isBinary: true, encoding: "base64" },
        },
      ]).db as never
    );

    const response = await callGet();

    expect(response.status).toBe(415);
  });

  it("another user gets 404, never the content", async () => {
    vi.mocked(getDb).mockReturnValue(makeDb([]).db as never);

    const response = await callGet();
    const body = await response.json();

    expect(response.status).toBe(404);
    expect(JSON.stringify(body)).not.toContain("<!DOCTYPE html>");
  });
});
