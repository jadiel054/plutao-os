/**
 * Visão de missão para o Cockpit (UX fatia 4): estado em pt-BR, tom por
 * token da paleta ativa e o que precisa de atenção do Jadiel. Puro e
 * testável — a página só renderiza.
 */

export type MissionTone = "success" | "danger" | "warning" | "running" | "neutral";

const TERMINAL = new Set(["COMPLETED", "FAILED", "CANCELLED", "INCONCLUSIVE"]);
const ATTENTION = new Set(["WAITING_APPROVAL", "WAITING", "FAILED", "INCONCLUSIVE"]);
const RUNNING = new Set(["RUNNING", "EXECUTING", "IN_PROGRESS"]);

const LABELS: Record<string, string> = {
  CREATED: "Criada",
  PENDING: "Na fila",
  QUEUED: "Na fila",
  RUNNING: "Rodando",
  EXECUTING: "Rodando",
  IN_PROGRESS: "Rodando",
  WAITING: "Esperando você",
  WAITING_APPROVAL: "Esperando aprovação",
  COMPLETED: "Concluída",
  SUCCEEDED: "Concluída",
  PASSED: "Aprovada",
  FAILED: "Falhou",
  CANCELLED: "Cancelada",
  EXPIRED: "Expirou",
  INCONCLUSIVE: "Inconclusiva",
};

export function missionStatusLabel(status: string): string {
  return LABELS[status.toUpperCase()] ?? status;
}

export function missionTone(status: string): MissionTone {
  const value = status.toUpperCase();
  if (["COMPLETED", "SUCCEEDED", "PASSED"].includes(value)) return "success";
  if (["FAILED", "CANCELLED", "EXPIRED"].includes(value)) return "danger";
  if (ATTENTION.has(value)) return "warning";
  if (RUNNING.has(value)) return "running";
  return "neutral";
}

/** Classes do chip de estado — só tokens, a paleta troca tudo junto. */
export function missionToneClass(status: string): string {
  switch (missionTone(status)) {
    case "success":
      return "text-[var(--success)] border-[var(--success)]/40 bg-[var(--success)]/10";
    case "danger":
      return "text-[var(--danger)] border-[var(--danger)]/40 bg-[var(--danger)]/10";
    case "warning":
      return "text-[var(--warning)] border-[var(--warning)]/50 bg-[var(--warning)]/10";
    case "running":
      return "text-[var(--accent)] border-[var(--accent)]/40 bg-[var(--accent)]/10";
    default:
      return "text-[var(--text-secondary)] border-[var(--border)] bg-[var(--surface)]";
  }
}

export function isTerminalMission(status: string): boolean {
  return TERMINAL.has(status.toUpperCase());
}

export function missionNeedsAttention(status: string): boolean {
  return ATTENTION.has(status.toUpperCase());
}

export function canRunMission(status: string): boolean {
  return !TERMINAL.has(status.toUpperCase());
}

export function canCancelMission(status: string): boolean {
  return !TERMINAL.has(status.toUpperCase());
}

export type MissionCounts = {
  total: number;
  running: number;
  attention: number;
  completed: number;
};

export function countMissions(missions: Array<{ status: string }>): MissionCounts {
  return {
    total: missions.length,
    running: missions.filter((m) => RUNNING.has(m.status.toUpperCase())).length,
    attention: missions.filter((m) => missionNeedsAttention(m.status)).length,
    completed: missions.filter((m) =>
      ["COMPLETED", "SUCCEEDED"].includes(m.status.toUpperCase()),
    ).length,
  };
}
