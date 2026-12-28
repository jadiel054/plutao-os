"use client";
/**
 * Editor de bot personalizado (/bots/[id]).
 *
 * Seções: Identidade, Instruções, Ferramentas, Conhecimento, Modelo, Memória,
 * Abertura e Teste. O "teste" é um dry-run do servidor: valida a configuração
 * e devolve um plano — nenhuma ferramenta é executada.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useParams, useRouter } from "next/navigation";
import { Header } from "@/components/Header";
import { BotAvatar } from "@/components/bots/BotAvatar";
import { isBotAvatarId } from "@/lib/bots/avatars";
import { BotAvatarLibraryGrid } from "@/components/bots/robotAvatars";
import { BotEnvironment } from "@/components/bots/BotEnvironment";
import { BotFilesSection } from "@/components/bots/BotFilesSection";
import { BotSkillsSection } from "@/components/bots/BotSkillsSection";
import {
  BOT_LIMITS,
  BOT_TOOL_CATALOG,
  LIGHT_BOT_DEFAULT_MAX_STEPS,
  LIGHT_BOT_MAX_STEPS,
} from "@/lib/bots/constants";
import { displayBotHandle } from "@/lib/bots/handle";
import {
  cloudModelOptions,
  fetchJson,
  type BotDetail,
  type BotDiagnosisDTO,
  type BotKnowledgeEntryDTO,
} from "@/lib/bots/client";

type Toast = { id: string; message: string; type: "info" | "success" | "error" };

const CHECK_STYLES: Record<BotDiagnosisDTO["checks"][number]["status"], string> = {
  ok: "border-emerald-500/40 bg-emerald-500/5 text-emerald-300",
  warn: "border-amber-500/40 bg-amber-500/5 text-amber-300",
  error: "border-rose-500/40 bg-rose-500/5 text-rose-300",
};

const CHECK_DOTS: Record<BotDiagnosisDTO["checks"][number]["status"], string> = {
  ok: "bg-emerald-400",
  warn: "bg-amber-400",
  error: "bg-rose-400",
};

function Section({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <section className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <div>
        <h2 className="text-xs font-mono uppercase tracking-[0.16em] text-[var(--selo)]">{title}</h2>
        {hint ? <p className="mt-1 text-[11px] text-[var(--text-muted)]">{hint}</p> : null}
      </div>
      {children}
    </section>
  );
}

const fieldClass =
  "w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--selo)] focus:outline-none";

export default function BotEditorPage() {
  const params = useParams<{ id: string }>();
  const botId = typeof params?.id === "string" ? params.id : "";
  const router = useRouter();

  const [bot, setBot] = useState<BotDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [diagnosis, setDiagnosis] = useState<BotDiagnosisDTO | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [missionObjective, setMissionObjective] = useState("");
  const [missionContext, setMissionContext] = useState("");
  const [runningMission, setRunningMission] = useState(false);
  const [lastMission, setLastMission] = useState<{ id: string; status: string } | null>(null);
  const [view, setView] = useState<"ambiente" | "personalizacao">("ambiente");
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  // Perfil leve serverless: config própria (preferences), salva à parte
  // do formulário do bot — ligar/desligar vale no próximo passo.
  const [lightProfile, setLightProfile] = useState<{ enabled: boolean; maxSteps: number }>({
    enabled: false,
    maxSteps: LIGHT_BOT_DEFAULT_MAX_STEPS,
  });
  const [lightSaving, setLightSaving] = useState(false);

  const notify = useCallback((message: string, type: Toast["type"] = "info") => {
    const id = crypto.randomUUID();
    setToasts((prev) => [...prev, { id, message, type }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4000);
  }, []);

  const loadBot = useCallback(async () => {
    if (!botId) return;
    setLoading(true);
    setError(null);
    try {
      const data = await fetchJson<{ bot: BotDetail }>(`/api/bots/${encodeURIComponent(botId)}`);
      setBot({
        ...data.bot,
        tools: Array.isArray(data.bot.tools) ? data.bot.tools : [],
        knowledge: Array.isArray(data.bot.knowledge) ? data.bot.knowledge : [],
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao carregar bot.");
    } finally {
      setLoading(false);
    }
  }, [botId]);

  useEffect(() => {
    void loadBot();
  }, [loadBot]);

  useEffect(() => {
    if (!botId) return;
    let cancelled = false;
    void fetchJson<{ profile: { enabled: boolean; maxSteps: number } }>(
      `/api/bots/${encodeURIComponent(botId)}/light`
    )
      .then((data) => {
        if (!cancelled && data.profile) setLightProfile(data.profile);
      })
      .catch(() => {
        // Sem leitura, mantém o padrão desligado exibido; salvar
        // continua possível e o servidor valida.
      });
    return () => {
      cancelled = true;
    };
  }, [botId]);

  const saveLightProfile = async (next: { enabled: boolean; maxSteps: number }) => {
    if (!bot || lightSaving) return;
    setLightSaving(true);
    try {
      const data = await fetchJson<{ profile: { enabled: boolean; maxSteps: number } }>(
        `/api/bots/${encodeURIComponent(bot.id)}/light`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(next),
        }
      );
      setLightProfile(data.profile);
      notify(
        data.profile.enabled
          ? "Perfil leve ligado — vale já no próximo passo do bot"
          : "Perfil leve desligado",
        "success"
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : "Falha ao salvar perfil leve.", "error");
    } finally {
      setLightSaving(false);
    }
  };

  const modelOptions = useMemo(() => cloudModelOptions(), []);

  const update = (patch: Partial<BotDetail>) => {
    setBot((prev) => (prev ? { ...prev, ...patch } : prev));
    setDiagnosis(null);
  };

  const toggleTool = (toolId: string) => {
    if (!bot) return;
    const has =
      toolId === "computer" ? !bot.tools.includes("computer:off") : bot.tools.includes(toolId);
    // Computador desligado grava marcador explícito (legado sem o id é ligado).
    const tools =
      toolId === "computer"
        ? has
          ? [...bot.tools.filter((id) => id !== "computer"), "computer:off"]
          : [...bot.tools.filter((id) => id !== "computer:off"), "computer"]
        : has
          ? bot.tools.filter((id) => id !== toolId)
          : [...bot.tools, toolId];
    update({ tools });
  };

  const save = async () => {
    if (!bot) return;
    setSaving(true);
    try {
      const data = await fetchJson<{ bot: BotDetail }>(`/api/bots/${encodeURIComponent(bot.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: bot.name,
          description: bot.description,
          avatar: bot.avatar,
          instructions: bot.instructions,
          tools: bot.tools,
          knowledge: bot.knowledge,
          model: bot.model,
          memoryEnabled: bot.memoryEnabled,
          welcomeMessage: bot.welcomeMessage,
          status: bot.status,
        }),
      });
      setBot({
        ...data.bot,
        tools: Array.isArray(data.bot.tools) ? data.bot.tools : [],
        knowledge: Array.isArray(data.bot.knowledge) ? data.bot.knowledge : [],
      });
      notify("Bot salvo", "success");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Falha ao salvar bot.", "error");
    } finally {
      setSaving(false);
    }
  };

  const runTest = async () => {
    if (!bot) return;
    setTesting(true);
    try {
      const data = await fetchJson<{ diagnosis: BotDiagnosisDTO }>(
        `/api/bots/${encodeURIComponent(bot.id)}/test`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }
      );
      setDiagnosis(data.diagnosis);
      notify(
        data.diagnosis.ok ? "Configuração válida — siga o plano de teste" : "Encontramos erros de configuração",
        data.diagnosis.ok ? "success" : "error"
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : "Falha ao testar bot.", "error");
    } finally {
      setTesting(false);
    }
  };

  const runMission = async () => {
    if (!bot || missionObjective.trim().length < 3) return;
    setRunningMission(true);
    try {
      const data = await fetchJson<{ missionId: string; status: string; deduplicated?: boolean }>(
        `/api/bots/${encodeURIComponent(bot.id)}/run`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Idempotency-Key": crypto.randomUUID() },
          body: JSON.stringify({ objective: missionObjective.trim(), context: missionContext.trim() }),
        }
      );
      setLastMission({ id: data.missionId, status: data.status ?? "PENDING" });
      notify("Missão do bot entregue ao worker durável", "success");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Falha ao iniciar missão do bot.", "error");
    } finally {
      setRunningMission(false);
    }
  };

  const duplicate = async () => {
    if (!bot) return;
    try {
      const data = await fetchJson<{ bot: { id: string } }>(
        `/api/bots/${encodeURIComponent(bot.id)}/duplicate`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }
      );
      notify("Bot duplicado", "success");
      router.push(`/bots/${data.bot.id}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Falha ao duplicar bot.", "error");
    }
  };

  const toggleArchive = async () => {
    if (!bot) return;
    try {
      const data = await fetchJson<{ bot: BotDetail }>(`/api/bots/${encodeURIComponent(bot.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isArchived: !bot.isArchived }),
      });
      setBot({
        ...data.bot,
        tools: Array.isArray(data.bot.tools) ? data.bot.tools : [],
        knowledge: Array.isArray(data.bot.knowledge) ? data.bot.knowledge : [],
      });
      notify(data.bot.isArchived ? "Bot arquivado" : "Bot restaurado", "success");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Falha ao atualizar bot.", "error");
    }
  };

  const uploadAvatar = async (file: File) => {
    if (!bot || uploadingAvatar) return;
    if (file.size > 2 * 1024 * 1024) {
      notify("Imagem deve ter até 2 MB.", "error");
      return;
    }
    setUploadingAvatar(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const data = await fetchJson<{ avatarUrl: string }>(
        `/api/bots/${encodeURIComponent(bot.id)}/avatar`,
        { method: "POST", body: form }
      );
      update({ avatarUrl: data.avatarUrl } as Partial<BotDetail>);
      notify("Avatar persistido", "success");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Falha no upload do avatar.", "error");
    } finally {
      setUploadingAvatar(false);
    }
  };

  const removeAvatarImage = async () => {
    if (!bot || !bot.avatarUrl) return;
    try {
      await fetchJson(`/api/bots/${encodeURIComponent(bot.id)}/avatar`, { method: "DELETE" });
      update({ avatarUrl: null } as Partial<BotDetail>);
      notify("Imagem removida — usando avatar da biblioteca/emoji", "success");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Falha ao remover imagem.", "error");
    }
  };

  const addKnowledge = () => {
    if (!bot) return;
    if (bot.knowledge.length >= BOT_LIMITS.knowledgeItems) {
      notify(`Máximo de ${BOT_LIMITS.knowledgeItems} entradas de conhecimento.`, "error");
      return;
    }
    update({
      knowledge: [...bot.knowledge, { id: crypto.randomUUID(), title: "", content: "" }],
    });
  };

  const updateKnowledge = (id: string, patch: Partial<BotKnowledgeEntryDTO>) => {
    if (!bot) return;
    update({ knowledge: bot.knowledge.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)) });
  };

  const removeKnowledge = (id: string) => {
    if (!bot) return;
    update({ knowledge: bot.knowledge.filter((entry) => entry.id !== id) });
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[var(--base)] text-[var(--text-primary)]">
        <Header />
        <main className="mx-auto max-w-5xl px-4 py-10 text-sm text-[var(--text-muted)]">Carregando bot…</main>
      </div>
    );
  }

  if (error || !bot) {
    return (
      <div className="min-h-screen bg-[var(--base)] text-[var(--text-primary)]">
        <Header />
        <main className="mx-auto max-w-5xl space-y-4 px-4 py-10">
          <div className="rounded-2xl border border-rose-500/40 bg-rose-500/5 p-4 text-sm text-rose-300">
            {error ?? "Bot não encontrado."}
          </div>
          <button
            type="button"
            onClick={() => router.push("/bots")}
            className="rounded-xl border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            ← Voltar para Bots
          </button>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--base)] pb-24 text-[var(--text-primary)]">
      <Header />
      <main className="mx-auto max-w-5xl space-y-5 px-4 py-8 sm:px-8">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <BotAvatar name={bot.name} avatar={bot.avatar} avatarUrl={bot.avatarUrl} size={52} />
            <div className="min-w-0">
              <p className="text-[10px] font-mono uppercase tracking-[0.22em] text-[var(--selo)]">AMBIENTE DO BOT</p>
              <h1 className="break-words text-2xl font-black tracking-tight sm:text-3xl">{bot.name || "Bot sem nome"}</h1>
              <p className="mt-1 break-all font-mono text-[11px] text-[var(--text-muted)]">{displayBotHandle(bot.handle) ?? "identificador pendente"}</p>
              <p className="text-xs text-[var(--text-muted)]">
                {bot.isArchived ? "Arquivado — restaure para usar no Chat." : "Disponível no seletor de bot do Chat."}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => setView("ambiente")}
              aria-current={view === "ambiente"}
              className={`rounded-xl px-3 py-1.5 font-semibold cursor-pointer ${
                view === "ambiente"
                  ? "bg-[var(--selo)] text-[var(--base)]"
                  : "border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              Ambiente
            </button>
            <button
              type="button"
              onClick={() => setView("personalizacao")}
              aria-current={view === "personalizacao"}
              className={`rounded-xl px-3 py-1.5 font-semibold cursor-pointer ${
                view === "personalizacao"
                  ? "bg-[var(--selo)] text-[var(--base)]"
                  : "border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              Personalização
            </button>
            <button
              type="button"
              onClick={() => router.push("/bots")}
              className="rounded-xl border border-[var(--border)] px-3 py-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              ← Bots
            </button>
            <button
              type="button"
              onClick={() => router.push(`/chat?bot=${encodeURIComponent(bot.id)}`)}
              className="rounded-xl border border-[var(--border)] px-3 py-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              Abrir no Chat
            </button>
            <button
              type="button"
              onClick={() => void duplicate()}
              className="rounded-xl border border-[var(--border)] px-3 py-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              Duplicar
            </button>
            <button
              type="button"
              onClick={() => void toggleArchive()}
              className="rounded-xl border border-[var(--border)] px-3 py-1.5 text-rose-300 hover:text-rose-200 cursor-pointer"
            >
              {bot.isArchived ? "Restaurar" : "Arquivar"}
            </button>
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving}
              className="rounded-xl bg-[var(--selo)] px-4 py-1.5 font-semibold text-[var(--base)] disabled:opacity-40 cursor-pointer"
            >
              {saving ? "Salvando…" : "Salvar"}
            </button>
          </div>
        </div>

{view === "ambiente" ? (
          <BotEnvironment bot={bot} onBotChanged={loadBot} notify={notify} />
        ) : (
        <>
        <Section title="Identidade" hint="Como o bot aparece no hub e no cabeçalho do Chat.">
          <div className="flex items-center gap-3">
            <BotAvatar name={bot.name} avatar={bot.avatar} avatarUrl={bot.avatarUrl} size={56} />
            <div className="flex flex-wrap gap-2 text-xs">
              <label
                className={`rounded-xl border border-[var(--border)] px-3 py-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] ${
                  uploadingAvatar ? "pointer-events-none opacity-40" : "cursor-pointer"
                }`}
              >
                {uploadingAvatar ? "Enviando…" : "Enviar imagem"}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  disabled={uploadingAvatar || bot.isArchived}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (file) void uploadAvatar(file);
                  }}
                />
              </label>
              {bot.avatarUrl ? (
                <button
                  type="button"
                  onClick={() => void removeAvatarImage()}
                  className="rounded-xl border border-rose-500/40 px-3 py-1.5 text-rose-300 hover:text-rose-200 cursor-pointer"
                >
                  Remover imagem
                </button>
              ) : null}
            </div>
          </div>
          <BotAvatarLibraryGrid
            value={isBotAvatarId(bot.avatar) ? bot.avatar : null}
            onSelect={(avatarId) => update({ avatar: avatarId })}
            disabled={bot.isArchived}
          />
          <label className="block space-y-1">
            <span className="text-[11px] text-[var(--text-muted)]">
              Emoji alternativo (usado se nenhum avatar da biblioteca estiver selecionado)
            </span>
            <input
              type="text"
              value={isBotAvatarId(bot.avatar ?? "") ? "" : bot.avatar ?? ""}
              onChange={(e) => update({ avatar: e.target.value })}
              maxLength={BOT_LIMITS.avatar}
              placeholder="🫽"
              className={fieldClass}
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] text-[var(--text-muted)]">Nome</span>
            <input
              type="text"
              value={bot.name}
              onChange={(e) => update({ name: e.target.value })}
              maxLength={BOT_LIMITS.name}
              className={fieldClass}
            />
          </label>
          <p className="break-all font-mono text-[11px] text-[var(--text-muted)]">
            Identificador do bot: {displayBotHandle(bot.handle) ?? "será atribuído ao salvar"}
          </p>
          <label className="block space-y-1">
            <span className="text-[11px] text-[var(--text-muted)]">Descrição ({bot.description?.length ?? 0}/{BOT_LIMITS.description})</span>
            <textarea
              value={bot.description ?? ""}
              onChange={(e) => update({ description: e.target.value })}
              maxLength={BOT_LIMITS.description}
              rows={2}
              className={fieldClass}
              placeholder="O que este bot faz e para quem?"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] text-[var(--text-muted)]">Status</span>
            <select
              value={
                bot.isArchived || bot.status === "archived"
                  ? "archived"
                  : bot.status === "draft"
                    ? "draft"
                    : "active"
              }
              onChange={(e) => update({ status: e.target.value })}
              className={fieldClass}
            >
              <option value="active">Ativo</option>
              <option value="draft">Rascunho</option>
              <option value="archived">Arquivado</option>
            </select>
          </label>
        </Section>

        <Section
          title="Instruções"
          hint="Prioridade alta no prompt: objetivo, tom, escopo e limites. Segurança do runtime continua acima disso."
        >
          <textarea
            value={bot.instructions ?? ""}
            onChange={(e) => update({ instructions: e.target.value })}
            maxLength={BOT_LIMITS.instructions}
            rows={8}
            className={fieldClass}
            placeholder="Ex.: Você é um revisor de contratos. Sempre aponte riscos, cite a cláusula e proponha redação alternativa. Nunca dê parecer jurídico definitivo."
          />
          <p className="text-right text-[10px] font-mono text-[var(--text-muted)]">
            {bot.instructions?.length ?? 0}/{BOT_LIMITS.instructions}
          </p>
        </Section>

        <Section
          title="Ferramentas"
          hint="Somente as marcadas são executadas. O terminal isolado é risco alto e depende da configuração do servidor."
        >
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {BOT_TOOL_CATALOG.map((tool) => {
              const enabled =
                tool.id === "computer"
                  ? !bot.tools.includes("computer:off")
                  : bot.tools.includes(tool.id);
              return (
                <li key={tool.id}>
                  <label
                    className={`flex cursor-pointer items-start gap-2 rounded-xl border p-3 transition-colors ${
                      enabled
                        ? "border-[var(--selo)]/50 bg-[var(--selo)]/10"
                        : "border-[var(--border)] bg-[var(--base)]/40"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={enabled}
                      onChange={() => toggleTool(tool.id)}
                      className="mt-0.5 h-4 w-4 accent-[var(--selo)]"
                    />
                    <span className="min-w-0">
                      <span className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                        {tool.label}
                        {tool.risk === "high" ? (
                          <span className="rounded border border-amber-500/40 px-1 text-[9px] text-amber-300">
                            risco alto
                          </span>
                        ) : null}
                      </span>
                      <span className="mt-0.5 block text-[11px] text-[var(--text-muted)]">{tool.description}</span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </Section>

        <Section
          title="Bot leve (serverless)"
          hint="Execução na fila durável gratuita existente (Vercel/Actions + Neon), sem serviço novo. Ligado, o bot perde computador/navegador, terminal, arquivos, exportações e conectores — mesmo marcados acima — e ganha um teto de passos de modelo por execução. A agenda 07/13/19 continua valendo quando ligada."
        >
          <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-[var(--border)] bg-[var(--base)]/40 p-3">
            <input
              type="checkbox"
              checked={lightProfile.enabled}
              disabled={lightSaving || bot.status !== "active" || bot.isArchived}
              onChange={(e) =>
                void saveLightProfile({ ...lightProfile, enabled: e.target.checked })
              }
              className="mt-0.5 h-4 w-4 accent-[var(--selo)]"
              data-testid="bot-light-toggle"
            />
            <span className="min-w-0">
              <span className="block text-xs font-semibold text-[var(--text-primary)]">
                Perfil leve {lightProfile.enabled ? "ligado" : "desligado"}
              </span>
              <span className="mt-0.5 block text-[11px] text-[var(--text-muted)]">
                Só raciocínio e notas de trabalho (se já habilitadas). Se o objetivo exigir
                ferramenta fora do perfil, o bot registra o bloqueio em vez de simular.
                {bot.status !== "active" || bot.isArchived
                  ? " Ative o bot para ligar o perfil leve."
                  : ""}
              </span>
            </span>
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] text-[var(--text-muted)]">
              Teto de passos de modelo por execução (1 a {LIGHT_BOT_MAX_STEPS})
            </span>
            <select
              value={lightProfile.maxSteps}
              disabled={lightSaving}
              onChange={(e) =>
                void saveLightProfile({ ...lightProfile, maxSteps: Number(e.target.value) })
              }
              className={fieldClass}
              data-testid="bot-light-max-steps"
            >
              {Array.from({ length: LIGHT_BOT_MAX_STEPS }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  {n} passos
                </option>
              ))}
            </select>
          </label>
        </Section>

        <Section
          title="Delegar uma missão"
          hint="O perfil salvo do bot é carregado no runtime. A missão continua na fila durável mesmo se você sair desta página; escritas externas continuam sujeitas aos gates existentes."
        >
          <label className="block space-y-1">
            <span className="text-[11px] text-[var(--text-muted)]">Objetivo da missão</span>
            <textarea
              value={missionObjective}
              onChange={(e) => setMissionObjective(e.target.value)}
              maxLength={500}
              rows={2}
              className={fieldClass}
              placeholder={`Ex.: ${bot.name} — analise os arquivos do workspace e entregue um resumo com evidências.`}
              data-testid="bot-mission-objective"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] text-[var(--text-muted)]">Contexto opcional</span>
            <textarea
              value={missionContext}
              onChange={(e) => setMissionContext(e.target.value)}
              maxLength={6000}
              rows={3}
              className={fieldClass}
              placeholder="Inclua referências, escopo ou resultado esperado."
            />
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void runMission()}
              disabled={runningMission || bot.status !== "active" || bot.isArchived || missionObjective.trim().length < 3}
              className="rounded-xl bg-[var(--selo)] px-4 py-2 text-xs font-semibold text-[var(--base)] disabled:cursor-not-allowed disabled:opacity-40"
              data-testid="bot-run-mission"
            >
              {runningMission ? "Enfileirando…" : "Iniciar missão"}
            </button>
            {bot.status !== "active" || bot.isArchived ? (
              <span className="text-[11px] text-amber-300">Ative e salve o bot antes de delegar.</span>
            ) : null}
            {lastMission ? (
              <span role="status" className="text-[11px] text-emerald-300">
                Missão {lastMission.id.slice(0, 8)} enfileirada · {lastMission.status}
              </span>
            ) : null}
          </div>
        </Section>

        <Section
          title="Conhecimento"
          hint="Trechos de referência injetados no contexto do bot. Use como fonte, não como histórico de conversa."
        >
          <div className="space-y-2">
            {bot.knowledge.length === 0 ? (
              <p className="text-[11px] text-[var(--text-muted)]">Nenhuma entrada ainda.</p>
            ) : (
              bot.knowledge.map((entry) => (
                <div key={entry.id} className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--base)]/40 p-3">
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={entry.title}
                      onChange={(e) => updateKnowledge(entry.id, { title: e.target.value })}
                      maxLength={BOT_LIMITS.knowledgeTitle}
                      placeholder="Título (ex.: Política de descontos)"
                      className={fieldClass}
                    />
                    <button
                      type="button"
                      onClick={() => removeKnowledge(entry.id)}
                      className="shrink-0 rounded-lg border border-[var(--border)] px-2 py-1 text-[11px] text-rose-300 hover:text-rose-200 cursor-pointer"
                    >
                      Remover
                    </button>
                  </div>
                  <textarea
                    value={entry.content}
                    onChange={(e) => updateKnowledge(entry.id, { content: e.target.value })}
                    maxLength={BOT_LIMITS.knowledgeContent}
                    rows={4}
                    placeholder="Conteúdo que o bot deve usar como referência."
                    className={fieldClass}
                  />
                  <p className="text-right text-[10px] font-mono text-[var(--text-muted)]">
                    {entry.content.length}/{BOT_LIMITS.knowledgeContent}
                  </p>
                </div>
              ))
            )}
            <button
              type="button"
              onClick={addKnowledge}
              className="rounded-xl border border-[var(--selo)]/50 bg-[var(--selo)]/10 px-3 py-1.5 text-xs font-mono text-[var(--selo)] hover:bg-[var(--selo)]/20 cursor-pointer"
            >
              + Adicionar entrada
            </button>
          </div>
        </Section>

        <Section
          title="Arquivos do bot"
          hint="PDF, Markdown, Excel, CSV e texto como contexto e regras de referência do bot."
        >
          <BotFilesSection botId={bot.id} botName={bot.name} archived={bot.isArchived} notify={notify} />
        </Section>

        <Section
          title="Skills"
          hint="Catálogo de skills do Plutão: ligue só as que este bot deve seguir."
        >
          <BotSkillsSection botId={bot.id} botName={bot.name} archived={bot.isArchived} notify={notify} />
        </Section>

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <Section title="Modelo" hint="O modelo do bot precede a preferência da conta, respeitando o plano.">
            <select
              value={bot.model ?? ""}
              onChange={(e) => update({ model: e.target.value || null })}
              className={fieldClass}
            >
              <option value="">Modelo padrão da conta</option>
              {modelOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
          </Section>

          <Section title="Memória" hint="Sem memória, cada resposta considera apenas a mensagem atual.">
            <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--base)]/40 p-3">
              <span className="text-xs text-[var(--text-secondary)]">
                {bot.memoryEnabled
                  ? "Memória de conversa ativada (usa os últimos turnos)."
                  : "Memória desativada (resposta isolada por mensagem)."}
              </span>
              <input
                type="checkbox"
                checked={bot.memoryEnabled}
                onChange={(e) => update({ memoryEnabled: e.target.checked })}
                className="h-4 w-4 accent-[var(--selo)]"
                aria-label="Memória de conversa"
              />
            </label>
          </Section>
        </div>

        <Section title="Abertura" hint="Mensagem mostrada ao abrir uma conversa nova com este bot.">
          <textarea
            value={bot.welcomeMessage ?? ""}
            onChange={(e) => update({ welcomeMessage: e.target.value })}
            maxLength={BOT_LIMITS.welcomeMessage}
            rows={3}
            className={fieldClass}
            placeholder="Ex.: Vamos revisar seu contrato. Cole o texto ou anexe o arquivo."
          />
        </Section>

        <Section
          title="Teste"
          hint="Dry-run da configuração: valida identidade, instruções, ferramentas, conhecimento, modelo, memória e abertura. Nenhuma ferramenta é executada."
        >
          <button
            type="button"
            onClick={() => void runTest()}
            disabled={testing}
            className="rounded-xl border border-[var(--selo)]/50 bg-[var(--selo)]/10 px-3 py-1.5 text-xs font-mono text-[var(--selo)] hover:bg-[var(--selo)]/20 disabled:opacity-40 cursor-pointer"
          >
            {testing ? "Testando…" : "Testar configuração"}
          </button>
          {diagnosis ? (
            <div className="space-y-3">
              <p className={`text-xs font-semibold ${diagnosis.ok ? "text-emerald-300" : "text-rose-300"}`}>
                {diagnosis.ok ? "Configuração válida." : "Corrija os erros antes de usar o bot."}
              </p>
              <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {diagnosis.checks.map((check) => (
                  <li
                    key={check.id}
                    className={`flex items-start gap-2 rounded-xl border p-2.5 text-[11px] ${CHECK_STYLES[check.status]}`}
                  >
                    <span className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${CHECK_DOTS[check.status]}`} aria-hidden />
                    <span>
                      <span className="block font-semibold">{check.label}</span>
                      <span className="block text-[var(--text-secondary)]">{check.detail}</span>
                    </span>
                  </li>
                ))}
              </ul>
              <div className="rounded-xl border border-[var(--border)] bg-[var(--base)]/40 p-3">
                <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--text-muted)]">
                  Plano de teste sugerido
                </p>
                <ol className="mt-1 space-y-0.5 text-[11px] text-[var(--text-secondary)]">
                  {diagnosis.plan.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ol>
                <p className="mt-2 text-[10px] text-[var(--text-muted)]">
                  Nenhuma ferramenta foi executada neste teste ({diagnosis.testedAt}).
                </p>
              </div>
            </div>
          ) : null}
        </Section>
        </>
        )}
      </main>

      <div className="pointer-events-none fixed bottom-4 right-4 z-[110] space-y-2">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            role="status"
            className={`pointer-events-auto rounded-xl border px-3 py-2 text-xs shadow-lg ${
              toast.type === "error"
                ? "border-rose-500/40 bg-rose-950/80 text-rose-200"
                : toast.type === "success"
                  ? "border-emerald-500/40 bg-emerald-950/80 text-emerald-200"
                  : "border-[var(--border)] bg-[var(--surface)] text-[var(--text-primary)]"
            }`}
          >
            {toast.message}
          </div>
        ))}
      </div>
    </div>
  );
}
