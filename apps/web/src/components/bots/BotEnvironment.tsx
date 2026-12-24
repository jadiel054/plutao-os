"use client";
/**
 * Ambiente de trabalho do bot (0037).
 *
 * Áreas integradas pelo mesmo botId: Visão geral, Chat, Tarefas, Computador,
 * Workspace, Memória, Cofre, Comunicação interna, Integrações e Atividade.
 * O computador real do bot vive na sala dele no Escritório (a aba aponta
 * para lá) e o cofre guarda os logins próprios do bot (F4 fogo). Todos os dados vêm
 * das APIs reais (workspace persistente, rede interna em bot_messages, missões
 * no runtime durável) — nenhum estado simulado.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { BotAvatar } from "./BotAvatar";
import { fetchJson, type BotDetail } from "@/lib/bots/client";
import { BOT_TOOL_CATALOG, botAutonomyLabel } from "@/lib/bots/constants";
import { displayBotHandle } from "@/lib/bots/handle";
import { deriveBotToolSummary } from "@/lib/bots/toolSummary";
import { humanizeActivityText, humanizeStateLabel, humanizeToolName } from "@/lib/chat/humanizeActivity";
import { COMPUTER_VAULT_PLATFORMS, resolveIntegrationState, resolvePlatformIntegrationState, vaultLoginSaved, type McpServerLike } from "@/lib/connectors/integrationState";
import {
  BOT_CREDENTIAL_PURPOSE_LABELS,
  parseBotVaultBody,
  type BotCredentialRecord,
} from "@/lib/bots/botVaultView";

export type EnvironmentTab =
  | "visao"
  | "chat"
  | "tarefas"
  | "computador"
  | "workspace"
  | "memoria"
  | "cofre"
  | "comunicacao"
  | "integracoes"
  | "atividade";

export const BOT_ENVIRONMENT_TABS: Array<{ id: EnvironmentTab; label: string }> = [
  { id: "visao", label: "Visão geral" },
  { id: "chat", label: "Chat" },
  { id: "tarefas", label: "Tarefas" },
  { id: "computador", label: "Computador" },
  { id: "workspace", label: "Workspace" },
  { id: "memoria", label: "Memória" },
  { id: "cofre", label: "Cofre" },
  { id: "comunicacao", label: "Comunicação" },
  { id: "integracoes", label: "Integrações" },
  { id: "atividade", label: "Atividade" },
];

const panelClass =
  "rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-sm text-[var(--text-primary)]";
const fieldClass =
  "w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--selo)] focus:outline-none";

type BotTask = {
  id: string;
  objective: string;
  status: string;
  currentState: string;
  evidenceCount: number;
  errorCount: number;
  createdAt: string | null;
  updatedAt: string | null;
};

type BotStatusInfo = {
  availability: "busy" | "available";
  runningMissions: number;
  activeExecutions?: number;
  presence?: { label: string; waitingLogin: boolean; cancelledWait?: boolean };
  completedMissions: number;
  failedMissions: number;
  totalMissions: number;
  lastReport: { id: string; body: string; missionId: string | null; createdAt: string | null } | null;
};

type WorkspaceFile = {
  id: string;
  path: string;
  content: string;
  size: number;
  source: string;
  updatedAt: string | null;
  truncated?: boolean;
};

type NetworkMessage = {
  id: string;
  senderKind: string;
  senderLabel: string | null;
  recipientKind: string;
  recipientLabel: string | null;
  kind: string;
  subject: string | null;
  body: string;
  missionId: string | null;
  status?: string | null;
  processingMissionId?: string | null;
  createdAt: string | null;
};

type InboxDelivery = {
  queued: boolean;
  missionId: string | null;
  status: string;
  deduplicated?: boolean;
};

type BotMemory = {
  id: string;
  content: string;
  kind: string;
  source: string;
  status: string;
  createdAt: string | null;
};

type ConnectorView = {
  provider: string;
  label?: string;
  status?: string;
  accountLabel?: string | null;
  accountLogin?: string | null;
  lastError?: string | null;
  tokenExpiresAt?: string | null;
  displayState?: string | null;
};

function partyLabel(kind: string, label: string | null): string {
  if (label) return label;
  if (kind === "nix") return "Nix";
  if (kind === "user") return "Você";
  return "Bot";
}

function when(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

export function BotEnvironment({
  bot,
  onBotChanged,
  notify,
}: {
  bot: BotDetail;
  onBotChanged: () => void;
  notify: (message: string, type?: "info" | "success" | "error") => void;
}) {
  const [tab, setTab] = useState<EnvironmentTab>("visao");
  return (
    <div className="space-y-4">
      <nav
        aria-label="Áreas do bot"
        className="flex flex-nowrap gap-1.5 overflow-x-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-1.5"
      >
        {BOT_ENVIRONMENT_TABS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            onClick={() => setTab(entry.id)}
            aria-current={tab === entry.id}
            className={`min-h-[44px] shrink-0 whitespace-nowrap rounded-xl px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
              tab === entry.id
                ? "bg-[var(--selo)]/15 text-[var(--selo)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            {entry.label}
          </button>
        ))}
      </nav>

      {tab === "visao" ? <OverviewPanel bot={bot} onOpenTab={setTab} /> : null}
      {tab === "chat" ? <ChatPanel bot={bot} /> : null}
      {tab === "tarefas" ? (
        <TasksPanel bot={bot} notify={notify} onBotChanged={onBotChanged} onOpenTab={setTab} />
      ) : null}
      {tab === "computador" ? <ComputerPanel bot={bot} /> : null}
      {tab === "workspace" ? <WorkspacePanel bot={bot} notify={notify} /> : null}
      {tab === "memoria" ? <MemoriesPanel bot={bot} notify={notify} /> : null}
      {tab === "cofre" ? <VaultPanel bot={bot} /> : null}
      {tab === "comunicacao" ? <NetworkPanel bot={bot} notify={notify} /> : null}
      {tab === "integracoes" ? <IntegrationsPanel bot={bot} /> : null}
      {tab === "atividade" ? <ActivityPanel bot={bot} /> : null}
    </div>
  );
}

function OverviewPanel({
  bot,
  onOpenTab,
}: {
  bot: BotDetail;
  onOpenTab: (tab: EnvironmentTab) => void;
}) {
  const [status, setStatus] = useState<BotStatusInfo | null>(null);
  useEffect(() => {
    let alive = true;
    fetchJson<{ status: BotStatusInfo }>(`/api/bots/${encodeURIComponent(bot.id)}/tasks?limit=1`)
      .then((data) => {
        if (alive) setStatus(data.status);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [bot.id]);

  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
      <div className={panelClass} data-testid="bot-overview">
        <div className="flex items-center gap-3">
          <BotAvatar name={bot.name} avatar={bot.avatar} avatarUrl={bot.avatarUrl} size={48} />
          <div className="min-w-0">
            <p className="truncate text-base font-bold">{bot.name}</p>
            <p className="truncate font-mono text-[11px] text-[var(--text-muted)]">
              {displayBotHandle(bot.handle) ?? "identificador pendente"}
            </p>
          </div>
        </div>
        <ul className="mt-3 space-y-1 text-xs text-[var(--text-secondary)]">
          <li>
            Estado: {bot.isArchived || bot.status === "archived" ? "arquivado" : bot.status === "draft" ? "rascunho" : "ativo"}
          </li>
          <li>
            Disponibilidade: {status ? (status.presence ? status.presence.label : status.availability === "busy" ? `ocupado (${status.activeExecutions ?? status.runningMissions} em execução)` : "disponível") : "…"}
          </li>
          <li>
            Ferramentas:{" "}
            {(() => {
              const summary = bot.toolSummary ?? deriveBotToolSummary(bot);
              return summary.count
                ? `${summary.summaryLabel} — ${summary.labels.join(", ")}`
                : "nenhuma (somente conversa)";
            })()}
          </li>
          <li>{botAutonomyLabel(bot.autonomyLevel)}</li>
        </ul>
      </div>
      <div className={panelClass}>
        <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--selo)]">Operação</p>
        <ul className="mt-2 space-y-1 text-xs text-[var(--text-secondary)]">
          <li>Missões: {status ? status.totalMissions : "…"}</li>
          <li>Concluídas: {status ? status.completedMissions : "…"}</li>
          <li>Falhadas: {status ? status.failedMissions : "…"}</li>
          <li>
            Último relatório:{" "}
            {status?.lastReport ? status.lastReport.body.slice(0, 220) : "nenhum ainda"}
          </li>
        </ul>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={() => onOpenTab("tarefas")} className="rounded-xl border border-[var(--border)] px-3 py-1.5 text-xs cursor-pointer">
            Ver tarefas
          </button>
          <button type="button" onClick={() => onOpenTab("workspace")} className="rounded-xl border border-[var(--border)] px-3 py-1.5 text-xs cursor-pointer">
            Abrir workspace
          </button>
        </div>
      </div>
    </div>
  );
}

function ChatPanel({ bot }: { bot: BotDetail }) {
  const router = useRouter();
  const [conversations, setConversations] = useState<Array<{ id: string; title: string; updatedAt: string | null }>>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    fetchJson<{ conversations: Array<{ id: string; title: string; botId: string | null; updatedAt: string | null }> }>(
      "/api/conversations"
    )
      .then((data) => {
        if (!alive) return;
        setConversations(
          data.conversations.filter((c) => c.botId === bot.id).slice(0, 10)
        );
      })
      .catch(() => undefined)
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [bot.id]);

  return (
    <div className={panelClass}>
      <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--selo)]">Chat do bot</p>
      <p className="mt-1 text-xs text-[var(--text-muted)]">
        Conversas exclusivas deste bot — separadas do Nix e dos outros bots; histórico persistido no servidor.
      </p>
      <button
        type="button"
        onClick={() => router.push(`/escritorio/${encodeURIComponent(bot.id)}`)}
        className="mt-3 rounded-xl bg-[var(--selo)] px-4 py-2 text-xs font-semibold text-[var(--base)] cursor-pointer"
      >
        Abrir a sala e conversar com {bot.name}
      </button>
      <div className="mt-4 space-y-1.5">
        <p className="text-[11px] text-[var(--text-secondary)]">Conversas recentes deste bot:</p>
        {loading ? <p className="text-[11px] text-[var(--text-muted)]">Carregando…</p> : null}
        {!loading && conversations.length === 0 ? (
          <p className="text-[11px] text-[var(--text-muted)]">Nenhuma conversa ainda.</p>
        ) : null}
        {conversations.map((conversation) => (
          <button
            key={conversation.id}
            type="button"
            onClick={() => router.push(`/escritorio/${encodeURIComponent(bot.id)}`)}
            className="block w-full rounded-xl border border-[var(--border)] px-3 py-2 text-left text-xs hover:border-[var(--selo)]/50 cursor-pointer"
          >
            <span className="block truncate font-medium">{conversation.title}</span>
            <span className="block text-[10px] text-[var(--text-muted)]">{when(conversation.updatedAt)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function TasksPanel({
  bot,
  notify,
  onBotChanged,
  onOpenTab,
}: {
  bot: BotDetail;
  notify: (message: string, type?: "info" | "success" | "error") => void;
  onBotChanged: () => void;
  onOpenTab: (tab: EnvironmentTab) => void;
}) {
  const [tasks, setTasks] = useState<BotTask[]>([]);
  const [status, setStatus] = useState<BotStatusInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [objective, setObjective] = useState("");
  const [context, setContext] = useState("");
  const [running, setRunning] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await fetchJson<{ tasks: BotTask[]; status: BotStatusInfo }>(
        `/api/bots/${encodeURIComponent(bot.id)}/tasks`
      );
      setTasks(data.tasks);
      setStatus(data.status);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Falha ao carregar tarefas.", "error");
    } finally {
      setLoading(false);
    }
  }, [bot.id, notify]);

  useEffect(() => {
    void load();
  }, [load]);

  const createTask = async () => {
    if (objective.trim().length < 3 || running) return;
    setRunning(true);
    try {
      const data = await fetchJson<{ missionId: string; status: string }>(
        `/api/bots/${encodeURIComponent(bot.id)}/run`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Idempotency-Key": crypto.randomUUID() },
          body: JSON.stringify({ objective: objective.trim(), context: context.trim() }),
        }
      );
      notify(`Tarefa ${data.missionId.slice(0, 8)} enfileirada no runtime durável`, "success");
      setObjective("");
      setContext("");
      await load();
      onBotChanged();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Falha ao criar tarefa.", "error");
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className={panelClass}>
        <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--selo)]">Nova tarefa</p>
        <textarea
          value={objective}
          onChange={(e) => setObjective(e.target.value)}
          maxLength={500}
          rows={2}
          placeholder="Objetivo da tarefa (3-500 caracteres)"
          className={`mt-2 ${fieldClass}`}
          disabled={bot.isArchived || bot.status === "archived"}
        />
        <textarea
          value={context}
          onChange={(e) => setContext(e.target.value)}
          maxLength={6000}
          rows={2}
          placeholder="Contexto opcional"
          className={`mt-2 ${fieldClass}`}
          disabled={bot.isArchived || bot.status === "archived"}
        />
        <button
          type="button"
          onClick={() => void createTask()}
          disabled={running || objective.trim().length < 3 || bot.isArchived || bot.status === "archived"}
          className="mt-2 rounded-xl bg-[var(--selo)] px-4 py-2 text-xs font-semibold text-[var(--base)] disabled:opacity-40 cursor-pointer"
          data-testid="bot-task-create"
        >
          {running ? "Enfileirando…" : "Criar tarefa"}
        </button>
        {bot.isArchived || bot.status === "archived" ? (
          <p className="mt-1 text-[11px] text-amber-300">Bot arquivado não executa novas tarefas.</p>
        ) : null}
      </div>

      <div className={panelClass}>
        <div className="flex items-center justify-between">
          <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--selo)]">Tarefas do bot</p>
          <button type="button" onClick={() => void load()} className="text-[11px] text-[var(--text-muted)] underline cursor-pointer">
            Atualizar
          </button>
        </div>
        {loading ? <p className="mt-2 text-[11px] text-[var(--text-muted)]">Carregando…</p> : null}
        {!loading && tasks.length === 0 ? (
          <p className="mt-2 text-[11px] text-[var(--text-muted)]">Nenhuma tarefa ainda.</p>
        ) : null}
        <ul className="mt-2 space-y-1.5" data-testid="bot-task-list">
          {tasks.map((task) => (
            <li key={task.id} className="rounded-xl border border-[var(--border)] bg-[var(--base)]/40 p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">{task.objective}</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                    task.currentState === "COMPLETED"
                      ? "bg-emerald-500/15 text-emerald-300"
                      : task.currentState === "FAILED"
                        ? "bg-rose-500/15 text-rose-300"
                        : "bg-sky-500/15 text-sky-300"
                  }`}
                >
                  {humanizeStateLabel(task.currentState)}
                </span>
              </div>
              <p className="mt-1 text-[10px] text-[var(--text-muted)]">
                evidências: {task.evidenceCount} · erros: {task.errorCount} · atualizada em {when(task.updatedAt)}
              </p>
            </li>
          ))}
        </ul>
        {status && status.runningMissions > 0 ? (
          <p className="mt-2 text-[11px] text-sky-300">
            {status.runningMissions} tarefa(s) em execução no runtime durável.
          </p>
        ) : null}
      </div>
    </div>
  );
}

function WorkspacePanel({
  bot,
  notify,
}: {
  bot: BotDetail;
  notify: (message: string, type?: "info" | "success" | "error") => void;
}) {
  const [files, setFiles] = useState<WorkspaceFile[]>([]);
  const [loading, setLoading] = useState(true);
  const [path, setPath] = useState("");
  const [content, setContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [selected, setSelected] = useState<WorkspaceFile | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await fetchJson<{ files: WorkspaceFile[] }>(
        `/api/bots/${encodeURIComponent(bot.id)}/workspace`
      );
      setFiles(data.files);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Falha ao carregar workspace.", "error");
    } finally {
      setLoading(false);
    }
  }, [bot.id, notify]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    if (saving || !path.trim()) return;
    setSaving(true);
    try {
      await fetchJson(`/api/bots/${encodeURIComponent(bot.id)}/workspace`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: path.trim(), content }),
      });
      notify("Arquivo salvo no workspace persistente", "success");
      setPath("");
      setContent("");
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Falha ao salvar arquivo.", "error");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (filePath: string) => {
    if (!window.confirm(`Remover "${filePath}" do workspace?`)) return;
    try {
      await fetchJson(
        `/api/bots/${encodeURIComponent(bot.id)}/workspace?path=${encodeURIComponent(filePath)}`,
        { method: "DELETE" }
      );
      notify("Arquivo removido", "success");
      if (selected?.path === filePath) setSelected(null);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Falha ao remover arquivo.", "error");
    }
  };

  return (
    <div className="space-y-3">
      <div className={panelClass}>
        <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--selo)]">Novo arquivo</p>
        <p className="mt-1 text-[11px] text-[var(--text-muted)]">
          Armazenamento durável no banco — sobrevive a recarregamentos e não é filesystem efêmero. Texto até 200 KB.
        </p>
        <input
          type="text"
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder="caminho/relativo.md"
          className={`mt-2 ${fieldClass}`}
          disabled={bot.isArchived}
        />
        <textarea
          value={content}
          onChange={(e) => setContent(e.target.value)}
          rows={4}
          placeholder="Conteúdo do arquivo"
          className={`mt-2 ${fieldClass}`}
          disabled={bot.isArchived}
        />
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving || !path.trim() || bot.isArchived}
          className="mt-2 rounded-xl bg-[var(--selo)] px-4 py-2 text-xs font-semibold text-[var(--base)] disabled:opacity-40 cursor-pointer"
          data-testid="bot-workspace-save"
        >
          {saving ? "Salvando…" : "Salvar arquivo"}
        </button>
      </div>

      <div className={panelClass}>
        <div className="flex items-center justify-between">
          <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--selo)]">Arquivos</p>
          <button type="button" onClick={() => void load()} className="text-[11px] text-[var(--text-muted)] underline cursor-pointer">
            Atualizar
          </button>
        </div>
        {loading ? <p className="mt-2 text-[11px] text-[var(--text-muted)]">Carregando…</p> : null}
        {!loading && files.length === 0 ? (
          <p className="mt-2 text-[11px] text-[var(--text-muted)]">Workspace vazio.</p>
        ) : null}
        <ul className="mt-2 space-y-1.5" data-testid="bot-workspace-list">
          {files.map((file) => (
            <li key={file.id} className="rounded-xl border border-[var(--border)] bg-[var(--base)]/40 p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setSelected(selected?.id === file.id ? null : file)}
                  className="truncate font-mono text-[11px] underline-offset-2 hover:underline cursor-pointer"
                >
                  {file.path}
                </button>
                <span className="flex items-center gap-2 text-[10px] text-[var(--text-muted)]">
                  {file.size} B · {file.source} · {when(file.updatedAt)}
                  <button
                    type="button"
                    onClick={() => void remove(file.path)}
                    className="rounded border border-rose-500/40 px-1.5 py-0.5 text-rose-300 hover:text-rose-200 cursor-pointer"
                  >
                    remover
                  </button>
                </span>
              </div>
              {selected?.id === file.id ? (
                <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-[var(--base)] p-2 text-[11px] text-[var(--text-secondary)]">
                  {file.content}
                  {file.truncated ? "\n… (preview truncado — API GET ?path= devolve o conteúdo integral)" : ""}
                </pre>
              ) : null}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function MemoriesPanel({
  bot,
  notify,
}: {
  bot: BotDetail;
  notify: (message: string, type?: "info" | "success" | "error") => void;
}) {
  const [memories, setMemories] = useState<BotMemory[]>([]);
  const [loading, setLoading] = useState(true);
  const [content, setContent] = useState("");
  const [kind, setKind] = useState<"confirmed" | "inferred">("confirmed");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await fetchJson<{ memories: BotMemory[] }>(
        `/api/bots/${encodeURIComponent(bot.id)}/memories?all=1`
      );
      setMemories(data.memories);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Falha ao carregar memória.", "error");
    } finally {
      setLoading(false);
    }
  }, [bot.id, notify]);

  useEffect(() => {
    void load();
  }, [load]);

  const add = async () => {
    if (saving || !content.trim()) return;
    setSaving(true);
    try {
      await fetchJson(`/api/bots/${encodeURIComponent(bot.id)}/memories`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: content.trim(), kind }),
      });
      notify("Memória salva", "success");
      setContent("");
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Falha ao salvar memória.", "error");
    } finally {
      setSaving(false);
    }
  };

  const mutate = async (memoryId: string, action: "supersede" | "delete") => {
    try {
      if (action === "delete") {
        if (!window.confirm("Excluir esta memória definitivamente?")) return;
        await fetchJson(`/api/bots/${encodeURIComponent(bot.id)}/memories?id=${encodeURIComponent(memoryId)}`, {
          method: "DELETE",
        });
      } else {
        await fetchJson(`/api/bots/${encodeURIComponent(bot.id)}/memories`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: memoryId }),
        });
      }
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Falha ao atualizar memória.", "error");
    }
  };

  return (
    <div className="space-y-3">
      <div className={panelClass}>
        <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--selo)]">Nova memória</p>
        <textarea
          value={content}
          onChange={(e) => setContent(e.target.value)}
          rows={3}
          maxLength={2000}
          placeholder="Informação durável que o bot deve lembrar entre sessões."
          className={`mt-2 ${fieldClass}`}
          disabled={bot.isArchived}
        />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <select value={kind} onChange={(e) => setKind(e.target.value as "confirmed" | "inferred")} className={`${fieldClass} min-w-0 flex-1 sm:max-w-48`} disabled={bot.isArchived}>
            <option value="confirmed">Confirmada (fato)</option>
            <option value="inferred">Inferida (conclusão)</option>
          </select>
          <button
            type="button"
            onClick={() => void add()}
            disabled={saving || !content.trim() || bot.isArchived}
            className="rounded-xl bg-[var(--selo)] px-4 py-2 text-xs font-semibold text-[var(--base)] disabled:opacity-40 cursor-pointer"
          >
            {saving ? "Salvando…" : "Salvar memória"}
          </button>
        </div>
      </div>

      <div className={panelClass}>
        <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--selo)]">Memória durável</p>
        {loading ? <p className="mt-2 text-[11px] text-[var(--text-muted)]">Carregando…</p> : null}
        {!loading && memories.length === 0 ? (
          <p className="mt-2 text-[11px] text-[var(--text-muted)]">Nenhuma memória ainda.</p>
        ) : null}
        <ul className="mt-2 space-y-1.5" data-testid="bot-memory-list">
          {memories.map((memory) => (
            <li key={memory.id} className="rounded-xl border border-[var(--border)] bg-[var(--base)]/40 p-3 text-xs">
              <p className={memory.status === "superseded" ? "text-[var(--text-muted)] line-through" : ""}>{memory.content}</p>
              <p className="mt-1 flex flex-wrap items-center gap-2 text-[10px] text-[var(--text-muted)]">
                <span className="rounded-full bg-[var(--selo)]/10 px-2 py-0.5 text-[var(--selo)]">{memory.kind}</span>
                {memory.status !== "active" ? <span className="text-amber-300">desatualizada</span> : null}
                <span>· {when(memory.createdAt)}</span>
                {memory.status === "active" ? (
                  <button type="button" onClick={() => void mutate(memory.id, "supersede")} className="underline cursor-pointer">
                    marcar desatualizada
                  </button>
                ) : null}
                <button type="button" onClick={() => void mutate(memory.id, "delete")} className="text-rose-300 underline cursor-pointer">
                  excluir
                </button>
              </p>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function NetworkPanel({
  bot,
  notify,
}: {
  bot: BotDetail;
  notify: (message: string, type?: "info" | "success" | "error") => void;
}) {
  const [messages, setMessages] = useState<NetworkMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await fetchJson<{ ok: boolean; messages: NetworkMessage[] }>(
        `/api/bots/${encodeURIComponent(bot.id)}/messages`
      );
      if (!data.ok) {
        // Falha de consulta NUNCA é mostrada como histórico vazio.
        setLoadError(true);
        setMessages([]);
      } else {
        setLoadError(false);
        setMessages(data.messages ?? []);
      }
    } catch {
      setLoadError(true);
      setMessages([]);
    } finally {
      setLoading(false);
    }
  }, [bot.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const send = async () => {
    if (sending || !body.trim() || bot.isArchived) return;
    setSending(true);
    try {
      const data = await fetchJson<{ message: NetworkMessage; delivery?: InboxDelivery }>(
        `/api/bots/${encodeURIComponent(bot.id)}/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ body: body.trim(), kind: "message" }),
        }
      );
      const delivery = data.delivery;
      if (delivery?.queued) {
        notify("Mensagem registrada; processamento enfileirado no runtime durável.", "success");
      } else if (delivery?.status === "dropped") {
        notify("Mensagem registrada, mas NÃO processada: limite anti-loop atingido.", "error");
      } else {
        notify("Mensagem registrada na rede interna (aguardando processamento).", "info");
      }
      setBody("");
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Falha ao enviar mensagem.", "error");
    } finally {
      setSending(false);
    }
  };

  const statusBadge = (status: string | null | undefined) => {
    if (!status || status === "pending") {
      return { label: status === "pending" ? "aguardando" : "", className: "bg-amber-500/15 text-amber-300" };
    }
    const map: Record<string, { label: string; className: string }> = {
      queued: { label: "enfileirada", className: "bg-[var(--selo)]/10 text-[var(--selo)]" },
      processed: { label: "processada", className: "bg-emerald-500/15 text-emerald-300" },
      failed: { label: "falhou", className: "bg-rose-500/15 text-rose-300" },
      dropped: { label: "descartada (anti-loop)", className: "bg-[var(--surface)] text-[var(--text-muted)]" },
    };
    return map[status] ?? { label: status, className: "bg-[var(--surface)] text-[var(--text-muted)]" };
  };

  return (
    <div className="space-y-3">
      <div className={panelClass}>
        <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--selo)]">Comunicação interna</p>
        <p className="mt-1 text-[11px] text-[var(--text-muted)]">
          Você envia mensagens para {bot.name} (remetente real: você — nunca o bot). Mensagens destinadas ao bot são
          processadas como missão durável; o resultado volta aqui como resposta/relatório. Bots conversam entre si
          durante missões autorizadas, com limites anti-loop.
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-[11px] text-[var(--text-muted)]">Para: {bot.name}</span>
          <button
            type="button"
            onClick={() => void send()}
            disabled={sending || !body.trim() || bot.isArchived}
            className="rounded-xl bg-[var(--selo)] px-4 py-2 text-xs font-semibold text-[var(--base)] disabled:opacity-40 cursor-pointer"
          >
            {sending ? "Enviando…" : "Enviar"}
          </button>
        </div>
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={2}
          maxLength={4000}
          placeholder="Mensagem para este bot (ele processa via runtime durável)."
          className={`mt-2 ${fieldClass}`}
          disabled={bot.isArchived}
        />
      </div>

      <div className={panelClass}>
        <div className="flex items-center justify-between">
          <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--selo)]">Histórico do bot</p>
          <button type="button" onClick={() => void load()} className="text-[11px] text-[var(--text-muted)] underline cursor-pointer">
            Atualizar
          </button>
        </div>
        {loading ? <p className="mt-2 text-[11px] text-[var(--text-muted)]">Carregando…</p> : null}
        {!loading && loadError ? (
          <p className="mt-2 text-[11px] text-rose-300">Falha ao carregar a comunicação. Tente atualizar.</p>
        ) : null}
        {!loading && !loadError && messages.length === 0 ? (
          <p className="mt-2 text-[11px] text-[var(--text-muted)]">Nenhuma comunicação registrada.</p>
        ) : null}
        <ul className="mt-2 space-y-1.5" data-testid="bot-network-list">
          {messages.map((message) => {
            const badge = statusBadge(message.status);
            return (
              <li key={message.id} className="rounded-xl border border-[var(--border)] bg-[var(--base)]/40 p-3 text-xs">
                <p className="flex flex-wrap items-center gap-2 text-[10px] text-[var(--text-muted)]">
                  <span className="rounded-full bg-[var(--selo)]/10 px-2 py-0.5 text-[var(--selo)]">{humanizeToolName(message.kind)}</span>
                  {partyLabel(message.senderKind, message.senderLabel)} → {partyLabel(message.recipientKind, message.recipientLabel)}
                  {badge.label ? (
                    <span className={`rounded-full px-2 py-0.5 font-semibold ${badge.className}`}>{badge.label}</span>
                  ) : null}
                  <span>· {when(message.createdAt)}</span>
                  {message.missionId ? <span>· missão {message.missionId.slice(0, 8)}</span> : null}
                </p>
                {message.subject ? <p className="mt-1 font-semibold">{message.subject}</p> : null}
                <p className="mt-0.5 whitespace-pre-wrap text-[var(--text-secondary)]">{message.body}</p>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

function IntegrationsPanel({ bot }: { bot: BotDetail }) {
  const [connectors, setConnectors] = useState<ConnectorView[]>([]);
  const [mcpServers, setMcpServers] = useState<McpServerLike[]>([]);
  const [vaultCreds, setVaultCreds] = useState<BotCredentialRecord[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    fetchJson<{ connectors: ConnectorView[]; mcpServers?: McpServerLike[] }>("/api/connectors")
      .then((data) => {
        if (alive) {
          setConnectors(data.connectors ?? []);
          setMcpServers(data.mcpServers ?? []);
        }
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : "Falha ao carregar conectores.");
      })
      .finally(() => alive && setLoading(false));
    fetch(`/api/bots/${encodeURIComponent(bot.id)}/vault`, { cache: "no-store" })
      .then(async (res) => (res.ok ? parseBotVaultBody(await res.json().catch(() => null)).credentials : []))
      .then((creds) => { if (alive) setVaultCreds(creds); })
      .catch(() => { if (alive) setVaultCreds([]); });
    return () => {
      alive = false;
    };
  }, [bot.id]);

  const connectorForTool = useMemo(() => {
    const map = new Map<string, ConnectorView | undefined>();
    for (const tool of BOT_TOOL_CATALOG) {
      if (!tool.requiresConnector) continue;
      map.set(tool.id, connectors.find((c) => c.provider === tool.id));
    }
    return map;
  }, [connectors]);

  return (
    <div className={panelClass}>
      <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--selo)]">Integrações do bot</p>
      <p className="mt-1 text-[11px] text-[var(--text-muted)]">
        A ferramenta só executa se estiver na allowlist do bot E se o conector do usuário estiver conectado. Estado real — nada é simulado.
      </p>
      {error ? <p className="mt-2 text-[11px] text-rose-300">{error}</p> : null}
      {loading ? <p className="mt-2 text-[11px] text-[var(--text-muted)]">Carregando…</p> : null}
      <ul className="mt-3 space-y-1.5" data-testid="bot-integrations-list">
        {BOT_TOOL_CATALOG.map((tool) => {
          const enabled =
            tool.id === "computer"
              ? !bot.tools.includes("computer:off")
              : bot.tools.includes(tool.id);
          const connector = connectorForTool.get(tool.id);
          const integration = resolveIntegrationState(connector);
          const connected = integration.connected;
          return (
            <li key={tool.id} className="rounded-xl border border-[var(--border)] bg-[var(--base)]/40 p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">{tool.label}</span>
                <span className="flex gap-1.5">
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      enabled ? "bg-emerald-500/15 text-emerald-300" : "bg-[var(--surface)] text-[var(--text-muted)]"
                    }`}
                  >
                    {enabled ? "no bot" : "fora do bot"}
                  </span>
                  {tool.requiresConnector ? (
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        connected ? "bg-emerald-500/15 text-emerald-300" : "bg-amber-500/15 text-amber-300"
                      }`}
                    >
                      {connected ? `conectado${connector?.accountLogin ? `: ${connector.accountLogin}` : ""}` : integration.label}
                    </span>
                  ) : null}
                </span>
              </div>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">{tool.description}</p>
              {connector?.lastError ? (
                <p className="mt-1 text-[10px] text-rose-300">Erro do conector: {connector.lastError}</p>
              ) : null}
            </li>
          );
        })}
        {COMPUTER_VAULT_PLATFORMS.map((platform) => {
          const saved = vaultCreds === null ? null : vaultLoginSaved(vaultCreds, platform.hostIncludes);
          // Verdade única: MCP da plataforma (ex.: Kiwify conectado em
          // /conectores) vence o rótulo computador+cofre aqui também.
          const integration = resolvePlatformIntegrationState({ platform, mcpServers, vaultSaved: saved });
          return (
            <li key={platform.id} className="rounded-xl border border-[var(--border)] bg-[var(--base)]/40 p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">{platform.label}</span>
                <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${integration.connected ? "bg-emerald-500/15 text-emerald-300" : "bg-amber-500/15 text-amber-300"}`}>
                  {integration.label}
                </span>
              </div>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">{integration.source === "mcp" ? "Conector MCP da plataforma — mesmo estado de Conectores. No navegador, o bot também para no card seguro quando precisar de login." : "Sem conector: o bot abre no computador dele e usa o login do cofre, parando no card seguro quando precisar."}</p>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function ActivityPanel({ bot }: { bot: BotDetail }) {
  const [tasks, setTasks] = useState<BotTask[]>([]);
  const [messages, setMessages] = useState<NetworkMessage[]>([]);
  const [files, setFiles] = useState<WorkspaceFile[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    const base = `/api/bots/${encodeURIComponent(bot.id)}`;
    Promise.all([
      fetchJson<{ tasks: BotTask[] }>(`${base}/tasks`),
      fetchJson<{ ok?: boolean; messages: NetworkMessage[] }>(`${base}/messages`),
      fetchJson<{ files: WorkspaceFile[] }>(`${base}/workspace`),
    ])
      .then(([tasksData, messagesData, filesData]) => {
        if (!alive) return;
        setTasks(tasksData.tasks);
        setMessages(messagesData.ok === false ? [] : messagesData.messages ?? []);
        setFiles(filesData.files);
      })
      .catch(() => undefined)
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [bot.id]);

  type ActivityItem = { when: string | null; label: string; detail: string };
  const timeline = useMemo<ActivityItem[]>(() => {
    const items: ActivityItem[] = [
      ...tasks.map((task) => ({ when: task.updatedAt, label: "Tarefa", detail: `${humanizeStateLabel(task.currentState)} — ${humanizeActivityText(task.objective)}` })),
      ...messages.map((message) => ({
        when: message.createdAt,
        label: `Comunicação (${humanizeToolName(message.kind)})`,
        detail: `${partyLabel(message.senderKind, message.senderLabel)} → ${partyLabel(message.recipientKind, message.recipientLabel)}: ${humanizeActivityText(message.body).slice(0, 120)}`,
      })),
      ...files.map((file) => ({ when: file.updatedAt, label: "Arquivo", detail: file.path })),
    ];
    return items
      .sort((a, b) => new Date(b.when ?? 0).getTime() - new Date(a.when ?? 0).getTime())
      .slice(0, 40);
  }, [tasks, messages, files]);

  return (
    <div className={panelClass}>
      <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--selo)]">Atividade do bot</p>
      <p className="mt-1 text-[11px] text-[var(--text-muted)]">Tarefas, comunicação interna e arquivos — o que o bot fez, quando e com qual resultado.</p>
      {loading ? <p className="mt-2 text-[11px] text-[var(--text-muted)]">Carregando…</p> : null}
      {!loading && timeline.length === 0 ? <p className="mt-2 text-[11px] text-[var(--text-muted)]">Nenhuma atividade.</p> : null}
      <ol className="mt-2 space-y-1.5" data-testid="bot-activity-list">
        {timeline.map((item, index) => (
          <li key={`${item.label}-${index}`} className="flex items-start gap-2 rounded-xl border border-[var(--border)] bg-[var(--base)]/40 p-2.5 text-xs">
            <span className="mt-0.5 rounded-full bg-[var(--selo)]/10 px-2 py-0.5 text-[10px] font-semibold text-[var(--selo)]">{item.label}</span>
            <span className="min-w-0">
              <span className="block text-[var(--text-secondary)]">{item.detail}</span>
              <span className="block text-[10px] text-[var(--text-muted)]">{when(item.when)}</span>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/**
 * Computador do bot: a tela real dele (navegador ao vivo, assumir o
 * controle, evidências) vive na sala do bot no Escritório. Esta aba
 * aponta para lá com o estado honesto — não desenha uma tela fingida.
 */
