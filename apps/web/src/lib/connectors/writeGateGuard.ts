/**
 * H1 + H9 — Guard único de escrita.
 *
 * Todo executor de conector passa por aqui antes de um efeito colateral real:
 *
 *   1. Registro de capacidades (H9): capacidade não registrada/desabilitada ou
 *      sem controle implementado → recusa imediata (fail-closed).
 *   2. Rate limit de escrita por usuário (janela deslizante em memória).
 *   3. Sem `_gateId` → cria write_gate `pending` e devolve GATE_PENDING
 *      (ou auto-aprova se autonomyMode elevated/full e capability elegível).
 *      Com `_gateId` → valida no servidor (usuário, provider, capability,
 *      status `approved`, hash do payload) e consome atomicamente (single-use).
 *
 * O executor NUNCA decide por conta própria se pode escrever.
 */

import { createWriteGate, consumeGateForWrite, finalizeGateExecution, approveGate } from "./gates";
import { computeGatePayloadHash } from "./gatePayload";
import { evaluateCapability } from "@/lib/capabilities/registry";
import { sanitizeError } from "@/lib/security/sanitize";
import {
  canonicalCapabilityName,
  isAutoApproveCapable,
  loadAutonomyMode,
  isDestructiveCapability,
} from "@/lib/agente/autonomy";
import { hasMissionBatchGrant } from "@/lib/missions/missionApproval";
import { findValidMandateForGuard } from "@/lib/bots/botMandate";

const WRITE_RATE_LIMIT = 20;
const WRITE_WINDOW_MS = 60_000;
const writeBuckets = new Map<string, number[]>();

/** Rate limit de escrita por usuário+provider. */
export function checkWriteRateLimit(
  userId: string,
  provider: string
): { ok: true } | { ok: false; retryAfterSec: number } {
  const key = `${userId}:${provider}`;
  const now = Date.now();
  const recent = (writeBuckets.get(key) ?? []).filter((t) => now - t < WRITE_WINDOW_MS);
  if (recent.length >= WRITE_RATE_LIMIT) {
    const oldest = recent[0] ?? now;
    writeBuckets.set(key, recent);
    return {
      ok: false,
      retryAfterSec: Math.max(1, Math.ceil((WRITE_WINDOW_MS - (now - oldest)) / 1000)),
    };
  }
  recent.push(now);
  writeBuckets.set(key, recent);
  return { ok: true };
}

/** Test-only: limpa buckets de rate limit. */
export function __resetWriteRateLimitForTests() {
  writeBuckets.clear();
}

export type GateFinalize = (outcome: {
  ok: boolean;
  output?: string | null;
  error?: string | null;
}) => Promise<void>;

export type GateGuardResult =
  | { kind: "gate_pending"; gateId: string; output: string }
  | { kind: "approved"; gateId: string; finalize: GateFinalize }
  | { kind: "refused"; error: string; code: string };

export function gatePendingOutput(opts: {
  gateId: string;
  capability: string;
  target: string;
  summary: string;
}): string {
  return [
    "GATE_PENDING",
    `gate_id: ${opts.gateId}`,
    `capability: ${opts.capability}`,
    `target: ${opts.target}`,
    `summary: ${opts.summary}`,
    "Aguardando aprovação humana no chat (Princípio 1). Não execute write sem aprovação.",
  ].join("\n");
}

/**
 * Executa o fluxo de autorização de escrita.
 * Retorna `gate_pending` (nada executado), `approved` (pode executar; chame
 * `finalize` ao terminar) ou `refused` (nada executado).
 */
