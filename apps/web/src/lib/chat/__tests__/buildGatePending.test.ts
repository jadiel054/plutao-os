import { describe, expect, it } from "vitest";
import { extractDeployUrl, parseGatePending } from "@/lib/chat/buildRunner";

describe("F1 gate pendente e URL", () => {
  it("parseia GATE_PENDING com gate e capability", () => {
    expect(parseGatePending("GATE_PENDING\ngate_id: g1\ncapability: repo_create\ntarget: x"))
      .toEqual({ gateId: "g1", capability: "repo_create" });
    expect(parseGatePending("ok")).toBeNull();
  });
  it("extrai última URL de deploy do contexto", () => {
    expect(extractDeployUrl([
      { role: "user", content: "url: https://a.vercel.app" },
      { role: "user", content: "url: https://b.vercel.app pronto" },
    ])).toBe("https://b.vercel.app");
    expect(extractDeployUrl([{ role: "user", content: "sem url" }])).toBeNull();
  });
});
