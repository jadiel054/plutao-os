"use client";

import { useState } from "react";

/**
 * Front 2 — artefatos duráveis da missão no Cockpit (download + preview privado).
 *
 * Download: GET /api/artifacts/[id]/content (owner-checked, attachment).
 * Preview: GET /api/artifacts/[id]/preview (owner-checked, só texto). HTML é
 * renderizado num iframe com `sandbox=""` (sem scripts) — o conteúdo gerado
 * pelo modelo nunca executa na origem do app.
 */

export type MissionArtifactDisplay = {
  id: string;
  name: string;
  type: string;
  size: number;
  format?: string | null;
  path?: string | null;
  isBinary?: boolean;
  previewable?: boolean;
  createdAt?: string | null;
};

function formatSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(2)} MB`;
}

function formatAt(at?: string | null): string {
  if (!at) return "";
  try {
    const d = new Date(at);
    if (Number.isNaN(d.getTime())) return at;
    return d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  } catch {
    return at;
  }
}

export function MissionArtifactsPanel({ artifacts }: { artifacts: MissionArtifactDisplay[] }) {
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [previewType, setPreviewType] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  async function openPreview(artifact: MissionArtifactDisplay) {
    if (previewId === artifact.id) {
      setPreviewId(null);
      setPreviewText(null);
      return;
    }
    setPreviewId(artifact.id);
    setPreviewText(null);
    setPreviewError(null);
    setPreviewLoading(true);
    try {
      const response = await fetch(`/api/artifacts/${artifact.id}/preview`, { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error ?? "Falha ao carregar pré-visualização");
      setPreviewText(typeof data.text === "string" ? data.text : "");
      setPreviewType(typeof data.type === "string" ? data.type : artifact.type);
    } catch (reason) {
      setPreviewError(reason instanceof Error ? reason.message : "Falha ao carregar pré-visualização");
    } finally {
      setPreviewLoading(false);
    }
  }

  return (
    <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xs font-mono font-semibold text-[var(--text-muted)]">
          ARTEFATOS GERADOS ({artifacts.length})
        </h2>
        <span className="hidden text-xs font-mono text-[var(--text-muted)] sm:inline">download e preview privados</span>
      </div>

      {artifacts.length === 0 ? (
        <p className="mt-3 text-xs leading-relaxed text-[var(--text-muted)]">
          Nenhum artefato gerado ainda. Artefatos de missões concluídas antes da correção de download não
          foram guardados — execute a missão novamente para gerar o arquivo com download.
        </p>
      ) : (
        <ul className="mt-3 space-y-2">
          {artifacts.map((artifact) => (
            <li key={artifact.id} className="rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-[var(--text-primary)]">{artifact.name}</p>
                  <p className="mt-0.5 font-mono text-xs text-[var(--text-muted)]">
                    {artifact.type} · {formatSize(artifact.size)}
                    {artifact.createdAt ? ` · ${formatAt(artifact.createdAt)}` : ""}
                  </p>
                </div>
                <div className="flex shrink-0 gap-2">
                  {artifact.previewable ? (
                    <button
                      type="button"
                      onClick={() => void openPreview(artifact)}
                      className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--text-secondary)]"
                    >
                      {previewId === artifact.id ? "Fechar preview" : "Pré-visualizar"}
                    </button>
                  ) : null}
                  <a
                    href={`/api/artifacts/${artifact.id}/content`}
                    download={artifact.name}
                    className="rounded-lg bg-[var(--selo)] px-3 py-1.5 text-xs font-semibold text-[var(--base)]"
                  >
                    Baixar
                  </a>
                </div>
              </div>
              {previewId === artifact.id ? (
                <div className="mt-2">
                  {previewLoading ? (
                    <p className="text-xs text-[var(--text-muted)]">Carregando pré-visualização…</p>
                  ) : previewError ? (
                    <p className="text-xs text-[var(--danger)]">{previewError}</p>
                  ) : previewText != null ? (
                    previewType === "text/html" ? (
                      <iframe
                        title={`Pré-visualização de ${artifact.name}`}
                        sandbox=""
                        srcDoc={previewText}
                        className="h-96 w-full rounded-lg border border-[var(--border)] bg-white"
                      />
                    ) : (
                      <pre className="max-h-96 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--border)] bg-[var(--base)] p-3 text-xs leading-relaxed text-[var(--text-secondary)]">
                        {previewText}
                      </pre>
                    )
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
