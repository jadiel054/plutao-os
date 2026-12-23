"use client";

import { useState } from "react";
import { providerDisplayName } from "@/lib/chat/toolLogos";
import { groupConsecutiveByProvider } from "@/lib/chat/toolGroups";
import { extractResultLinks } from "@/lib/chat/resultLinks";
import { humanizeActivityText, humanizeToolName } from "@/lib/chat/humanizeActivity";
import { sanitizeAssistantHistoryContent } from "@/lib/chat/historySanitize";
import { ToolLogo } from "./ToolLogos";

export type ToolCallItem = {
  id: string;
  provider: string;
  capability: string;
  status: "executing" | "ok" | "error" | "GATE_PENDING" | "approved" | "executed" | "rejected" | "failed";
  summaryInput?: string;
  summaryOutput?: string;
  fullInput?: unknown;
  fullOutput?: unknown;
  durationMs?: number;
  gateId?: string;
};

type ActionCardsProps = {
  toolCalls: ToolCallItem[];
};

/**
 * Detalhe expansível da operação: payload de tool NUNCA vira JSON na
 * tela (nem dump model/org/organization/modelId/orgId/providerId).
 * Evidência legível vira prosa; dump sem prosa volta vazio e o resumo
 * da operação (summaryInput/summaryOutput) é quem aparece.
 */
