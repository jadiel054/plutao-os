import { describe, expect, it } from "vitest";
import { verifyDefinitionOfDone } from "../dod";
import {
  classifyToolEvidence,
  isTrustedToolResultEvidence,
  TRUSTED_EVIDENCE_PRODUCER,
} from "../evidenceTrust";

describe("tool evidence provenance and pending approval", () => {
  it("classifies GATE_PENDING as a decision rather than an executed tool result", () => {
    const type = classifyToolEvidence(true, "GATE_PENDING: aguardando aprovação humana");
    const evidence = {
      type,
      producer: TRUSTED_EVIDENCE_PRODUCER,
      source: "write_gate",
      content: "GATE_PENDING: aguardando aprovação humana",
    };

    expect(type).toBe("decision");
    expect(isTrustedToolResultEvidence(evidence)).toBe(false);

    const result = verifyDefinitionOfDone({
      objective: "Listar repositórios do GitHub",
      definitionOfDone: "repos_list",
      evidence: [evidence],
    });
    expect(result.checks.find((check) => check.id === "has_tool_result")?.passed).toBe(false);
  });

  it("classifies completed executions and failures distinctly", () => {
    expect(classifyToolEvidence(true, "repos_list retornou dados")).toBe("tool_result");
    expect(classifyToolEvidence(false, "erro de autenticação")).toBe("tool_error");
  });
});
