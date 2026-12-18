"use client";

/**
 * Seletor de modelo + esforço de raciocínio. Nasceu junto do "+" do
 * compositor (2026-12-16) e subiu para o topo do chat, perto do balão
 * de nova conversa (Jadiel, 2026-12-17) — no compositor espremia o
 * campo de digitação no mobile.
 *
 * - Pílula compacta: modelo atual · nível de esforço.
 * - Popover (mobile/app: linhas de toque ≥44px e rolagem própria;
 *   desktop: ancorado acima do compositor, sem depender de hover):
 *   Automático, TODOS os modelos de nuvem do catálogo real com estado
 *   honesto (configurado / sem chave no servidor / fora do plano),
 *   modelos locais instalados neste aparelho e os 4 níveis de esforço.
 * - Modelo sem chave ou fora do plano fica visível mas desabilitado,
 *   com o motivo — nunca selecionável fingindo que funciona.
 */
import { useEffect, useRef, useState } from "react";
import {
  EFFORT_CONFIG,
  EFFORT_LEVELS,
  type EffortLevel,
} from "@/lib/chat/effort";
import {
  CHAT_CLOUD_MODELS,
  findChatCloudModel,
  type ChatModelCatalogResponse,
} from "@/lib/chat/modelOptions";
import type { InstalledModel } from "@/lib/models/localModelManager";

type Props = {
  /** Estado real vindo de /api/model/catalog (null = ainda não confirmado). */
  catalog: ChatModelCatalogResponse | null;
  /** Modelo de nuvem escolhido (null = Automático). */
  selectedCloudId: string | null;
  /** Modelo local ativo neste aparelho (null = nuvem). */
  selectedLocal: InstalledModel | null;
  installedModels: InstalledModel[];
  /** Modelo configurado no bot ativo — é o que o Automático usa com ele. */
  botModelId?: string | null;
  effort: EffortLevel;
  disabled?: boolean;
  onSelectCloud: (id: string | null) => void;
  onSelectLocal: (id: string) => void;
  onEffortChange: (level: EffortLevel) => void;
  onManageModels: () => void;
  /** "down" no topo do chat (dropdown abre para baixo); "up" no compositor. */
  placement?: "up" | "down";
};

function Check() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden className="shrink-0 text-[var(--selo)]">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

