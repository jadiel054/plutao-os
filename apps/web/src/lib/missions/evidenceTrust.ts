export const TRUSTED_EVIDENCE_PRODUCER = "runtime_executor";

export type ToolEvidenceType = "tool_result" | "tool_error" | "decision";

/** Gate pendente é uma decisão de autorização, não prova de efeito executado. */
export function classifyToolEvidence(ok: boolean, output?: unknown): ToolEvidenceType {
  if (ok && typeof output === "string" && output.includes("GATE_PENDING")) {
    return "decision";
  }
  return ok ? "tool_result" : "tool_error";
}

export function isTrustedToolResultEvidence(evidence: {
  type?: unknown;
  producer?: unknown;
}): boolean {
  return evidence.type === "tool_result" && evidence.producer === TRUSTED_EVIDENCE_PRODUCER;
}
