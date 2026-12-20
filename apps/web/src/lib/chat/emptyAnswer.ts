/**
 * Saída vazia do modelo (só <raciocinio>, sem <resposta>) NÃO é
 * resposta: a fila processava e a conversa recebia "Não consegui
 * gerar uma resposta agora" como se fosse o turno (bateria
 * 2026-12-19). Regra: um retry direto pedindo só a resposta final;
 * persistindo vazio, falha nomeada com recuperação. Puras aqui.
 */
export function stripReasoningTags(raw: string): string {
  return raw
    .replace(/<raciocinio>[\s\S]*?<\/raciocinio>/gi, "")
    .replace(/<resposta>([\s\S]*?)<\/resposta>/gi, "$1")
    .replace(/<\/?raciocinio>/gi, "")
    .replace(/<\/?resposta>/gi, "")
    .trim();
}

export const EMPTY_ANSWER_RETRY_INSTRUCTION =
  "Sua saída anterior veio vazia (só raciocínio, sem resposta). Responda agora diretamente ao último pedido do usuário, com o contexto da conversa e das ferramentas já executadas, sem repetir raciocínio e sem prometer ação que não executou.";

export const EMPTY_ANSWER_NAMED_FAILURE =
  "O modelo devolveu saída vazia duas vezes neste turno — não vou fingir uma resposta. Seu pedido e o contexto ficaram na conversa: me peça para continuar que eu retomo daqui, ou troque o modelo no seletor e reenvie.";
