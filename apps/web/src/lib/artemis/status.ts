/**
 * Estado honesto dos executores (fatias E1+E2 do estudo ARTEMIS,
 * 2026-12-14): a tela responde, sem expor segredo, por que cada
 * executor roda ou não roda hoje. Só presença/ausência de configuração
 * e horários de atividade — nunca valor de variável de ambiente.
 */
import type { AutomationExecutor } from "./types";

export const EXECUTOR_LABELS: Record<AutomationExecutor, string> = {
  artemis: "ARTEMIS",
  maestro: "Maestro",
  appium: "Appium",
  playwright: "Playwright",
  androidworld: "AndroidWorld",
};

export const TASK_STATUS_LABELS: Record<string, string> = {
  pending: "Pendente",
  running: "Rodando",
  done: "Concluída",
  failed: "Falhou",
  timeout: "Expirou",
  cancelled: "Cancelada",
};

export function taskStatusLabel(status: string): string {
  return TASK_STATUS_LABELS[status] ?? status;
}

export type ExecutorConfigPiece = {
  /** Nome da peça em pt-BR (nunca o valor). */
  label: string;
  present: boolean;
  /** O que fazer quando falta. */
  hint: string;
};

export type ExecutorStatus = {
  id: AutomationExecutor;
  label: string;
  /** Configuração completa para disparar. */
  available: boolean;
  /** Pode ser criado pela tela (androidworld aguarda gate — E3). */
  creatable: boolean;
  pieces: ExecutorConfigPiece[];
  /** Motivo nomeado quando indisponível/não criável; null quando pronto. */
  reason: string | null;
};

export type ExecutorsHealth = {
  /** Último dispatch que localizou run no GitHub (ISO) ou null. */
  lastDispatchAt: string | null;
  /** Última atividade registrada numa execução (ISO) ou null. */
  lastActivityAt: string | null;
  /** Execuções pendentes/rodando agora. */
  activeCount: number;
};

type EnvLike = Record<string, string | undefined>;

function present(env: EnvLike, name: string): boolean {
  return Boolean(env[name]?.trim());
}

function flagOn(env: EnvLike, name: string): boolean {
  return env[name]?.trim().toLowerCase() === "true";
}

function automationOn(env: EnvLike): boolean {
  return env.AUTOMATION_ENABLED?.trim().toLowerCase() !== "false";
}

function finish(
  id: AutomationExecutor,
  pieces: ExecutorConfigPiece[],
  creatableWhenAvailable = true,
  unavailableReason?: string,
): ExecutorStatus {
  const missing = pieces.filter((piece) => !piece.present);
  const available = missing.length === 0;
  return {
    id,
    label: EXECUTOR_LABELS[id],
    available,
    creatable: available && creatableWhenAvailable,
    pieces,
    reason: available
      ? creatableWhenAvailable
        ? null
        : (unavailableReason ?? null)
      : `Falta: ${missing.map((piece) => piece.label).join(", ")}.`,
  };
}

/**
 * Monta o status de cada executor a partir do ambiente do servidor.
 * Recebe o env como parâmetro para ser testável e nunca devolve valor:
 * só `present: boolean` por peça.
 */
export function buildExecutorsStatus(env: EnvLike): ExecutorStatus[] {
  const pat: ExecutorConfigPiece = {
    label: "token de disparo do GitHub Actions",
    present: present(env, "ARTEMIS_GH_PAT"),
    hint: "Criar o token fine-grained e guardar como variável no servidor (nunca colar na tela).",
  };
  const device: ExecutorConfigPiece = {
    label: "aparelho Android declarado",
    present: present(env, "ARTEMIS_DEFAULT_DEVICE"),
    hint: "Declarar o aparelho dedicado (nome na rede privada) na configuração do servidor.",
  };
  const automationFlag: ExecutorConfigPiece = {
    label: "automação ligada",
    present: automationOn(env),
    hint: "A automação foi desligada na configuração do servidor.",
  };

  return [
    finish("artemis", [
      {
        label: "ARTEMIS ligado",
        present: flagOn(env, "ARTEMIS_ENABLED"),
        hint: "Ligar só com aparelho Android dedicado sempre online — sem isso ele não tem onde executar.",
      },
      pat,
      device,
    ]),
    finish("maestro", [automationFlag, pat, device]),
    finish("appium", [automationFlag, pat, device]),
    finish("playwright", [automationFlag, pat]),
    finish(
      "androidworld",
      [automationFlag, pat],
      false,
      "Benchmark consome API paga e ainda roda sem card de aprovação — criação pela tela só depois da trava da fatia E3.",
    ),
  ];
}

/** Saúde derivada das execuções recentes (sem inventar poll que não existe). */
export function buildExecutorsHealth(
  tasks: Array<{ status: string; githubRunId: string | null; createdAt: string; updatedAt: string }>,
): ExecutorsHealth {
  const dispatched = tasks.filter((task) => task.githubRunId);
  const byCreated = [...dispatched].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const byUpdated = [...tasks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return {
    lastDispatchAt: byCreated[0]?.createdAt ?? null,
    lastActivityAt: byUpdated[0]?.updatedAt ?? null,
    activeCount: tasks.filter((task) => task.status === "pending" || task.status === "running").length,
  };
}
