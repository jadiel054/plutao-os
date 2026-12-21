"use client";

import { useState, useEffect } from "react";

export type ArtifactRef = {
  id: string;
  name: string;
  type: string;
  size: number;
  thumbnailUrl?: string;
};

export interface LongInputModalProps {
  isOpen: boolean;
  initialText: string;
  onClose: () => void;
  onConfirmTransform: (artifact: ArtifactRef) => void;
  onOpenFileSelector?: () => void;
  onError?: (message: string) => void;
}

export function LongInputModal({
  isOpen,
  initialText,
  onClose,
  onConfirmTransform,
  onOpenFileSelector,
  onError,
}: LongInputModalProps) {
  const [content, setContent] = useState(initialText);
  const [isTransforming, setIsTransforming] = useState(false);

  useEffect(() => {
    setContent(initialText);
  }, [initialText, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = originalOverflow;
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const handleTransform = async () => {
    if (!content.trim() || isTransforming) return;
    setIsTransforming(true);
    try {
      const res = await fetch("/api/artifacts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.artifact) {
        onError?.(data.error ?? "Falha ao salvar arquivo");
        return;
      }
      onConfirmTransform({
        id: data.artifact.id,
        name: data.artifact.name,
        type: data.artifact.type,
        size: data.artifact.size,
      });
    } catch {
      onError?.("Erro de rede ao salvar arquivo");
    } finally {
      setIsTransforming(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[10000] flex items-end justify-center bg-black/70 p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] backdrop-blur-sm sm:items-center sm:p-4">
      <div
        className="plutao-sheet-up flex max-h-[calc(100dvh-1.5rem)] w-full max-w-3xl flex-col space-y-4 rounded-[1.75rem] border border-[var(--selo)]/25 bg-[linear-gradient(160deg,color-mix(in_srgb,var(--surface-elevated)_93%,var(--selo)_7%),var(--surface-elevated)_42%)] p-4 shadow-[0_28px_70px_color-mix(in_srgb,var(--base)_78%,transparent)] sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between pb-3 border-b border-[var(--border)] shrink-0">
          <div>
            <h2 className="text-base font-semibold text-[var(--text-primary)]">
              Salvar como arquivo
            </h2>
            <p className="text-xs text-[var(--text-muted)]">
              Textos longos são salvos como arquivo. O chat envia apenas a referência.
            </p>
          </div>
          <button type="button" onClick={onClose} className="plutao-press flex min-h-11 min-w-11 items-center justify-center rounded-full text-sm text-[var(--text-muted)] transition hover:bg-[var(--surface-elevated)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--selo)] cursor-pointer">
            ✕
          </button>
        </div>

        <div className="flex-1 flex flex-col gap-2 min-h-0">
          <label className="text-[10px] uppercase font-mono text-[var(--text-muted)]">
            Conteúdo ({content.length.toLocaleString()} caracteres)
          </label>
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            className="w-full flex-1 min-h-[240px] max-h-[50vh] p-4 rounded-xl border border-[var(--border)] bg-[var(--base)] text-sm text-[var(--text-primary)] focus:outline-none focus:border-[var(--selo)] transition-colors resize-none font-sans leading-relaxed"
            placeholder="Cole ou edite seu texto longo aqui..."
          />
        </div>

        <div className="flex shrink-0 flex-col gap-2 border-t border-[var(--border)] pt-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
          {onOpenFileSelector ? (
            <button
              type="button"
              disabled={isTransforming}
              onClick={() => {
                onClose();
                onOpenFileSelector();
              }}
              className="plutao-press min-h-11 rounded-full border border-[var(--border)] bg-[var(--base)] px-4 text-[13px] font-semibold text-[var(--text-secondary)] transition hover:border-[var(--selo)]/55 hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--selo)] disabled:opacity-50 cursor-pointer"
            >
              📁 Selecionar arquivo local
            </button>
          ) : <div />}
          <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center sm:gap-3">
            <button
              type="button"
              disabled={isTransforming}
              onClick={onClose}
              className="plutao-press min-h-11 rounded-full border border-[var(--border)] bg-[var(--base)] px-5 text-[13px] font-semibold text-[var(--text-secondary)] transition hover:border-[var(--selo)]/55 hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--selo)] disabled:opacity-50 cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={isTransforming || !content.trim()}
              onClick={() => void handleTransform()}
              className="plutao-press inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-[linear-gradient(135deg,var(--user-gradient-start),var(--user-gradient-end))] px-6 text-[13px] font-extrabold text-[var(--base)] shadow-[0_10px_24px_color-mix(in_srgb,var(--selo)_30%,transparent)] transition md:hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--selo)] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
            >
              {isTransforming ? "Salvando…" : "Salvar arquivo"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
