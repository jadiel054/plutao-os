/**
 * F3 do teste de fogo — system.bots.create existe de verdade:
 * executor interno, schema {name, purpose} com name obrigatório,
 * registro continua válido com as 320 ferramentas.
 */
import { describe, expect, it } from "vitest";
import {
  AGENT_TOOL_REGISTRY,
  getAgentTool,
  listExecutableAgentTools,
  validateAgentToolRegistry,
} from "../index";

describe("system.bots.create no registro", () => {
  it("está ligada: existe, executor interno, risco write-gate", () => {
    const tool = getAgentTool("system.bots.create");
    expect(tool).not.toBeNull();
    expect(tool?.state).toBe("existe");
    expect(tool?.executor).toBe("interno");
    expect(tool?.risk).toBe("write-gate");
    expect(listExecutableAgentTools().map((t) => t.name)).toContain("system.bots.create");
  });

  it("inputSchema é {name, purpose} com name obrigatório", () => {
    const tool = getAgentTool("system.bots.create");
    const schema = tool?.inputSchema as {
      properties?: Record<string, unknown>;
      required?: string[];
    };
    expect(Object.keys(schema.properties ?? {})).toEqual(["name", "purpose"]);
    expect(schema.required).toEqual(["name"]);
  });

  it("registro segue com 320 ferramentas e válido", () => {
    expect(AGENT_TOOL_REGISTRY).toHaveLength(320);
    expect(validateAgentToolRegistry()).toEqual([]);
  });
});
