/**
 * Histórico de aprovações (Telegram Dictator, fatia aprovações).
 *
 * A decisão já era gravada (write_gates.decision/decided_at/status e
 * gates.status/resolved_at), mas sumia da tela ao resolver: o dono não
 * tinha como auditar o que aprovou, rejeitou, expirou ou executou.
 * Este módulo é a projeção pura desse histórico — sem payload, sem
 * resultado bruto, sem segredo; só o que o card já mostrava e o desfecho.
 */

export type ApprovalHistoryItem = {
  id: string;
  type: "write" | "run";
  /** Rótulo humano do desfecho, pt-BR, sem termo interno. */
  outcome: string;
  /** O que foi pedido, em linguagem da tela. */
  title: string;
  /** Contexto curto (provedor/plataforma), quando conhecido. */
  context: string | null;
  /** Quando a decisão/desfecho aconteceu (ISO). */
  decidedAt: string;
  /** Erro já sanitizado na escrita, quando houve falha. */
  error: string | null;
};

export type DecidedWriteGate = {
  id: string;
  provider: string;
  summary: string;
  status: string;
  decision: string | null;
  error: string | null;
  decidedAt: Date | string | null;
  executedAt: Date | string | null;
  updatedAt: Date | string;
};

export type DecidedRunGate = {
  id: string;
  kind: string;
  platform: string | null;
  status: string;
  objective: string;
  resolvedAt: Date | string | null;
  updatedAt: Date | string;
};

function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Desfecho humano de um gate de escrita já fora de `pending`. */
export function writeGateOutcome(status: string, decision: string | null): string {
  if (status === "executed") return "Aprovado e executado";
  if (status === "executing") return "Aprovado, executando";
  if (status === "approved") return "Aprovado, aguardando execução";
  if (status === "rejected" || decision === "rejected") return "Rejeitado por você";
  if (status === "failed") return "Não executado";
  return "Encerrado";
}

/** Desfecho humano de uma espera do run já fora de `pending`. */
export function runGateOutcome(status: string): string {
  if (status === "resolved") return "Confirmado por você";
  if (status === "cancelled") return "Cancelado";
  if (status === "expired") return "Expirou sem confirmação";
  return "Encerrado";
}

export function runGateTitle(kind: string, platform: string | null): string {
  const where = platform ? ` em ${platform}` : "";
  if (kind === "login_password" || kind === "login_code" || kind === "manual_login") {
    return `Login${where}`;
  }
  if (kind === "approval") return `Aprovação${where}`;
  if (kind === "challenge") return `Verificação${where}`;
  return `Confirmação${where}`;
}

/**
 * Une escrita e espera numa fila única de auditoria, desfecho mais
 * recente primeiro. Pendente nunca entra (histórico é só decisão tomada);
 * linha sem data de desfecho cai para updatedAt, nunca some.
 */
export function buildApprovalHistory(
  writeGates: DecidedWriteGate[],
  runGates: DecidedRunGate[],
  limit = 30
): ApprovalHistoryItem[] {
  const items: ApprovalHistoryItem[] = [
    ...writeGates
      .filter((g) => g.status !== "pending")
      .map((g): ApprovalHistoryItem => ({
        id: g.id,
        type: "write",
        outcome: writeGateOutcome(g.status, g.decision),
        title: g.summary,
        context: g.provider || null,
        decidedAt: iso(g.executedAt) ?? iso(g.decidedAt) ?? iso(g.updatedAt) ?? new Date(0).toISOString(),
        error: g.status === "failed" ? g.error : null,
      })),
    ...runGates
      .filter((g) => g.status !== "pending")
      .map((g): ApprovalHistoryItem => ({
        id: g.id,
        type: "run",
        outcome: runGateOutcome(g.status),
        title: runGateTitle(g.kind, g.platform),
        context: g.objective || null,
        decidedAt: iso(g.resolvedAt) ?? iso(g.updatedAt) ?? new Date(0).toISOString(),
        error: null,
      })),
  ];
  return items
    .sort((a, b) => Date.parse(b.decidedAt) - Date.parse(a.decidedAt))
    .slice(0, Math.max(0, limit));
}
