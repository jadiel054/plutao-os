"use client";
/**
 * Skills do bot (Fatia C) — catálogo + liga/desliga no editor /bots/[id].
 *
 * O catálogo mora aqui (ao lado de Ferramentas) porque skill é capacidade
 * do bot; Conectores continua só com contas/serviços externos, sem duplicar.
 * Skill ligada injeta instruções no prompt do bot (chat e missões);
 * desligar uma skill ligada pede confirmação detalhada.
 *
 * Três superfícies: toque ≥44px, sem hover obrigatório, quebra em 320px,
 * tokens da paleta, sem animação (reduced-motion respeitado por ausência).
 */
import { useCallback, useEffect, useState } from "react";
import { ConfirmModal } from "@/components/ConfirmModal";
import { SKILL_LIMITS } from "@/lib/bots/skills";

type SkillDTO = {
  slug: string;
  name: string;
  description: string;
  whenToUse: string;
  category: string;
};

type Notify = (message: string, type?: "info" | "success" | "error") => void;

async function readError(res: Response): Promise<string> {
  const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
  return data.message || data.error || `Falha na requisição (${res.status})`;
}

export function BotSkillsSection({
  botId,
  botName,
  archived,
  notify,
}: {
  botId: string;
  botName: string;
  archived: boolean;
  notify: Notify;
}) {
  const [activated, setActivated] = useState<boolean | null>(null);
  const [catalog, setCatalog] = useState<SkillDTO[]>([]);
  const [enabledSlugs, setEnabledSlugs] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [busySlug, setBusySlug] = useState<string | null>(null);
  const [disabling, setDisabling] = useState<SkillDTO | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/bots/${encodeURIComponent(botId)}/skills`, { cache: "no-store" });
      if (!res.ok) throw new Error(await readError(res));
      const data = (await res.json()) as {
        activated: boolean;
        catalog: SkillDTO[];
        enabledSlugs: string[];
      };
      setActivated(data.activated);
      setCatalog(Array.isArray(data.catalog) ? data.catalog : []);
      setEnabledSlugs(Array.isArray(data.enabledSlugs) ? data.enabledSlugs : []);
    } catch (err) {
      setActivated(false);
      notify(err instanceof Error ? err.message : "Erro ao carregar skills do bot.", "error");
    } finally {
      setLoading(false);
    }
  }, [botId, notify]);

  useEffect(() => {
    void load();
  }, [load]);

  const setEnabled = async (skill: SkillDTO, enabled: boolean) => {
    setBusySlug(skill.slug);
    try {
      const res = await fetch(`/api/bots/${encodeURIComponent(botId)}/skills`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug: skill.slug, enabled }),
      });
      if (!res.ok) throw new Error(await readError(res));
      setEnabledSlugs((prev) =>
        enabled ? [...new Set([...prev, skill.slug])] : prev.filter((slug) => slug !== skill.slug)
      );
      notify(
        enabled
          ? `Skill ligada neste bot: ${skill.name}. Vale já na próxima resposta.`
          : `Skill desligada neste bot: ${skill.name}.`,
        "success"
      );
      setDisabling(null);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Falha ao salvar skill.", "error");
    } finally {
      setBusySlug(null);
    }
  };

  if (loading) {
    return (
      <p className="text-[11px] text-[var(--text-muted)]" role="status">
        Carregando catálogo de skills…
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
        Skills são instruções prontas do Plutão para um tipo de tarefa. Ligada, a skill entra no
        contexto do bot no chat e nas missões; desligada, sai. No máximo {SKILL_LIMITS.maxEnabledPerBot}{" "}
        ligadas por bot, para não estourar o contexto. Skill não libera ferramenta desligada nem
        conta externa — isso continua em Ferramentas e Conectores.
      </p>

      {activated === false ? (
        <p className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-3 text-[11px] leading-relaxed text-amber-200" role="status">
          Skills ainda não ativadas neste servidor (migration 0055 pendente). O catálogo abaixo é só
          leitura por enquanto; ligar/desligar acende quando a migration for aplicada. O resto do bot
          segue funcionando.
        </p>
      ) : null}

      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {catalog.map((skill) => {
          const enabled = enabledSlugs.includes(skill.slug);
          const busy = busySlug === skill.slug;
          const atLimit = !enabled && enabledSlugs.length >= SKILL_LIMITS.maxEnabledPerBot;
          return (
            <li
              key={skill.slug}
              className={`min-w-0 rounded-xl border p-3 ${
                enabled ? "border-[var(--selo)]/50 bg-[var(--selo)]/10" : "border-[var(--border)] bg-[var(--base)]/40"
              }`}
            >
              <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                <span className="min-w-0 flex-1">
                  <span className="block break-words text-xs font-semibold text-[var(--text-primary)]">
                    {skill.name}
                  </span>
                  <span className="mt-0.5 block text-[10px] font-mono uppercase tracking-wider text-[var(--text-muted)]">
                    {skill.category}
                    {enabled ? " · ligada neste bot" : ""}
                  </span>
                </span>
                <button
                  type="button"
                  disabled={busy || archived || activated !== true || atLimit}
                  aria-pressed={enabled}
                  onClick={() => (enabled ? setDisabling(skill) : void setEnabled(skill, true))}
                  className={`min-h-11 shrink-0 cursor-pointer rounded-xl px-3 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-40 ${
                    enabled
                      ? "border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      : "bg-[var(--selo)] text-[var(--base)]"
                  }`}
                >
                  {busy ? "Salvando…" : enabled ? "Desligar" : "Ligar"}
                </button>
              </div>
              <p className="mt-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">{skill.description}</p>
              <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
                <span className="font-semibold text-[var(--text-secondary)]">Quando usar:</span> {skill.whenToUse}
              </p>
              {atLimit && activated === true ? (
                <p className="mt-1 text-[11px] text-amber-200">
                  Limite de {SKILL_LIMITS.maxEnabledPerBot} skills ligadas atingido.
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>

      {archived ? (
        <p className="text-[11px] text-[var(--text-muted)]">Bot arquivado: restaure para ligar ou desligar skills.</p>
      ) : null}

      <ConfirmModal
        isOpen={disabling !== null}
        title="Desligar skill deste bot?"
        message={
          disabling
            ? `A skill "${disabling.name}" sai do contexto do bot "${botName}" na hora: as próximas respostas e missões não seguem mais essas instruções. Nada é apagado — dá para religar quando quiser, aqui mesmo.`
            : ""
        }
        confirmLabel="Desligar skill"
        cancelLabel="Manter ligada"
        isDanger={false}
        isLoading={busySlug !== null}
        onConfirm={() => {
          if (disabling) void setEnabled(disabling, false);
        }}
        onCancel={() => setDisabling(null)}
      />
    </div>
  );
}
