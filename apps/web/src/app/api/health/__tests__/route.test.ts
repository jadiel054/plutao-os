import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@plutao/db", () => ({
  checkDatabaseConnection: vi.fn(async () => ({ latencyMs: 1 })),
}));

import { GET } from "@/app/api/health/route";

describe("GET /api/health sem DATABASE_URL", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("produção sem banco é 503 (sem verde enganoso)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DATABASE_URL", "");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const res = await GET();
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.database.skipped).toBe(true);
  });

  it("fora de produção sem banco segue skipped 200 (dev local)", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DATABASE_URL", "");
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.database.skipped).toBe(true);
  });
});