export function formatPayload(value: unknown): string {
  if (value === undefined || value === null) return "";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (!text) return "";
  const out = sanitizeAssistantHistoryContent(text);
  // Sobrou cara de JSON (objeto/array cru): não é texto de tela.
  if (/^\s*[[{]/.test(out) || /\{\s*"/.test(out)) return "";
  if (out.startsWith("Registrei o resultado da ação")) return "";
  return out;
}

function humanOperation(provider: string, capability: string): string {
  const cleanCap = (typeof capability === "string" ? capability : "").replace(/^(github|vercel)\./, "");
  const map: Record<string, string> = {
    repo_get: "Obter repositório",
    repos_list: "Listar repositórios",
    tree: "Árvore de arquivos",
    code_search: "Buscar no código",
    issues_list: "Listar issues",
    issues_get: "Obter issue",
    pulls_list: "Listar pull requests",
    prs_list: "Listar pull requests",
    prs_get: "Obter pull request",
    prs_create: "Criar pull request",
    branches_list: "Listar branches",
    branches_create: "Criar branch",
    push_files: "Enviar arquivos",
    files_write: "Enviar arquivos",
    repo_create: "Criar repositório",
    actions_list: "Listar actions",
  };

  return map[cleanCap] ?? humanizeToolName(cleanCap || "operação");
}

function statusLabel(status: ToolCallItem["status"]): string {
  switch (status) {
    case "executing": return "Executando";
    case "approved": return "Aprovado, executando…";
    case "GATE_PENDING": return "Aprovação necessária";
    case "ok":
    case "executed": return "Concluído";
    case "rejected": return "Recusado";
    default: return "Erro";
  }
}

function statusDotClass(status: ToolCallItem["status"]): string {
  if (status === "executing" || status === "approved") return "bg-amber-400 animate-pulse";
  if (status === "GATE_PENDING") return "bg-amber-400";
  if (status === "ok" || status === "executed") return "bg-emerald-400";
  if (status === "rejected") return "bg-zinc-400";
  return "bg-rose-400";
}

function statusTextClass(status: ToolCallItem["status"]): string {
  if (status === "executing" || status === "approved" || status === "GATE_PENDING") return "text-amber-400";
  if (status === "ok" || status === "executed") return "text-emerald-400";
  if (status === "rejected") return "text-zinc-400";
  return "text-rose-400";
}

/** Linha de uma operacao dentro do bloco do provedor: estado individual + detalhes recolhiveis. */
function OperationRow({ tc }: { tc: ToolCallItem }) {
  const [open, setOpen] = useState(false);

  const requestText =
    formatPayload(tc.fullInput) ||
    (tc.summaryInput ? humanizeActivityText(String(tc.summaryInput)) : "");

  const responseText =
    formatPayload(tc.fullOutput) ||
    (tc.summaryOutput ? humanizeActivityText(String(tc.summaryOutput)) : "");
  const hasDetails = Boolean(requestText || responseText);
  const isPendingGate = tc.status === "GATE_PENDING";
  // Resultado clicável (PR criada, deploy, etc.): link direto no card,
  // sem precisar abrir o detalhe da operação.
  const rawForLinks = [tc.fullOutput, tc.summaryOutput, tc.fullInput, tc.summaryInput]
    .map((v) => (typeof v === "string" ? v : v ? JSON.stringify(v) : ""))
    .join("\n");
  const resultLinks = extractResultLinks(rawForLinks);

  return (
    <li key={tc.id} className="min-w-0">
      <button
        type="button"
        onClick={() => hasDetails && setOpen((v) => !v)}
        className="w-full flex items-center gap-2 px-3.5 py-2 text-left cursor-pointer disabled:cursor-default"
        aria-expanded={open}
      >
        <span
          className={`h-1.5 w-1.5 rounded-full shrink-0 ${statusDotClass(tc.status)}`}
          aria-hidden
        />
        <span className="text-[12px] text-[var(--text-primary)] truncate">
          {humanOperation(tc.provider, tc.capability)}
        </span>
        {tc.durationMs !== undefined && (
          <span className="text-[10px] font-mono text-[var(--text-muted)] shrink-0">
            {tc.durationMs}ms
          </span>
        )}
        {isPendingGate && (
          <span className="px-1.5 py-0.5 rounded-full text-[9px] font-semibold bg-amber-500/15 text-amber-400 border border-amber-500/30 shrink-0">
            Aprovação necessária
          </span>
        )}
        <span
          className={`ml-auto text-[10px] font-medium shrink-0 ${statusTextClass(tc.status)}`}
          role="status"
          aria-live={tc.status === "executing" ? "polite" : undefined}
        >
          {statusLabel(tc.status)}
        </span>
        {resultLinks.map((link) => (
          <a
            key={link.url}
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            className="shrink-0 rounded-lg border border-[var(--selo)]/40 bg-[var(--selo)]/10 px-2 py-0.5 text-[10px] font-semibold text-[var(--selo)] hover:bg-[var(--selo)]/20 transition-colors"
            onClick={(e) => e.stopPropagation()}
          >
            {link.label} ↗
          </a>
        ))}
        {hasDetails && (
          <span className="text-[9px] opacity-50 shrink-0" aria-hidden>
            {open ? "▼" : "▶"}
          </span>
        )}
      </button>

      {open && hasDetails && (
        <div className="px-3.5 pb-2.5 space-y-2">
          {requestText ? (
            <pre className="m-0 whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-[var(--text-secondary)] bg-[var(--base)]/60 rounded-lg px-2.5 py-2 max-h-44 overflow-y-auto">
              {requestText}
            </pre>
          ) : null}
          {responseText ? (
            <pre className="m-0 whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-[var(--text-secondary)] bg-[var(--base)]/60 rounded-lg px-2.5 py-2 max-h-44 overflow-y-auto">
              {responseText}
            </pre>
          ) : null}
        </div>
      )}
    </li>
  );
}

/**
 * Atividade do agente agrupada: blocos CONSECUTIVOS por provedor, na ordem
 * cronologica real dos eventos. Cada operacao preserva id e estado individual;
 * a chamada em execucao atualiza em tempo real e o bloco permanece no historico.
 * Visual discreto: linhas integradas ao chat, sem cards pesados por operacao.
 */
export function ActionCards({ toolCalls }: ActionCardsProps) {
  if (!toolCalls || toolCalls.length === 0) return null;

  const groups = groupConsecutiveByProvider(toolCalls);

  return (
    <div className="my-3 space-y-2">
      {groups.map((group, gi) => (
        <div
          key={`${group.provider}-${gi}-${group.calls[0]?.id ?? ""}`}
          className="rounded-xl border border-[var(--border)]/40 bg-[var(--base)]/40 overflow-hidden"
        >
          <div className="flex items-center gap-2 px-3.5 py-2 border-b border-[var(--border)]/25">
            <ToolLogo provider={group.provider} size={14} />
            <span className="text-[12px] font-medium text-[var(--text-primary)] tracking-tight">
              {providerDisplayName(group.provider)}
            </span>
            {group.calls.length > 1 && (
              <span className="text-[10px] text-[var(--text-muted)]">
                ({group.calls.length} {group.calls.length === 1 ? "operação" : "operações"})
              </span>
            )}
          </div>
          <ul className="divide-y divide-[var(--border)]/20">
            {group.calls.map((tc) => (
              <OperationRow key={tc.id} tc={tc} />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