export async function guardWrite(opts: {
  userId: string;
  provider: string;
  capability: string;
  target: string;
  summary: string;
  payload: Record<string, unknown>;
  contentPreview?: string | null;
  missionId?: string | null;
  executionId?: string | null;
  gateId?: string | null;
  /**
   * Mandato por bot (F4): quando o serviço da capability já validou as
   * constraints de domínio (teto, alvo, elegibilidade), passa bot +
   * mandato aqui. O guard REVALIDA a linha (usuário/bot/capability,
   * não revogada/expirada) antes de auto-aprovar; denylist dura nunca
   * passa por mandato. Sem mandato válido → fluxo normal (card).
   */
  botId?: string | null;
  mandateId?: string | null;
}): Promise<GateGuardResult> {
  const decision = evaluateCapability(opts.provider, opts.capability);
  if (!decision.allowed) {
    return { kind: "refused", code: decision.reason, error: decision.message };
  }
  if (decision.entry.mode !== "write") {
    return {
      kind: "refused",
      code: "NOT_A_WRITE_CAPABILITY",
      error: `Capacidade '${decision.entry.id}' não é de escrita; o guard não deve ser usado para leitura.`,
    };
  }

  const rl = checkWriteRateLimit(opts.userId, opts.provider);
  if (!rl.ok) {
    return {
      kind: "refused",
      code: "RATE_LIMITED",
      error: `Muitas tentativas de escrita em ${opts.provider}. Tente novamente em ~${rl.retryAfterSec}s.`,
    };
  }

  if (!opts.gateId) {
    try {
      const gate = await createWriteGate({
        userId: opts.userId,
        missionId: opts.missionId ?? null,
        executionId: opts.executionId ?? null,
        provider: opts.provider,
        capability: opts.capability,
        target: opts.target,
        summary: opts.summary,
        payload: opts.payload,
        contentPreview: opts.contentPreview ?? null,
      });

      const autonomyMode = await loadAutonomyMode(opts.userId);
      // Aprovação única em lote: com o plano da missão autorizado, escritas
      // não destrutivas executam sem novas interrupções (auditoria mantida).
      const missionGranted =
        !!opts.missionId &&
        !isDestructiveCapability(opts.capability, opts.provider) &&
        (await hasMissionBatchGrant(opts.missionId, opts.userId));
      // Mandato por bot: revalida a linha aqui (não confia no chamador).
      // Destrutivo/denylist nunca auto-aprova, nem com mandato.
      const mandateGranted =
        !!opts.botId &&
        !!opts.mandateId &&
        !isDestructiveCapability(opts.capability, opts.provider) &&
        (await findValidMandateForGuard({
          userId: opts.userId,
          botId: opts.botId,
          capability: canonicalCapabilityName(opts.provider, opts.capability),
          mandateId: opts.mandateId,
        })) !== null;
      if (
        isAutoApproveCapable(opts.capability, autonomyMode, opts.provider) ||
        missionGranted ||
        mandateGranted
      ) {
        const approved = await approveGate(gate.id, opts.userId);
        if (approved) {
          const payloadHash = computeGatePayloadHash(opts.provider, opts.capability, opts.payload);
          const claim = await consumeGateForWrite({
            gateId: gate.id,
            userId: opts.userId,
            provider: opts.provider,
            capability: opts.capability,
            payloadHash,
          });
          if (claim.ok) {
            return {
              kind: "approved",
              gateId: gate.id,
              finalize: async (outcome) => {
                try {
                  await finalizeGateExecution(gate.id, opts.userId, outcome);
                } catch (e) {
                  console.error("[guardWrite auto-approve finalize error]", {
                    gateId: gate.id,
                    mode: autonomyMode,
                    error: sanitizeError(e),
                  });
                }
              },
            };
          }
        }
      }

      return {
        kind: "gate_pending",
        gateId: gate.id,
        output: gatePendingOutput({
          gateId: gate.id,
          capability: opts.capability,
          target: opts.target,
          summary: opts.summary,
        }),
      };
    } catch (e) {
      console.error("[guardWrite createWriteGate error]", {
        provider: opts.provider,
        capability: opts.capability,
        error: sanitizeError(e),
      });
      return {
        kind: "refused",
        code: "GATE_CREATE_FAILED",
        error: `Não consegui iniciar a operação ${opts.capability}: ${sanitizeError(e, "falha ao criar write_gate")}`,
      };
    }
  }

  const payloadHash = computeGatePayloadHash(opts.provider, opts.capability, opts.payload);
  const claim = await consumeGateForWrite({
    gateId: opts.gateId,
    userId: opts.userId,
    provider: opts.provider,
    capability: opts.capability,
    payloadHash,
  });
  if (!claim.ok) {
    return { kind: "refused", code: claim.code, error: claim.error };
  }

  const gateId = claim.gate.id;
  return {
    kind: "approved",
    gateId,
    finalize: async (outcome) => {
      try {
        await finalizeGateExecution(gateId, opts.userId, outcome);
      } catch (e) {
        console.error("[guardWrite finalize error]", { gateId, error: sanitizeError(e) });
      }
    },
  };
}
