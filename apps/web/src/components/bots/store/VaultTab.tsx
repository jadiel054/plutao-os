"use client";

/**
 * Aba Cofre do espaço do Bot Loja (F4).
 *
 * Credenciais do bot em formato final: adicionar (campo de senha, nunca
 * ecoado depois de salvo), listar só site + usuário mascarado, excluir.
 * Mandato de publicação: teto diário + conta declarada no cadastro de
 * afiliado do ML — sem mandato/declaração/token, o botão Publicar
 * explica o que falta em vez de falhar em silêncio.
 *
 * O token do Meta é colado aqui pelo Jadiel (nunca no chat) e nunca
 * volta ao cliente: esta tela só recebe o DTO mascarado.
 */
import { useCallback, useEffect, useState } from "react";
import {
  BOT_CREDENTIAL_PURPOSE_LABELS,
  parseBotVaultBody,
  type BotCredentialPurpose,
  type BotVaultPayload,
} from "@/lib/bots/botVaultView";
import {
  DEFAULT_INSTAGRAM_DAILY_CAP,
  MAX_INSTAGRAM_DAILY_CAP,
  parseBotMandateBody,
  type BotMandatePayload,
} from "@/lib/bots/botMandateView";

function formatWhen(iso: string | null): string {
  if (!iso) return "nunca";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => null)) as { message?: unknown } | null;
  return typeof body?.message === "string" && body.message ? body.message : fallback;
}

const inputClass =
  "w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm";
const labelClass = "block text-[11px] font-mono font-semibold text-[var(--text-muted)] mb-1";

