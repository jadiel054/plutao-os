import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ user: { id: "u-1", email: "u@example.com" }, rate: { ok: true as const } }));
vi.mock("@/lib/auth/session", () => ({ getSessionUser: vi.fn(async () => mocks.user) }));
vi.mock("@/lib/mcp/audit", () => ({ checkMcpRateLimit: vi.fn(async () => mocks.rate) }));

import { POST } from "../route";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  mocks.user = { id: "u-1", email: "u@example.com" };
  mocks.rate = { ok: true };
});

describe("POST /api/nix/live/session", () => {
  it("fails closed when no Realtime server key is configured", async () => {
    vi.stubEnv("NIX_REALTIME_API_KEY", "");
    vi.stubEnv("OPENAI_API_KEY", "");
    const response = await POST(new Request("https://plutao.example/api/nix/live/session", { method: "POST" }));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "NIX_LIVE_NOT_CONFIGURED" });
  });

  it("returns only an ephemeral client secret and requests a restricted Realtime session", async () => {
    vi.stubEnv("OPENAI_API_KEY", "server-secret-never-returned");
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      client_secret: { value: "ek_ephemeral_only", expires_at: 12345 },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const response = await POST(new Request("https://plutao.example/api/nix/live/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ page: "/chat", visualContext: "texto privado da página" }),
    }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ clientSecret: "ek_ephemeral_only", model: "gpt-realtime" });
    expect(JSON.stringify(body)).not.toContain("server-secret-never-returned");
    const requestBody = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(requestBody.session.audio.input.turn_detection).toMatchObject({ type: "server_vad", interrupt_response: true });
    expect(requestBody.session.tools[0].name).toBe("delegate_mission");
    expect(requestBody.session.instructions).toContain("/chat");
    expect(requestBody.session.instructions).not.toContain("texto privado da página");
  });

  it("requires a signed-in user", async () => {
    mocks.user = null as never;
    const response = await POST(new Request("https://plutao.example/api/nix/live/session", { method: "POST" }));
    expect(response.status).toBe(401);
  });
});
