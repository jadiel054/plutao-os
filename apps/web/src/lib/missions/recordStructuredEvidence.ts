/**
 * Produtor da evidência ESTRUTURADA do ciclo de autoevolução (item 2):
 * grava `{tipo, resultado, runId, commit?, objetivo?, falhasPendentes?}` no
 * jsonb `missions.evidence`, ao lado do schema legado do runtime
 * (`{id, type, status, content, ...}` em ownership.ts — os dois formatos
 * convivem; cada validador filtra o seu: isEvidenceItem/parseEvidence).
 *
 * Ponto de gravação REAL: `runAutonomousMissionServer` registra o resultado
 * da verificação da missão (DoD em VERIFYING e falha de execução) —
 * lib/cockpit/runAutonomousMissionServer.ts. Tipos `tests`/`ci`/`build`
 * comprovam validação (evaluateEvidence em cycle.ts); outros tipos ficam
 * registrados mas NÃO validam.
 */

import { and, eq } from "drizzle-orm";
import { missions } from "@plutao/db";
import { getDb } from "@/lib/db";
import { sanitizeError } from "@/lib/security/sanitize";

export type StructuredEvidenceItem = {
  /** Natureza REAL da verificação: "tests", "ci", "build", "dod", "mission-run"… */
  tipo: string;
  resultado: "passed" | "failed";
  runId?: string;
  commit?: string;
  objetivo?: string;
  falhasPendentes?: number;
};

export async function recordStructuredEvidence(
  userId: string,
  missionId: string,
  item: StructuredEvidenceItem
): Promise<boolean> {
  if (!userId || !missionId || !item?.tipo || (item.resultado !== "passed" && item.resultado !== "failed")) {
    return false;
  }
  try {
    const db = getDb();
    const rows = await db
      .select({ evidence: missions.evidence })
      .from(missions)
      .where(and(eq(missions.id, missionId), eq(missions.userId, userId)))
      .limit(1);
    if (!rows[0]) return false;
    const prev = Array.isArray(rows[0].evidence) ? (rows[0].evidence as unknown[]) : [];
    await db
      .update(missions)
      .set({ evidence: [...prev, item], updatedAt: new Date() })
      .where(and(eq(missions.id, missionId), eq(missions.userId, userId)));
    return true;
  } catch (err) {
    console.error("[recordStructuredEvidence]", sanitizeError(err, "RECORD_STRUCTURED_EVIDENCE_FAILED"));
    return false;
  }
}
