/**
 * Derivacao do estado de atividade do agente a partir de eventos REAIS
 * de tool calls, do fluxo de streaming e do passo de raciocinio corrente.
 * Nenhuma simulacao: os estados espelham exatamente o runtime existente
 * do chat.
 *
 * Regras de honestidade:
 * - "Verificando memória" só aparece quando o próprio modelo declara isso
 *   no passo de raciocínio corrente (texto real do evento reasoning_step)
 *   ou quando uma tool call de memória está em execução;
 * - "Lendo arquivos" só quando a tool call em execução é de leitura
 *   (tree, repo_get, code_search, leitura de tabela, etc.);
 * - sem dado real, o fallback é o genérico "Trabalhando…".
 */
export type ActivityToolStatus =
  | "executing" | "ok" | "error" | "GATE_PENDING"
  | "approved" | "executed" | "rejected" | "failed";

export type ActivityToolCall = {
  provider: string;
  status: ActivityToolStatus;
  capability?: string;
};

export type AgentActivity = {
  label: string;
  tone: string;
  detail?: string;
};

/** Rótulo da tool call em execução, pela capability real (sem inventar). */
function executingLabel(capability?: string): string {
  const cap = (capability ?? "").toLowerCase();
  if (!cap) return "Executando ferramentas";
  if (cap.includes("memory") || cap.includes("memoria")) return "Verificando memória";
  if (
    cap.includes("read") ||
    cap.includes("tree") ||
    cap.includes("repo_get") ||
    cap.includes("code_search") ||
    cap.includes("issues_get") ||
    cap.includes("prs_get") ||
    cap.includes("table_read") ||
    cap.includes("files")
  ) {
    return "Lendo arquivos";
  }
  if (cap.includes("search")) return "Buscando";
  if (cap.includes("deploy") || cap.includes("pages_deploy")) return "Publicando";
  return "Executando ferramentas";
}

/** Texto do passo de raciocínio corrente, se for um passo real do modelo. */
function reasoningLabel(text?: string): string | null {
  const clean = (text ?? "").trim().replace(/\s+/g, " ");
  if (!clean) return null;
  // O modelo escreve o passo como frase ("Verificando memória…"); exibe
  // como está, truncado, sem acrescentar informação.
  return clean.length > 80 ? `${clean.slice(0, 77).trimEnd()}…` : clean;
}

export function deriveAgentActivity(
  toolCalls: ActivityToolCall[],
  isStreaming: boolean,
  hasContent: boolean,
  latestReasoningText?: string,
): AgentActivity | null {
  const gate = toolCalls.find((t) => t.status === "GATE_PENDING");
  if (gate) {
    return { label: "Aguardando autorização", tone: "bg-amber-400", detail: gate.provider };
  }

  const executing = toolCalls.find((t) => t.status === "executing" || t.status === "approved");
  if (executing) {
    return {
      label: executingLabel(executing.capability),
      tone: "bg-amber-400 animate-pulse",
      detail: executing.provider,
    };
  }

  const failed = toolCalls.find((t) => t.status === "error" || t.status === "failed");
  if (failed) {
    return { label: "Falhou", tone: "bg-rose-400", detail: failed.provider };
  }

  if (isStreaming) {
    // Passo de raciocínio corrente do modelo (ex.: "Verificando memória…"):
    // é o que o agente declarou estar fazendo — dado real, não simulado.
    const reasoning = reasoningLabel(latestReasoningText);
    if (reasoning && !hasContent) {
      return { label: reasoning, tone: "bg-[var(--selo)] animate-pulse" };
    }
    return hasContent
      ? { label: "Gerando resposta", tone: "bg-[var(--selo)] animate-pulse" }
      : { label: "Trabalhando…", tone: "bg-[var(--selo)] animate-pulse" };
  }

  if (toolCalls.length > 0 && hasContent) {
    return { label: "Concluído", tone: "bg-emerald-400" };
  }

  return null;
}