export function VaultTab() {
  const [vault, setVault] = useState<BotVaultPayload | null>(null);
  const [mandate, setMandate] = useState<BotMandatePayload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  // Formulário de credencial (segredo só vive aqui até salvar).
  const [purpose, setPurpose] = useState<BotCredentialPurpose>("instagram_publish");
  const [site, setSite] = useState("instagram.com");
  const [label, setLabel] = useState("Token Meta — publicação Instagram");
  const [username, setUsername] = useState("");
  const [igUserId, setIgUserId] = useState("");
  const [secret, setSecret] = useState("");

  // Formulário do mandato.
  const [maxPerDay, setMaxPerDay] = useState(DEFAULT_INSTAGRAM_DAILY_CAP);
  const [declared, setDeclared] = useState(false);
  const [accountUsername, setAccountUsername] = useState("");

  const refresh = useCallback(async () => {
    try {
      const [vaultRes, mandateRes] = await Promise.all([
        fetch("/api/bots/store/vault", { cache: "no-store" }),
        fetch("/api/bots/store/mandate", { cache: "no-store" }),
      ]);
      if (vaultRes.ok) setVault(parseBotVaultBody(await vaultRes.json().catch(() => null)));
      if (mandateRes.ok) {
        const parsed = parseBotMandateBody(await mandateRes.json().catch(() => null));
        setMandate(parsed);
        if (parsed.mandate) {
          setMaxPerDay(parsed.mandate.constraints.maxPerDay);
          setDeclared(parsed.mandate.constraints.declaredAccount);
          setAccountUsername(parsed.mandate.constraints.accountUsername ?? "");
        }
      }
      setLoadError(null);
    } catch {
      setLoadError("Sem resposta do servidor ao ler o cofre.");
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const saveCredential = useCallback(async () => {
    setBusy("save-credential");
    setNotice(null);
    try {
      const res = await fetch("/api/bots/store/vault", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ site, label, username, purpose, secret, igUserId }),
      });
      if (!res.ok) {
        setNotice({ kind: "error", text: await readErrorMessage(res, "Não consegui salvar.") });
        return;
      }
      const body = (await res.json().catch(() => null)) as { rotated?: unknown } | null;
      setSecret("");
      setNotice({
        kind: "ok",
        text:
          body?.rotated === true
            ? "Credencial atualizada no cofre (a anterior foi substituída)."
            : "Credencial guardada no cofre. O valor não aparece mais — só o bot usa, no servidor.",
      });
      await refresh();
    } catch {
      setNotice({ kind: "error", text: "Sem resposta do servidor ao salvar." });
    } finally {
      setBusy(null);
    }
  }, [site, label, username, purpose, secret, igUserId, refresh]);

  const deleteCredential = useCallback(
    async (id: string) => {
      setBusy(`delete:${id}`);
      setNotice(null);
      try {
        const res = await fetch(`/api/bots/store/vault/${id}`, { method: "DELETE" });
        if (!res.ok) {
          setNotice({ kind: "error", text: await readErrorMessage(res, "Não consegui excluir.") });
          return;
        }
        setNotice({ kind: "ok", text: "Credencial excluída do cofre." });
        await refresh();
      } catch {
        setNotice({ kind: "error", text: "Sem resposta do servidor ao excluir." });
      } finally {
        setBusy(null);
      }
    },
    [refresh]
  );

  const saveMandate = useCallback(async () => {
    setBusy("save-mandate");
    setNotice(null);
    try {
      const res = await fetch("/api/bots/store/mandate", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          maxPerDay,
          declaredAccount: declared,
          accountUsername: accountUsername || null,
        }),
      });
      if (!res.ok) {
        setNotice({ kind: "error", text: await readErrorMessage(res, "Não consegui salvar o mandato.") });
        return;
      }
      setNotice({
        kind: "ok",
        text: declared
          ? `Mandato ativo: até ${maxPerDay} Reel(s)/dia na conta declarada, só item aprovado com link e vídeo aprovado.`
          : "Mandato salvo, mas sem a declaração marcada nada publica. Declare a mídia no cadastro de afiliado do ML e marque aqui.",
      });
      await refresh();
    } catch {
      setNotice({ kind: "error", text: "Sem resposta do servidor ao salvar o mandato." });
    } finally {
      setBusy(null);
    }
  }, [maxPerDay, declared, accountUsername, refresh]);

  const revokeMandate = useCallback(async () => {
    setBusy("revoke-mandate");
    setNotice(null);
    try {
      const res = await fetch("/api/bots/store/mandate", { method: "DELETE" });
      if (!res.ok) {
        setNotice({ kind: "error", text: await readErrorMessage(res, "Não consegui revogar.") });
        return;
      }
      setNotice({ kind: "ok", text: "Mandato revogado. Nada mais publica até você conceder outro." });
      await refresh();
    } catch {
      setNotice({ kind: "error", text: "Sem resposta do servidor ao revogar." });
    } finally {
      setBusy(null);
    }
  }, [refresh]);

  const tableMissing = vault !== null && !vault.tableExists;
  const hasToken = mandate?.hasInstagramCredential ?? false;
  const mandateActive = !!mandate?.mandate && !mandate.mandate.revokedAt;
  const declaredOk = mandate?.mandate?.constraints.declaredAccount === true;
  const cap = mandate?.mandate?.constraints.maxPerDay ?? DEFAULT_INSTAGRAM_DAILY_CAP;
  const publishedToday = mandate?.publishedToday ?? 0;

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2">
        <p className="text-[11px] font-mono font-semibold text-[var(--text-muted)]">
          PRONTIDÃO PARA PUBLICAR NO INSTAGRAM
        </p>
        {loadError && <p className="text-xs text-red-300">{loadError}</p>}
        {tableMissing ? (
          <p className="text-xs text-amber-300">
            Cofre ainda não ativado (migration 0051 aguardando aplicação). Coleta, vídeos e fila
            seguem normais; a publicação liga quando a migration for aplicada.
          </p>
        ) : (
          <ul className="text-xs space-y-1">
            <li>{hasToken ? "✓" : "○"} Token do Meta no cofre{hasToken ? "" : " — cole abaixo (roteiro em docs/INSTAGRAM_PUBLICACAO_ROTEIRO.md)"}</li>
            <li>{mandateActive ? "✓" : "○"} Mandato de publicação{mandateActive ? ` (até ${cap}/dia)` : " — conceda abaixo"}</li>
            <li>{declaredOk ? "✓" : "○"} Conta declarada no cadastro de afiliado do ML{declaredOk ? "" : " — sem declarar, venda não paga comissão"}</li>
            <li>
              Publicados hoje: {publishedToday}
              {mandateActive ? ` de ${cap}` : ""}
            </li>
          </ul>
        )}
        {notice && (
          <p className={`text-xs ${notice.kind === "ok" ? "text-emerald-300" : "text-red-300"}`}>
            {notice.text}
          </p>
        )}
      </div>

      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 space-y-3">
        <p className="text-[11px] font-mono font-semibold text-[var(--text-muted)]">
          CREDENCIAIS DO BOT
        </p>
        {vault && vault.credentials.length === 0 && !tableMissing && (
          <p className="text-xs text-[var(--text-muted)]">
            Nenhuma credencial guardada ainda. A primeira é o token do Meta para publicar.
          </p>
        )}
        {vault?.credentials.map((credential) => (
          <div
            key={credential.id}
            className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border)] p-2"
          >
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold truncate">{credential.label}</p>
              <p className="text-[11px] text-[var(--text-muted)]">
                {credential.site}
                {credential.usernameMasked ? ` · usuário ${credential.usernameMasked}` : ""} ·{" "}
                {BOT_CREDENTIAL_PURPOSE_LABELS[credential.purpose]} · último uso:{" "}
                {formatWhen(credential.lastUsedAt)}
              </p>
            </div>
            <button
              type="button"
              disabled={busy === `delete:${credential.id}`}
              onClick={() => void deleteCredential(credential.id)}
              className="px-3 py-1.5 rounded-lg border border-red-500/50 text-xs font-medium text-red-300 cursor-pointer disabled:opacity-40"
            >
              Excluir
            </button>
          </div>
        ))}

        <div className="space-y-2 pt-1">
          <div>
            <label className={labelClass} htmlFor="vault-purpose">FINALIDADE</label>
            <select
              id="vault-purpose"
              value={purpose}
              onChange={(event) => setPurpose(event.target.value as BotCredentialPurpose)}
              className={inputClass}
            >
              <option value="instagram_publish">
                {BOT_CREDENTIAL_PURPOSE_LABELS.instagram_publish}
              </option>
              <option value="generic">{BOT_CREDENTIAL_PURPOSE_LABELS.generic}</option>
            </select>
          </div>
          <div>
            <label className={labelClass} htmlFor="vault-site">SITE / SERVIÇO</label>
            <input
              id="vault-site"
              value={site}
              onChange={(event) => setSite(event.target.value)}
              className={inputClass}
              autoComplete="off"
            />
          </div>
          <div>
            <label className={labelClass} htmlFor="vault-label">RÓTULO</label>
            <input
              id="vault-label"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              className={inputClass}
              autoComplete="off"
            />
          </div>
          <div>
            <label className={labelClass} htmlFor="vault-username">
              USUÁRIO / @ DA CONTA (aparece mascarado)
            </label>
            <input
              id="vault-username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              className={inputClass}
              autoComplete="off"
              placeholder="@sua_conta_profissional"
            />
          </div>
          {purpose === "instagram_publish" && (
            <div>
              <label className={labelClass} htmlFor="vault-ig-id">
                ID NUMÉRICO DA CONTA PROFISSIONAL (o roteiro mostra onde achar)
              </label>
              <input
                id="vault-ig-id"
                value={igUserId}
                onChange={(event) => setIgUserId(event.target.value)}
                className={inputClass}
                autoComplete="off"
                inputMode="numeric"
                placeholder="17841400008460056"
              />
            </div>
          )}
          <div>
            <label className={labelClass} htmlFor="vault-secret">
              SEGREDO (token/senha — não volta a aparecer depois de salvar)
            </label>
            <input
              id="vault-secret"
              type="password"
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
              className={inputClass}
              autoComplete="new-password"
              placeholder="Cole aqui — nunca no chat"
            />
          </div>
          <button
            type="button"
            disabled={busy === "save-credential" || tableMissing}
            onClick={() => void saveCredential()}
            className="px-3 py-2 rounded-lg border border-[var(--selo)]/50 bg-[var(--selo)]/10 text-xs font-semibold text-[var(--selo)] cursor-pointer disabled:opacity-40"
          >
            Guardar no cofre
          </button>
          <p className="text-[11px] text-[var(--text-muted)]">
            Salvar de novo a mesma finalidade substitui a credencial (rotação de token). O valor é
            cifrado no servidor e só o bot usa, no momento da publicação.
          </p>
        </div>
      </div>

      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 space-y-3">
        <p className="text-[11px] font-mono font-semibold text-[var(--text-muted)]">
          MANDATO DE PUBLICAÇÃO (INSTAGRAM)
        </p>
        <p className="text-xs text-[var(--text-muted)]">
          Sua autorização prévia e limitada: o bot publica só item aprovado com link e vídeo
          aprovado, até o teto diário, e só na conta declarada. Cada publicação gera registro
          visível (feed do Computador + evidência no item). Revogar para tudo na hora.
        </p>
        <div>
          <label className={labelClass} htmlFor="mandate-cap">TETO POR DIA (1–{MAX_INSTAGRAM_DAILY_CAP})</label>
          <input
            id="mandate-cap"
            type="number"
            min={1}
            max={MAX_INSTAGRAM_DAILY_CAP}
            value={maxPerDay}
            onChange={(event) => setMaxPerDay(Number(event.target.value))}
            className={inputClass}
          />
        </div>
        <div>
          <label className={labelClass} htmlFor="mandate-username">@ DA CONTA QUE VAI PUBLICAR</label>
          <input
            id="mandate-username"
            value={accountUsername}
            onChange={(event) => setAccountUsername(event.target.value)}
            className={inputClass}
            autoComplete="off"
            placeholder="@sua_conta_profissional"
          />
        </div>
        <label className="flex items-start gap-2 text-xs cursor-pointer">
          <input
            type="checkbox"
            checked={declared}
            onChange={(event) => setDeclared(event.target.checked)}
            className="mt-0.5"
          />
          <span>
            Declarei esta conta/mídia no cadastro de afiliado do Mercado Livre. Sem essa
            declaração, venda gerada pela mídia não paga comissão — por isso nada publica sem
            ela marcada.
          </span>
        </label>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy === "save-mandate" || tableMissing}
            onClick={() => void saveMandate()}
            className="px-3 py-2 rounded-lg border border-emerald-500/60 bg-emerald-500/10 text-xs font-semibold text-emerald-300 cursor-pointer disabled:opacity-40"
          >
            {mandateActive ? "Atualizar mandato" : "Conceder mandato"}
          </button>
          {mandateActive && (
            <button
              type="button"
              disabled={busy === "revoke-mandate"}
              onClick={() => void revokeMandate()}
              className="px-3 py-2 rounded-lg border border-red-500/50 text-xs font-medium text-red-300 cursor-pointer disabled:opacity-40"
            >
              Revogar mandato
            </button>
          )}
        </div>
      </div>

      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2">
        <p className="text-[11px] font-mono font-semibold text-[var(--text-muted)]">
          ROTEIRO RÁPIDO (≈15 MIN, UMA VEZ)
        </p>
        <ol className="text-xs space-y-1 list-decimal pl-4">
          <li>Confirme que a conta do Instagram é profissional (Business ou Creator) e ligada a uma Página do Facebook.</li>
          <li>Crie um app em developers.facebook.com (tipo Empresa) e adicione o produto Instagram.</li>
          <li>No Graph API Explorer do seu app, gere o token com as permissões de publicação e troque por token de longa duração.</li>
          <li>Pegue o ID numérico da conta profissional (o roteiro completo mostra a consulta).</li>
          <li>Cole token + ID aqui no cofre, declare a mídia no cadastro de afiliado do ML e conceda o mandato acima.</li>
        </ol>
        <p className="text-[11px] text-[var(--text-muted)]">
          Passo a passo completo: <span className="font-mono">docs/INSTAGRAM_PUBLICACAO_ROTEIRO.md</span>.
          Você faz login e cola o token você mesmo — nunca mande token ou senha no chat.
        </p>
      </div>
    </div>
  );
}