function ComputerPanel({ bot }: { bot: BotDetail }) {
  return (
    <div className={panelClass} data-testid="bot-computer-panel">
      <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--selo)]">
        Computador do bot
      </p>
      <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
        O computador do {bot.name} — a tela do navegador dele, onde você vê o que ele está
        fazendo e pode assumir o controle — fica na sala dele no Escritório. É lá que a tela
        real aparece; aqui eu não desenho uma cópia fingida.
      </p>
      <a
        href={`/escritorio/${encodeURIComponent(bot.id)}`}
        className="mt-3 inline-flex min-h-[44px] items-center rounded-xl border border-[var(--border)] px-4 py-2 text-xs font-medium text-[var(--text-primary)]"
      >
        Abrir a sala do {bot.name} no Escritório
      </a>
      <p className="mt-3 text-[11px] leading-relaxed text-[var(--text-muted)]">
        Se ele ainda não ligou o computador, a sala mostra isso e você pode pedir uma tarefa
        no chat dele para ele começar a trabalhar.
      </p>
    </div>
  );
}

/**
 * Cofre do bot (F4 do teste de fogo): logins próprios do bot, isolados
 * dos outros bots e dos seus. A senha entra neste formulário seguro,
 * é cifrada no servidor e nunca volta à tela nem passa pelo chat — a
 * listagem mostra só site, rótulo e usuário mascarado. Três
 * superfícies: mesma barra/formulário por toque no app/APK e no
 * navegador mobile; desktop usa o mesmo formulário com teclado.
 */