export function ComposerModelSelector({
  catalog,
  selectedCloudId,
  selectedLocal,
  installedModels,
  botModelId,
  effort,
  disabled,
  onSelectCloud,
  onSelectLocal,
  onEffortChange,
  onManageModels,
  placement = "up",
}: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const cloudModel = findChatCloudModel(selectedCloudId);
  const botModel = findChatCloudModel(botModelId);
  const pillModel = selectedLocal
    ? `Local · ${selectedLocal.name}`
    : cloudModel
      ? cloudModel.shortName
      : botModel
        ? botModel.shortName
        : "Automático";
  const effortLabel = EFFORT_CONFIG[effort].label;
  const availability = new Map((catalog?.models ?? []).map((m) => [m.id, m]));

  const rowClass = (selected: boolean, usable: boolean) =>
    `flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors ${
      selected
        ? "bg-[var(--selo)]/12 text-[var(--text-primary)]"
        : usable
          ? "text-[var(--text-secondary)] hover:bg-[var(--surface)]"
          : "cursor-not-allowed text-[var(--text-muted)] opacity-60"
    }`;

  return (
    <div ref={rootRef} className="relative min-w-0 shrink">
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Modelo ${pillModel}, esforço ${effortLabel}. Trocar modelo ou esforço`}
        title={`Modelo: ${pillModel} · Esforço: ${effortLabel}`}
        onClick={() => setOpen((v) => !v)}
        className="flex h-11 max-w-[8.5rem] items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--base)]/40 px-2.5 text-[11px] text-[var(--text-secondary)] transition-colors hover:border-[var(--selo)]/40 hover:text-[var(--text-primary)] disabled:opacity-40 sm:max-w-[13rem] sm:px-3 sm:text-xs"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden className="shrink-0 text-[var(--selo)]">
          <path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1" />
          <circle cx="12" cy="12" r="3.2" />
        </svg>
        <span className="truncate font-medium">{pillModel}</span>
        <span aria-hidden className="shrink-0 text-[var(--text-muted)]">·</span>
        <span className="shrink-0 font-semibold text-[var(--text-primary)]">{effortLabel}</span>
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden className="shrink-0 text-[var(--text-muted)]">
          <path d={open ? "m6 15 6-6 6 6" : "m6 9 6 6 6-6"} />
        </svg>
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label="Modelo e esforço de raciocínio"
          className={`absolute z-30 max-h-[min(70dvh,34rem)] w-[min(24rem,calc(100vw-2rem))] ${placement === "down" ? "right-0 top-full mt-2" : "bottom-full left-0 mb-2 sm:w-[min(24rem,calc(100vw-5.5rem))]"}` + " overflow-y-auto overscroll-contain rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] p-2 shadow-2xl backdrop-blur-md animate-in fade-in slide-in-from-bottom-1 duration-150"}
        >
          <p className="px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--text-muted)]">
            Modelo
          </p>

          {/* Automático */}
          <button
            type="button"
            aria-pressed={!selectedLocal && !cloudModel}
            onClick={() => {
              onSelectCloud(null);
              setOpen(false);
            }}
            className={rowClass(!selectedLocal && !cloudModel, true)}
          >
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold">Automático</span>
              <span className="block text-[11px] leading-snug text-[var(--text-muted)]">
                {botModel
                  ? `Usa o modelo do bot ativo: ${botModel.name}`
                  : catalog
                    ? catalog.auto.configured
                      ? `Padrão do servidor: ${catalog.auto.label ?? "modelo configurado"}`
                      : "Nenhum modelo configurado no servidor"
                    : "Confirmando o padrão do servidor…"}
              </span>
            </span>
            {!selectedLocal && !cloudModel ? <Check /> : null}
          </button>

          {catalog === null ? (
            <p className="px-3 py-2 text-[11px] leading-snug text-[var(--text-muted)]">
              Ainda não confirmei quais modelos estão configurados no
              servidor — por isso eles ficam desabilitados aqui. O
              Automático e os modelos deste aparelho seguem valendo.
            </p>
          ) : null}

          {CHAT_CLOUD_MODELS.map((model) => {
            const state = availability.get(model.id);
            const usable = Boolean(state?.configured && state?.planAllowed);
            const selected = !selectedLocal && cloudModel?.id === model.id;
            const reason = !state
              ? "estado não confirmado"
              : !state.configured
                ? `sem chave no servidor${state.missingEnv ? ` (${state.missingEnv})` : ""}`
                : !state.planAllowed
                  ? "não liberado no seu plano"
                  : null;
            return (
              <button
                key={model.id}
                type="button"
                disabled={!usable}
                aria-pressed={selected}
                onClick={() => {
                  onSelectCloud(model.id);
                  setOpen(false);
                }}
                className={rowClass(selected, usable)}
              >
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-x-2 text-sm font-semibold">
                    {model.name}
                    {model.recommended && usable ? (
                      <span className="rounded-full bg-[var(--selo)]/15 px-2 py-0.5 text-[10px] font-medium text-[var(--selo)]">
                        recomendado
                      </span>
                    ) : null}
                    {reason ? (
                      <span className="rounded-full border border-[var(--border)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
                        {reason}
                      </span>
                    ) : null}
                  </span>
                  <span className="block text-[11px] leading-snug text-[var(--text-muted)]">
                    {model.providerName} · {model.description}
                  </span>
                </span>
                {selected ? <Check /> : null}
              </button>
            );
          })}

          <p className="px-3 pb-1 pt-3 text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--text-muted)]">
            Neste aparelho
          </p>
          {installedModels.length === 0 ? (
            <p className="px-3 py-1 text-[11px] leading-snug text-[var(--text-muted)]">
              Nenhum modelo local instalado. No app/navegador ele roda no
              próprio aparelho, sem nuvem.
            </p>
          ) : (
            installedModels.map((model) => {
              const selected = selectedLocal?.id === model.id;
              return (
                <button
                  key={model.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    onSelectLocal(model.id);
                    setOpen(false);
                  }}
                  className={rowClass(selected, true)}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">Local · {model.name}</span>
                    <span className="block text-[11px] text-[var(--text-muted)]">
                      Roda neste aparelho (offline)
                    </span>
                  </span>
                  {selected ? <Check /> : null}
                </button>
              );
            })
          )}
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onManageModels();
            }}
            className="flex min-h-11 w-full items-center px-3 text-left text-xs font-semibold text-[var(--selo)] transition-colors hover:underline"
          >
            {installedModels.length === 0 ? "Instalar modelo local" : "Gerenciar modelos"}
          </button>

          <p className="px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--text-muted)]">
            Esforço de raciocínio
          </p>
          <div className="grid grid-cols-4 gap-1 px-1" role="radiogroup" aria-label="Esforço de raciocínio">
            {EFFORT_LEVELS.map((level) => {
              const selected = level === effort;
              return (
                <button
                  key={level}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => onEffortChange(level)}
                  className={`min-h-11 rounded-xl px-1 text-xs font-semibold transition-colors ${
                    selected
                      ? "bg-[var(--selo)] text-[var(--base)]"
                      : "border border-[var(--border)] text-[var(--text-secondary)] hover:border-[var(--selo)]/50 hover:text-[var(--text-primary)]"
                  }`}
                >
                  {EFFORT_CONFIG[level].label}
                </button>
              );
            })}
          </div>
          <p className="px-3 py-2 text-[11px] leading-snug text-[var(--text-muted)]">
            {EFFORT_CONFIG[effort].description}.{" "}
            {selectedLocal
              ? "Com modelo local, o esforço não se aplica — valem os limites do aparelho."
              : effort === "alto" || effort === "max"
                ? "Inclui uma análise prévia real antes da resposta (mais tempo e tokens)."
                : "Alto e Máx incluem uma análise prévia real antes da resposta."}{" "}
            Com imagem ou PDF anexado, o Plutão usa o modelo de visão
            configurado. Se o provedor falhar, tenta o reserva
            configurado (Gemini/Groq), quando houver.
          </p>
        </div>
      ) : null}
    </div>
  );
}
