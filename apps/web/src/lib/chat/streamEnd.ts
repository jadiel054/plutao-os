/**
 * Fim de stream SSE (Fatia D): EOF sem evento `done` NÃO é sempre
 * erro. Bateria C: "Conexão de streaming interrompida" aparecia
 * depois de resposta boa (Wikipedia/tools concluídas) — erro falso
 * após sucesso, e a fila se perdia junto.
 *
 * Regra: conteúdo ou ferramenta concluída recebidos = turno
 * entregue (a confirmação final se perdeu, a resposta não).
 * Nada recebido = interrupção nomeada com recuperação.
 *
 * Fatia E: `done` com texto vazio (sem delta e sem full) também
 * NÃO é sucesso silencioso — é interrupção nomeada, mesmo que uma
 * ferramenta tenha concluído: sem resposta, não há turno entregue.
 */
import { EMPTY_DONE_NAMED_MESSAGE } from "./emptyAnswer";

export type StreamEndInput = {
  receivedDone: boolean;
  receivedError: boolean;
  /** Texto do assistente já recebido (content_delta/done.full). */
  contentLength: number;
  /** Alguma ferramenta concluiu com sucesso neste turno. */
  toolSucceeded: boolean;
  /** Algum passo de raciocínio/ferramenta foi exibido. */
  sawStep: boolean;
};

export type StreamEndDecision =
  | { kind: "completed" }
  | { kind: "delivered_without_confirmation"; message: string }
  | { kind: "interrupted"; message: string }
  | { kind: "empty_done"; message: string };

export function decideStreamEnd(input: StreamEndInput): StreamEndDecision {
  // Erro já nomeado no stream manda: mesmo se um `done` vazio também
  // chegou (terminal duplicado), nada de segundo aviso/toast.
  if (input.receivedError) return { kind: "completed" };
  if (input.receivedDone) {
    if (input.contentLength > 0) return { kind: "completed" };
    return { kind: "empty_done", message: EMPTY_DONE_NAMED_MESSAGE };
  }
  if (input.contentLength > 0 || input.toolSucceeded) {
    return {
      kind: "delivered_without_confirmation",
      message:
        "A resposta chegou, mas a confirmação final da conexão se perdeu — confira acima; se faltar algo, peça para continuar.",
    };
  }
  return {
    kind: "interrupted",
    message: input.sawStep
      ? "A conexão encerrou no meio da execução, antes da resposta — sua mensagem ficou na conversa; peça para continuar que eu retomo a tarefa."
      : "A conexão encerrou antes da resposta começar — sua mensagem ficou na conversa; tente de novo ou peça para continuar.",
  };
}