function VaultPanel({ bot }: { bot: BotDetail }) {
  const [credentials, setCredentials] = useState<BotCredentialRecord[] | null>(null);
  const [tableExists, setTableExists] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [site, setSite] = useState("");
  const [label, setLabel] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/bots/${encodeURIComponent(bot.id)}/vault`, {
        cache: "no-store",
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.message || "Não consegui ler o cofre agora.");
      const payload = parseBotVaultBody(body);
      setCredentials(payload.credentials);
      setTableExists(payload.tableExists);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não consegui ler o cofre agora.");
    }
  }, [bot.id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/bots/${encodeURIComponent(bot.id)}/vault`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          purpose: "site_login",
          site,
          label,
          username,
          secret: password,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.message || "Não consegui salvar no cofre agora.");
      setSite("");
      setLabel("");
      setUsername("");
      setPassword("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não consegui salvar no cofre agora.");
    } finally {
      setSaving(false);
    }
  }

  async function remove(credentialId: string) {
    setError(null);
    try {
      const res = await fetch(
        `/api/bots/${encodeURIComponent(bot.id)}/vault/${encodeURIComponent(credentialId)}`,
        { method: "DELETE" }
      );
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.message || "Não consegui excluir agora.");
      setConfirmDeleteId(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não consegui excluir agora.");
    }
  }

  return (
    <div className={panelClass} data-testid="bot-vault-panel">
      <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--selo)]">
        Cofre do {bot.name}
      </p>
      <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
        Logins guardados só para este bot. A senha é cifrada no servidor, nunca volta à
        tela e nunca passa pelo chat — o {bot.name} usa sem ver o valor.
      </p>

      {error ? (
        <p className="mt-3 rounded-xl border border-[var(--border)] px-3 py-2 text-xs text-[var(--text-primary)]" role="alert">
          {error}
        </p>
      ) : null}

      {!tableExists ? (
        <p className="mt-3 text-xs leading-relaxed text-[var(--text-secondary)]">
          Cofre ainda não ativado neste servidor. Nada foi guardado aqui.
        </p>
      ) : credentials === null ? (
        <p className="mt-3 text-xs text-[var(--text-muted)]">Carregando o cofre…</p>
      ) : credentials.length === 0 ? (
        <p className="mt-3 text-xs leading-relaxed text-[var(--text-secondary)]">
          Nenhum login guardado ainda. Adicione abaixo o primeiro site do {bot.name}.
        </p>
      ) : (
        <ul className="mt-3 space-y-2">
          {credentials.map((credential) => (
            <li
              key={credential.id}
              className="rounded-xl border border-[var(--border)] px-3 py-2 text-xs"
            >
              <p className="font-medium text-[var(--text-primary)]">{credential.label}</p>
              <p className="mt-0.5 text-[var(--text-secondary)]">
                {credential.site}
                {credential.usernameMasked ? ` · ${credential.usernameMasked}` : ""}
                {` · ${BOT_CREDENTIAL_PURPOSE_LABELS[credential.purpose]}`}
              </p>
              {confirmDeleteId === credential.id ? (
                <span className="mt-2 flex gap-2">
                  <button
                    type="button"
                    onClick={() => void remove(credential.id)}
                    className="min-h-[44px] rounded-xl border border-[var(--border)] px-3 py-2 font-medium text-[var(--text-primary)]"
                  >
                    Excluir de vez
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteId(null)}
                    className="min-h-[44px] rounded-xl border border-[var(--border)] px-3 py-2 text-[var(--text-secondary)]"
                  >
                    Manter
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteId(credential.id)}
                  className="mt-2 min-h-[44px] rounded-xl border border-[var(--border)] px-3 py-2 text-[var(--text-secondary)]"
                >
                  Excluir
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      <AssistedLoginMandatePanel bot={bot} credentials={credentials ?? []} />

      <form
        className="mt-4 space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <p className="text-xs font-medium text-[var(--text-primary)]">Guardar login de site</p>
        <input
          className={fieldClass}
          value={site}
          onChange={(event) => setSite(event.target.value)}
          placeholder="Site (ex.: dashboard.kiwify.com.br)"
          autoComplete="off"
          inputMode="url"
        />
        <input
          className={fieldClass}
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          placeholder="Rótulo para reconhecer (opcional)"
          autoComplete="off"
        />
        <input
          className={fieldClass}
          value={username}
          onChange={(event) => setUsername(event.target.value)}
          placeholder="Usuário ou email do login"
          autoComplete="off"
        />
        <input
          className={fieldClass}
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          placeholder="Senha (não volta a aparecer)"
          autoComplete="new-password"
        />
        <button
          type="submit"
          disabled={saving || !site.trim() || !username.trim() || !password}
          className="min-h-[44px] w-full rounded-xl border border-[var(--border)] px-4 py-2 text-sm font-medium text-[var(--text-primary)] disabled:opacity-50"
        >
          {saving ? "Guardando…" : "Guardar no cofre"}
        </button>
      </form>
    </div>
  );
}

/**
 * Mandato de login assistido (PR-4): o dono concede ao bot reusar
 * SOMENTE as contas marcadas (origem+conta), sem card a cada login.
 * Fora do escopo, revogado ou plataforma manual → card/manual.
 * Toque (app/APK e navegador mobile) e clique (desktop) no mesmo
 * controle, alvos de 44px.
 */
function AssistedLoginMandatePanel({
  bot,
  credentials,
}: {
  bot: BotDetail;
  credentials: BotCredentialRecord[];
}) {
  const siteLogins = credentials.filter((c) => c.purpose === "site_login");
  const [grantedIds, setGrantedIds] = useState<string[] | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/bots/${encodeURIComponent(bot.id)}/mandate`, {
        cache: "no-store",
      });
      const body = await res.json().catch(() => null);
      const grants = body?.mandate?.assistedLogin?.grants;
      const ids = Array.isArray(grants)
        ? grants.map((g: { credentialId?: unknown }) => g.credentialId).filter((v: unknown): v is string => typeof v === "string")
        : [];
      setGrantedIds(ids);
      setSelected(ids);
    } catch {
      setGrantedIds([]);
    }
  }, [bot.id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function grant() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/bots/${encodeURIComponent(bot.id)}/mandate`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ credentialIds: selected }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.message || "Não consegui conceder o mandato agora.");
      setFeedback("Mandato concedido só para as contas marcadas. Fora delas, o card volta a perguntar.");
      await load();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Não consegui conceder o mandato agora.");
    } finally {
      setBusy(false);
    }
  }

  async function revoke() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/bots/${encodeURIComponent(bot.id)}/mandate`, {
        method: "DELETE",
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.message || "Não consegui revogar agora.");
      setFeedback("Mandato revogado — o card volta a pedir confirmação a cada login.");
      await load();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Não consegui revogar agora.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 rounded-xl border border-[var(--border)] px-3 py-3" data-testid="assisted-login-mandate">
      <p className="text-xs font-medium text-[var(--text-primary)]">Mandato de login automático</p>
      <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
        Marque as contas que o {bot.name} pode reusar sozinho, sem card a cada login.
        Só vale para o site e a conta marcados — outro site ou outra conta pergunta de novo.
        Plataforma de login manual nunca entra aqui.
      </p>
      {grantedIds === null ? (
        <p className="mt-2 text-xs text-[var(--text-muted)]">Carregando o mandato…</p>
      ) : siteLogins.length === 0 ? (
        <p className="mt-2 text-xs text-[var(--text-secondary)]">
          Guarde um login de site abaixo para poder conceder o mandato.
        </p>
      ) : (
        <ul className="mt-2 space-y-1">
          {siteLogins.map((credential) => {
            const checked = selected.includes(credential.id);
            return (
              <li key={credential.id}>
                <label className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-xl border border-[var(--border)] px-3 py-2 text-xs">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() =>
                      setSelected((current) =>
                        checked ? current.filter((id) => id !== credential.id) : [...current, credential.id]
                      )
                    }
                    className="h-5 w-5 shrink-0"
                  />
                  <span>
                    <span className="font-medium text-[var(--text-primary)]">{credential.label}</span>
                    <span className="block text-[var(--text-secondary)]">
                      {credential.site}
                      {credential.usernameMasked ? ` · ${credential.usernameMasked}` : ""}
                      {grantedIds.includes(credential.id) ? " · mandato ativo" : ""}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {feedback ? (
        <p className="mt-2 text-xs text-[var(--text-secondary)]" role="status">{feedback}</p>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy || selected.length === 0}
          onClick={() => void grant()}
          className="min-h-[44px] rounded-xl border border-[var(--border)] px-4 py-2 text-sm font-medium text-[var(--text-primary)] disabled:opacity-50"
        >
          Conceder mandato
        </button>
        {(grantedIds?.length ?? 0) > 0 ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void revoke()}
            className="min-h-[44px] rounded-xl border border-[var(--border)] px-4 py-2 text-sm text-[var(--text-secondary)] disabled:opacity-50"
          >
            Revogar mandato
          </button>
        ) : null}
      </div>
    </div>
  );
}
