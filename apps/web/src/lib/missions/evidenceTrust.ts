export const TRUSTED_EVIDENCE_PRODUCER = "runtime_executor";

export function isTrustedToolResultEvidence(evidence: {
  type?: unknown;
  producer?: unknown;
}): boolean {
  return evidence.type === "tool_result" && evidence.producer === TRUSTED_EVIDENCE_PRODUCER;
}
