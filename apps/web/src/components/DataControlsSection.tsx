"use client";

import { useEffect, useState } from "react";
import { ConfirmDialog, SkeletonList } from "@/components/ui/foundation";
import { DEFAULT_PRIVACY, resolvePrivacy, type PrivacyPreferences } from "@/lib/preferences/privacy";

type ToastFn = (message: string, type?: "success" | "info" | "warning" | "error", title?: string) => void;

type Props = {
  userEmail: string;
  onExport: () => void;
  onNotify: ToastFn;
  onOpenClearLocal: () => void;
  onOpenDeleteAccount: () => void;
};

/**
 * Controles de dados (fatia 7): toggles de privacidade REAIS — gravados no
 * servidor (`preferences.privacy`) e respeitados (memória dos bots e links
 * de compartilhamento). O antigo "Melhorar o modelo" saiu: não existe
 * treinamento com interações do usuário para controlar.
 */
export function DataControlsSection({
  userEmail,
  onExport,
  onNotify,
  onOpenClearLocal,
  onOpenDeleteAccount,
}: Props) {
  const [privacy, setPrivacy] = useState<PrivacyPreferences>(DEFAULT_PRIVACY);
  const [loadingPrivacy, setLoadingPrivacy] = useState(true);
  const [savingKey, setSavingKey] = useState<keyof PrivacyPreferences | null>(null);
  const [clearingArtifacts, setClearingArtifacts] = useState(false);
  const [confirm, setConfirm] = useState<"conversations" | "artifacts" | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/user/preferences", { cache: "no-store" });
        if (!res.ok) throw new Error("load");
        const data = await res.json();
        if (!cancelled) setPrivacy(resolvePrivacy(data.preferences));
      } catch {
        if (!cancelled) onNotify("Não foi possível carregar suas preferências de privacidade", "error");
      } finally {
        if (!cancelled) setLoadingPrivacy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // onNotify é estável o bastante; carregar uma vez.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const togglePrivacy = async (key: keyof PrivacyPreferences) => {
    const next = { ...privacy, [key]: !privacy[key] };
    setPrivacy(next);
    setSavingKey(key);
    try {
      const res = await fetch("/api/user/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ privacy: { [key]: next[key] } }),
      });
      if (!res.ok) throw new Error("save");
      onNotify(
        key === "memories"
          ? next.memories
            ? "Memórias ligadas: os bots voltam a recordar o que guardaram"
            : "Memórias desligadas: os bots não recordam memórias nas próximas missões"
          : next.shareLinks
            ? "Links de compartilhamento permitidos"
            : "Novos links de compartilhamento bloqueados (links já gerados continuam valendo)",
        "success"
      );
    } catch {
      setPrivacy(privacy);
      onNotify("Não foi possível salvar — nada mudou", "error");
    } finally {
      setSavingKey(null);
    }
  };

  const Toggle = ({ k, label }: { k: keyof PrivacyPreferences; label: string }) => (
    <button
      type="button"
      role="switch"
      aria-checked={privacy[k]}
      aria-label={label}
      disabled={loadingPrivacy || savingKey !== null}
      onClick={() => void togglePrivacy(k)}
      className="flex min-h-11 min-w-11 shrink-0 items-center justify-center disabled:opacity-50 cursor-pointer"
    >
      <span
        className={`relative h-6 w-11 rounded-full transition-colors ${
          privacy[k] ? "bg-[var(--selo)]" : "bg-[var(--border)]"
        }`}
      >
        <span
          className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
            privacy[k] ? "translate-x-5" : "translate-x-0"
          }`}
        />
      </span>
    </button>
  );

  const deleteArtifacts = async () => {
    setConfirm(null);
    setClearingArtifacts(true);
    try {
      const res = await fetch("/api/artifacts", { method: "DELETE" });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || "Falha ao excluir arquivos");
      }
      onNotify("Todos os arquivos/artefatos foram excluídos", "warning");
    } catch (e) {
      onNotify(e instanceof Error ? e.message : "Erro ao excluir arquivos", "error");
    } finally {
      setClearingArtifacts(false);
    }
  };

  return (
    <section className="plutao-stagger-in rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
      <div className="border-b border-[var(--border)] pb-4">
        <h2 className="text-base font-semibold tracking-tight">Controles de dados</h2>
        <p className="mt-1 text-xs text-[var(--text-muted)]">
          Gerencie o que o Plutão guarda, usa e o que você pode apagar. Cada controle aqui muda um
          comportamento real no servidor.
        </p>
      </div>

      <button
        type="button"
        onClick={() => {
          void (async () => {
            try {
              const res = await fetch("/api/artifacts");
              const d = await res.json().catch(() => ({}));
              const n = Array.isArray(d.artifacts) ? d.artifacts.length : 0;
              onNotify(
                n === 0
                  ? "Nenhum arquivo armazenado no momento"
                  : `${n} arquivo(s) no seu espaço. Use "Excluir todos os arquivos" para remover.`,
                "info"
              );
            } catch {
              onNotify("Não foi possível listar arquivos", "error");
            }
          })();
        }}
        className="min-h-11 w-full rounded-lg px-1 py-3 text-left transition-colors hover:bg-[var(--base)]/40 cursor-pointer"
      >
        <span className="flex items-start justify-between gap-3">
          <span>
            <span className="block text-sm font-medium text-[var(--text-primary)]">Gerenciar armazenamento</span>
            <span className="mt-1 block text-xs leading-relaxed text-[var(--text-muted)]">
              Veja quantos arquivos e artefatos você enviou ao Plutão. Você pode excluí-los a qualquer
              momento.
            </span>
          </span>
          <span className="mt-0.5 text-lg leading-none text-[var(--text-muted)]">›</span>
        </span>
      </button>

      {loadingPrivacy ? (
        <SkeletonList rows={2} />
      ) : (
        <>
          <div className="flex items-start justify-between gap-3 border-t border-[var(--border)]/60 py-3">
            <div className="min-w-0">
              <h3 className="text-sm font-medium">Personalizar com memórias</h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
                Ligado: os bots recordam as memórias duráveis que guardaram ao iniciar missões.
                Desligado: nenhuma memória é injetada no contexto — elas continuam guardadas, só não
                são usadas.
              </p>
            </div>
            <Toggle k="memories" label="Personalizar com memórias" />
          </div>

          <div className="flex items-start justify-between gap-3 border-t border-[var(--border)]/60 py-3">
            <div className="min-w-0">
              <h3 className="text-sm font-medium">Permitir compartilhamento de links</h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
                Ligado: você pode gerar link de conversa ou missão para compartilhar. Desligado: o
                servidor recusa gerar novos links. Links já gerados continuam valendo até você
                desativá-los na conversa ou missão.
              </p>
            </div>
            <Toggle k="shareLinks" label="Permitir compartilhamento de links" />
          </div>

          <p className="border-t border-[var(--border)]/60 py-3 text-xs leading-relaxed text-[var(--text-muted)]">
            O Plutão não treina modelos com as suas interações — por isso não existe um controle de
            &quot;melhorar o modelo&quot; aqui.
          </p>
        </>
      )}

      <div className="flex flex-col justify-between gap-3 border-t border-[var(--border)]/60 py-3 sm:flex-row sm:items-center">
        <div>
          <h3 className="text-sm font-medium">Exportar seus dados</h3>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            Download em JSON com preferências, agente e configurações locais.
          </p>
        </div>
        <button
          type="button"
          onClick={onExport}
          className="min-h-11 shrink-0 self-start rounded-xl border border-[var(--border)] px-4 text-sm font-medium transition-colors hover:border-[var(--selo)]/50 cursor-pointer sm:self-auto"
        >
          Exportar JSON
        </button>
      </div>

      <div className="space-y-1 border-t border-[var(--border)]/60 pt-2">
        <button
          type="button"
          onClick={() => setConfirm("conversations")}
          className="min-h-11 w-full py-2 text-left text-sm text-[var(--danger)] transition-opacity hover:opacity-80 cursor-pointer"
        >
          Excluir histórico de conversas neste dispositivo
        </button>
        <button
          type="button"
          disabled={clearingArtifacts}
          onClick={() => setConfirm("artifacts")}
          className="min-h-11 w-full py-2 text-left text-sm text-[var(--danger)] transition-opacity hover:opacity-80 disabled:opacity-50 cursor-pointer"
        >
          {clearingArtifacts ? "Excluindo arquivos…" : "Excluir todos os arquivos"}
        </button>
        <button
          type="button"
          onClick={onOpenClearLocal}
          className="min-h-11 w-full py-2 text-left text-sm text-[var(--danger)] transition-opacity hover:opacity-80 cursor-pointer"
        >
          Limpar cache e preferências locais
        </button>
        <button
          type="button"
          onClick={onOpenDeleteAccount}
          className="min-h-11 w-full py-2 text-left text-sm font-medium text-[var(--danger)] transition-opacity hover:opacity-80 cursor-pointer"
        >
          Excluir conta
        </button>
      </div>

      <ConfirmDialog
        open={confirm === "conversations"}
        title="Excluir histórico neste dispositivo?"
        detail={{
          does: "Remove a cópia local do histórico de conversas guardada neste navegador.",
          doesNot: "Não apaga as conversas salvas no servidor — elas continuam na sua conta.",
          target: userEmail || undefined,
          reversible: false,
          requestedBy: "Você, em Configurações → Privacidade",
        }}
        confirmLabel="Excluir cópia local"
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          setConfirm(null);
          if (typeof window !== "undefined" && userEmail) {
            localStorage.removeItem(`plutao_chat_${userEmail}`);
          }
          onNotify("Histórico de conversas removido neste dispositivo", "warning");
        }}
      />
      <ConfirmDialog
        open={confirm === "artifacts"}
        title="Excluir todos os arquivos?"
        detail={{
          does: "Apaga todos os arquivos e artefatos da sua conta no servidor.",
          doesNot: "Não apaga conversas, missões nem bots.",
          target: userEmail || undefined,
          reversible: false,
          requestedBy: "Você, em Configurações → Privacidade",
        }}
        confirmLabel="Excluir arquivos"
        busy={clearingArtifacts}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void deleteArtifacts()}
      />
    </section>
  );
}
