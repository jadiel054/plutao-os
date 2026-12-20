/**
 * Fase 3 — cliente do computador para o browser. Nunca conhece segredos:
 * só fala com as rotas autenticadas do Plutão.
 */
export type ComputerInputPayload =
  | { kind: "mouse"; type: "move" | "down" | "up" | "click"; x: number; y: number; button?: "left" | "right" | "middle"; clickCount?: number }
  | { kind: "key"; type: "press" | "down" | "up"; text: string; modifiers?: number }
  | { kind: "scroll"; x: number; y: number; deltaX: number; deltaY: number }
  | { kind: "navigate"; url: string };

export type ComputerInputResult = {
  ok: boolean;
  /** URL/título reais da página depois da ação, quando o servidor sabe. */
  pageUrl: string | null;
  pageTitle: string | null;
  message: string | null;
};

// Fila serial por conversa: teclas/cliques rápidos não concorrem no
// servidor (ACTION_INFLIGHT recusava e só a 1ª letra chegava).
const inputQueues = new Map<string, Promise<unknown>>();

export function sendComputerInputDetailed(
  conversationId: string,
  action: ComputerInputPayload
): Promise<ComputerInputResult> {
  if (action.kind === "mouse" && action.type === "move") {
    return sendComputerInputNow(conversationId, action);
  }
  const previous = inputQueues.get(conversationId) ?? Promise.resolve();
  const next = previous.then(
    () => sendComputerInputNow(conversationId, action),
    () => sendComputerInputNow(conversationId, action)
  );
  inputQueues.set(conversationId, next);
  return next;
}

async function sendComputerInputNow(
  conversationId: string,
  action: ComputerInputPayload
): Promise<ComputerInputResult> {
  try {
    // Teto no cliente: sem ele, uma navegação pendurada no servidor
    // travava os controles da tela por minutos (teste da #303: >185s).
    const res = await fetch(
      `/api/computer/${encodeURIComponent(conversationId)}/session/input`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action),
        signal: AbortSignal.timeout(action.kind === "navigate" ? 32_000 : 15_000),
      }
    );
    const data = (await res.json().catch(() => ({}))) as {
      pageUrl?: string | null;
      pageTitle?: string | null;
      message?: string;
    };
    return {
      ok: res.ok,
      pageUrl: data.pageUrl ?? null,
      pageTitle: data.pageTitle ?? null,
      message: data.message ?? null,
    };
  } catch (error) {
    const timedOut =
      error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return {
      ok: false,
      pageUrl: null,
      pageTitle: null,
      message: timedOut
        ? "O navegador não confirmou a ação a tempo — ela pode ter acontecido; confira a tela antes de repetir."
        : "A conexão caiu ao enviar a ação — confira a tela e tente de novo.",
    };
  }
}

export async function sendComputerInput(
  conversationId: string,
  action: ComputerInputPayload
): Promise<boolean> {
  return (await sendComputerInputDetailed(conversationId, action)).ok;
}
