"use client";
/**
 * Arquivos do bot (Fatia C) — seção do editor /bots/[id].
 *
 * Upload de PDF, Markdown, Excel (.xlsx), CSV e texto para contexto/regras.
 * O servidor extrai o texto e guarda só ele (dito na tela); o conteúdo entra
 * nas respostas do bot rotulado como contexto do usuário, com teto.
 *
 * Três superfícies: toque ≥44px, sem hover obrigatório, quebra em 320px,
 * tokens da paleta, sem animação (reduced-motion respeitado por ausência).
 */
import { useCallback, useEffect, useState } from "react";
import { ConfirmModal } from "@/components/ConfirmModal";
import {
  BOT_FILE_ACCEPT,
  BOT_FILE_KIND_LABELS,
  BOT_FILE_LIMITS,
  type BotFileKind,
} from "@/lib/bots/botFiles";

type BotFileDTO = {
  id: string;
  fileName: string;
  kind: string;
  sizeBytes: number;
  extractedChars: number;
  truncated: boolean;
  createdAt: string | null;
};

type Notify = (message: string, type?: "info" | "success" | "error") => void;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(".", ",")} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`;
}

async function readError(res: Response): Promise<string> {
  const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
  return data.message || data.error || `Falha na requisição (${res.status})`;
}

export function BotFilesSection({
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
  const [files, setFiles] = useState<BotFileDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [removing, setRemoving] = useState<BotFileDTO | null>(null);
  const [removingBusy, setRemovingBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/bots/${encodeURIComponent(botId)}/files`, { cache: "no-store" });
      if (!res.ok) throw new Error(await readError(res));
      const data = (await res.json()) as { activated: boolean; files: BotFileDTO[] };
      setActivated(data.activated);
      setFiles(Array.isArray(data.files) ? data.files : []);
    } catch (err) {
      setActivated(false);
      notify(err instanceof Error ? err.message : "Erro ao carregar arquivos do bot.", "error");
    } finally {
      setLoading(false);
    }
  }, [botId, notify]);

  useEffect(() => {
    void load();
  }, [load]);

  const upload = async (file: File) => {
    if (file.size > BOT_FILE_LIMITS.maxFileBytes) {
      notify(
        `Arquivo acima do limite de ${Math.round(BOT_FILE_LIMITS.maxFileBytes / (1024 * 1024))} MB. Nada foi enviado.`,
        "error"
      );
      return;
    }
    setUploading(true);
    try {
      const form = new FormData();
      form.set("file", file);
      const res = await fetch(`/api/bots/${encodeURIComponent(botId)}/files`, {
        method: "POST",
        body: form,
      });
      if (!res.ok) throw new Error(await readError(res));
      notify(`Arquivo adicionado ao bot: ${file.name}`, "success");
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Falha ao enviar arquivo.", "error");
    } finally {
      setUploading(false);
    }
  };

  const remove = async () => {
    if (!removing) return;
    setRemovingBusy(true);
    try {
      const res = await fetch(
        `/api/bots/${encodeURIComponent(botId)}/files?id=${encodeURIComponent(removing.id)}`,
        { method: "DELETE" }
      );
      if (!res.ok) throw new Error(await readError(res));
      notify(`Arquivo removido: ${removing.fileName}`, "success");
      setRemoving(null);
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Falha ao remover arquivo.", "error");
    } finally {
      setRemovingBusy(false);
    }
  };

  const maxMb = Math.round(BOT_FILE_LIMITS.maxFileBytes / (1024 * 1024));

  return (
    <div className="space-y-3">
      <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
        Envie PDF, Markdown, Excel (.xlsx), CSV ou texto (até {maxMb} MB por arquivo, no máximo{" "}
        {BOT_FILE_LIMITS.maxFilesPerBot} arquivos). O texto é extraído no servidor e{" "}
        <strong className="text-[var(--text-secondary)]">só o texto fica guardado</strong> — o arquivo
        original não é salvo. O bot usa esse conteúdo como contexto nas respostas (até{" "}
        {BOT_FILE_LIMITS.contextBudgetChars.toLocaleString("pt-BR")} caracteres por resposta, somando os
        arquivos), sempre abaixo das regras do Plutão: arquivo não vira ordem para o bot.
      </p>

      {loading ? (
        <p className="text-[11px] text-[var(--text-muted)]" role="status">
          Carregando arquivos…
        </p>
      ) : activated === false ? (
        <p className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-3 text-[11px] leading-relaxed text-amber-200" role="status">
          Arquivos do bot ainda não ativados neste servidor (migration 0055 pendente). Nada foi perdido:
          o resto do bot segue funcionando e esta seção acende quando a migration for aplicada.
        </p>
      ) : (
        <>
          {files.length === 0 ? (
            <p className="text-[11px] text-[var(--text-muted)]">
              Nenhum arquivo ainda. Envie, por exemplo, a tabela de preços, o manual do produto ou as
              regras de atendimento — o bot passa a responder com base neles.
            </p>
          ) : (
            <ul className="space-y-2">
              {files.map((file) => (
                <li
                  key={file.id}
                  className="flex min-w-0 flex-wrap items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--base)]/40 p-3"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-xs font-semibold text-[var(--text-primary)]">
                      {file.fileName}
                    </span>
                    <span className="mt-0.5 block text-[11px] text-[var(--text-muted)]">
                      {BOT_FILE_KIND_LABELS[file.kind as BotFileKind] ?? file.kind} ·{" "}
                      {formatBytes(file.sizeBytes)} · {file.extractedChars.toLocaleString("pt-BR")}{" "}
                      caracteres extraídos
                      {file.truncated ? " (texto cortado no teto de armazenamento)" : ""}
                    </span>
                  </span>
                  <button
                    type="button"
                    disabled={archived}
                    onClick={() => setRemoving(file)}
                    className="min-h-11 shrink-0 cursor-pointer rounded-xl border border-rose-500/40 px-3 text-xs text-rose-300 hover:text-rose-200 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Remover
                  </button>
                </li>
              ))}
            </ul>
          )}

          <label
            className={`inline-flex min-h-11 items-center rounded-xl border border-[var(--selo)]/50 bg-[var(--selo)]/10 px-4 text-xs font-semibold text-[var(--selo)] ${
              uploading || archived || files.length >= BOT_FILE_LIMITS.maxFilesPerBot
                ? "pointer-events-none opacity-40"
                : "cursor-pointer hover:bg-[var(--selo)]/20"
            }`}
          >
            {uploading ? "Extraindo texto…" : "Enviar arquivo"}
            <input
              type="file"
              accept={BOT_FILE_ACCEPT}
              className="hidden"
              disabled={uploading || archived || files.length >= BOT_FILE_LIMITS.maxFilesPerBot}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void upload(file);
              }}
            />
          </label>
          {files.length >= BOT_FILE_LIMITS.maxFilesPerBot ? (
            <p className="text-[11px] text-amber-200" role="status">
              Limite de {BOT_FILE_LIMITS.maxFilesPerBot} arquivos atingido. Remova um para enviar outro.
            </p>
          ) : null}
          {archived ? (
            <p className="text-[11px] text-[var(--text-muted)]">Bot arquivado: restaure para enviar ou remover arquivos.</p>
          ) : null}
        </>
      )}

      <ConfirmModal
        isOpen={removing !== null}
        title="Remover arquivo do bot?"
        message={
          removing
            ? `O arquivo "${removing.fileName}" sai do contexto do bot "${botName}" na hora: as próximas respostas não usam mais esse conteúdo. O texto extraído guardado é apagado e não dá para desfazer — para voltar, é preciso enviar o arquivo de novo.`
            : ""
        }
        confirmLabel="Remover arquivo"
        cancelLabel="Manter arquivo"
        isDanger
        isLoading={removingBusy}
        onConfirm={() => void remove()}
        onCancel={() => setRemoving(null)}
      />
    </div>
  );
}
