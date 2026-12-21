/**
 * Fronteira de turno pós-stop/superseded (restos pós-Fatia E).
 *
 * Caso: run da Wikipedia parado pelo usuário; o pedido seguinte
 * (simples, outro assunto) era respondido com o contexto da Wikipedia.
 * Três vetores, todos cortados aqui/na rota:
 *  1. histórico do cliente ainda trazia o turno do objetivo parado
 *     (pedido + resposta parcial) como contexto do modelo;
 *  2. a página viva do run parado entrava no system prompt
 *     (liveStateBlock) como "página atual" do turno novo;
 *  3. "continue/vai/seguir..." com assunto novo era classificado como
 *     retomada do checkpoint (ver browserRequest).
 *
 * Regra: turno novo NÃO herda objetivo/contexto de run parado ou
 * substituído. Retomada só com pedido explícito de continuar ou
 * referência explícita ao objetivo — aí o contexto é do usuário.
 */

export type TurnMessage = { role: "user" | "assistant"; content: string };

const STOP_BOUNDARY_PREFIXES = [
  "parei porque você pediu para parar",
  "parei a execução no servidor",
  "parei a tarefa",
  "parei o modelo local aqui",
  "interrompi aqui, mas o servidor não confirmou",
];

export function isStopBoundaryMessage(message: TurnMessage): boolean {
  if (message.role !== "assistant") return false;
  const clean = message.content.trim().toLowerCase();
  return STOP_BOUNDARY_PREFIXES.some((prefix) => clean.startsWith(prefix));
}

function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const GENERIC_TOKENS = new Set([
  "abra", "abrir", "acesse", "acessar", "entre", "entrar", "veja", "ver",
  "navegador", "pagina", "site", "para", "pelo", "pela", "como", "sobre",
  "quero", "preciso", "mostre", "diga", "titulo", "exato", "agora",
  "continue", "continuar", "tarefa", "objetivo", "pedido", "usuario",
]);

function significantTokens(text: string): string[] {
  return normalize(text)
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 5 && !GENERIC_TOKENS.has(token));
}

/** O pedido atual referencia explicitamente o objetivo anterior? */
export function referencesObjective(currentText: string, objective: string): boolean {
  const objectiveTokens = new Set(significantTokens(objective));
  if (objectiveTokens.size === 0) return false;
  const overlap = significantTokens(currentText).filter((t) => objectiveTokens.has(t));
  if (overlap.some((t) => t.length >= 7)) return true;
  return overlap.length >= 2;
}

function sameObjectiveTurn(userContent: string, objective: string): boolean {
  const user = normalize(userContent);
  const goal = normalize(objective);
  if (!user || !goal) return false;
  if (user === goal) return true;
  // Objetivo gravado pode vir truncado (200/500 chars) ou ser a frase
  // do usuário com prefixo do harness: prefixo comum longo basta.
  const shorter = user.length <= goal.length ? user : goal;
  const longer = user.length <= goal.length ? goal : user;
  return shorter.length >= 24 && longer.startsWith(shorter.slice(0, 120));
}

/**
 * Remove o turno do objetivo parado/substituído (pedido + respostas
 * até o próximo pedido do usuário), preservando o resto da conversa.
 * O último pedido do usuário nunca é removido — ele é o turno atual.
 */
export function dropStoppedObjectiveTurn<T extends TurnMessage>(
  history: T[],
  objective: string | null | undefined
): T[] {
  if (!objective?.trim()) return history;
  const lastUserIdx = history.map((m) => m.role).lastIndexOf("user");
  for (let i = history.length - 1; i >= 0; i--) {
    if (i === lastUserIdx) continue;
    if (history[i].role !== "user") continue;
    if (!sameObjectiveTurn(history[i].content, objective)) continue;
    let end = i + 1;
    while (end < history.length && history[end].role !== "user") end++;
    return [...history.slice(0, i), ...history.slice(end)];
  }
  return history;
}

/**
 * Primeiro turno depois da mensagem de parada: contexto anterior à
 * fronteira não entra (só o que veio depois dela). Turnos seguintes
 * voltam ao histórico normal — a fronteira não apaga a conversa.
 */
export function cutHistoryAfterStopBoundary<T extends TurnMessage>(history: T[]): T[] {
  let boundary = -1;
  for (let i = history.length - 1; i >= 0; i--) {
    if (isStopBoundaryMessage(history[i])) {
      boundary = i;
      break;
    }
  }
  if (boundary < 0) return history;
  const after = history.slice(boundary + 1);
  const userTurnsAfter = after.filter((m) => m.role === "user").length;
  return userTurnsAfter <= 1 ? after : history;
}

export type StoppedRunContext = {
  status: string | null | undefined;
  objective?: string | null;
};

export type TurnContextCut<T extends TurnMessage> = {
  history: T[];
  /** Houve corte: a rota também suprime a página viva e nomeia a fronteira. */
  cut: boolean;
};

/**
 * Aplica a fronteira ao histórico que vai ao modelo. `explicitResume`
 * (continue/página atual pedidos pelo usuário) preserva tudo: retomar
 * é decisão dele, não herança silenciosa.
 */
export function applyStoppedRunContextCut<T extends TurnMessage>(
  history: T[],
  run: StoppedRunContext | null | undefined,
  opts: { explicitResume?: boolean; currentText?: string } = {}
): TurnContextCut<T> {
  if (opts.explicitResume || history.length === 0) {
    return { history, cut: false };
  }
  const stoppedOrSuperseded =
    run?.status === "stopped" ||
    run?.status === "superseded" ||
    run?.status === "completed" ||
    run?.status === "failed";
  const currentText =
    opts.currentText ??
    [...history].reverse().find((m) => m.role === "user")?.content ??
    "";
  if (
    stoppedOrSuperseded &&
    run?.objective &&
    referencesObjective(currentText, run.objective)
  ) {
    return { history, cut: false };
  }
  let next = cutHistoryAfterStopBoundary(history);
  if (stoppedOrSuperseded) {
    next = dropStoppedObjectiveTurn(next, run?.objective);
  }
  return { history: next, cut: next.length !== history.length || stoppedOrSuperseded };
}

export const STOPPED_RUN_BOUNDARY_NOTE =
  "FRONTEIRA DE TURNO: uma execução anterior foi parada ou substituída e o objetivo/página dela NÃO fazem parte deste pedido. Responda só ao último pedido do usuário, sem retomar nem mencionar aquela tarefa — só retome se ele pedir explicitamente para continuar.";
