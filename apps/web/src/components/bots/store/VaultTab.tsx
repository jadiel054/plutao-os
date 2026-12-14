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
  ConfirmDialog,
  EmptyState,
  SkeletonList,
  type ConfirmDetail,
} from "@/components/ui/foundation";
import { RollingNumber } from "@/components/bots/store/StoreSpaceUi";
import { DrawCheckbox, HelpTip, Stepper } from "@/components/ui/micro";
import type { ToastType } from "@/components/Toast";
import {
  BOT_CREDENTIAL_PURPOSE_LABELS,
  parseBotVaultBody,
  type BotCredentialPurpose,
  type BotVaultPayload,
} from "@/lib/bots/botVaultView";
import {
  DEFAULT_INSTAGRAM_DAILY_CAP,
  DEFAULT_YOUTUBE_DAILY_CAP,
  MAX_INSTAGRAM_DAILY_CAP,
  MAX_YOUTUBE_DAILY_CAP,
  parseBotMandateBody,
  type BotMandatePayload,
  type PublishChannel,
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
  "min-h-11 w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-base sm:text-sm";
const labelClass = "block text-xs font-mono font-semibold text-[var(--text-muted)] mb-1";

export function VaultTab({
  onNotify,
}: {
  onNotify?: (message: string, type?: ToastType) => void;
}) {
  const [vault, setVault] = useState<BotVaultPayload | null>(null);
  const [mandate, setMandate] = useState<BotMandatePayload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNoticeState] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [confirm, setConfirm] = useState<{
    title: string;
    detail: ConfirmDetail;
    confirmLabel: string;
    action: () => Promise<void>;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const setNotice = useCallback(
    (next: { kind: "ok" | "error"; text: string } | null) => {
      if (next && onNotify) {
        onNotify(next.text, next.kind === "ok" ? "success" : "error");
        setNoticeState(null);
      } else {
        setNoticeState(next);
      }
    },
    [onNotify]
  );

  // Formulário de credencial (segredo só vive aqui até salvar).
  const [purpose, setPurpose] = useState<BotCredentialPurpose>("instagram_publish");
  const [site, setSite] = useState("instagram.com");
  const [label, setLabel] = useState("Token Meta — publicação Instagram");
  const [username, setUsername] = useState("");
  const [igUserId, setIgUserId] = useState("");
  const [secret, setSecret] = useState("");
  // Campos OAuth do YouTube (F5): clientId não é segredo; secret e
  // refresh token são compostos e cifrados no servidor.
  const [ytClientId, setYtClientId] = useState("");
  const [ytClientSecret, setYtClientSecret] = useState("");
  const [ytRefreshToken, setYtRefreshToken] = useState("");

  // Formulário do mandato (Instagram).
  const [maxPerDay, setMaxPerDay] = useState(DEFAULT_INSTAGRAM_DAILY_CAP);
  const [declared, setDeclared] = useState(false);
  const [accountUsername, setAccountUsername] = useState("");
  // Formulário do mandato (YouTube, F5).
  const [ytMaxPerDay, setYtMaxPerDay] = useState(DEFAULT_YOUTUBE_DAILY_CAP);
  const [ytDeclared, setYtDeclared] = useState(false);
  const [ytAccountUsername, setYtAccountUsername] = useState("");

  const refresh = useCallback(async () => {
    try {
      const [vaultRes, mandateRes] = await Promise.all([
        fetch("/api/bots/store/vault", { cache: "no-store" }),
        fetch("/api/bots/store/mandate", { cache: "no-store" }),
      ]);
      if (!vaultRes.ok || !mandateRes.ok) {
        // Falha de leitura não é "falta token": sem resposta do servidor
        // a tela diz que não conseguiu confirmar, sem inventar estado.
        setLoadError(
          "Não consegui ler o cofre e o mandato agora — isso não quer dizer que falta token ou mandato. Tente atualizar em instantes."
        );
        return;
      }
      setVault(parseBotVaultBody(await vaultRes.json().catch(() => null)));
      if (mandateRes.ok) {
        const parsed = parseBotMandateBody(await mandateRes.json().catch(() => null));
        setMandate(parsed);
        if (parsed.mandate) {
          setMaxPerDay(parsed.mandate.constraints.maxPerDay);
          setDeclared(parsed.mandate.constraints.declaredAccount);
          setAccountUsername(parsed.mandate.constraints.accountUsername ?? "");
        }
        if (parsed.youtubeMandate) {
          setYtMaxPerDay(parsed.youtubeMandate.constraints.maxPerDay);
          setYtDeclared(parsed.youtubeMandate.constraints.declaredAccount);
          setYtAccountUsername(parsed.youtubeMandate.constraints.accountUsername ?? "");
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
        body: JSON.stringify({
          site,
          label,
          username,
          purpose,
          secret,
          igUserId,
          clientId: ytClientId,
          clientSecret: ytClientSecret,
          refreshToken: ytRefreshToken,
        }),
      });
      if (!res.ok) {
        setNotice({ kind: "error", text: await readErrorMessage(res, "Não consegui salvar.") });
        return;
      }
      const body = (await res.json().catch(() => null)) as { rotated?: unknown } | null;
      setSecret("");
      setYtClientSecret("");
      setYtRefreshToken("");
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
  }, [site, label, username, purpose, secret, igUserId, ytClientId, ytClientSecret, ytRefreshToken, refresh, setNotice]);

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
    [refresh, setNotice]
  );

  const saveMandate = useCallback(
    async (channel: PublishChannel) => {
      const isYoutube = channel === "youtube";
      const capValue = isYoutube ? ytMaxPerDay : maxPerDay;
      const declaredValue = isYoutube ? ytDeclared : declared;
      const usernameValue = isYoutube ? ytAccountUsername : accountUsername;
      setBusy(`save-mandate-${channel}`);
      setNotice(null);
      try {
        const res = await fetch("/api/bots/store/mandate", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            channel,
            maxPerDay: capValue,
            declaredAccount: declaredValue,
            accountUsername: usernameValue || null,
          }),
        });
        if (!res.ok) {
          setNotice({ kind: "error", text: await readErrorMessage(res, "Não consegui salvar o mandato.") });
          return;
        }
        setNotice({
          kind: "ok",
          text: declaredValue
            ? `Mandato ativo: até ${capValue} ${isYoutube ? "Short(s)" : "Reel(s)"}/dia ${isYoutube ? "no canal declarado" : "na conta declarada"}, só item aprovado com link e vídeo aprovado.`
            : "Mandato salvo, mas sem a declaração marcada nada publica. Declare a mídia no cadastro de afiliado do ML e marque aqui.",
        });
        await refresh();
      } catch {
        setNotice({ kind: "error", text: "Sem resposta do servidor ao salvar o mandato." });
      } finally {
        setBusy(null);
      }
    },
    [maxPerDay, declared, accountUsername, ytMaxPerDay, ytDeclared, ytAccountUsername, refresh, setNotice]
  );

  const revokeMandate = useCallback(
    async (channel: PublishChannel) => {
      setBusy(`revoke-mandate-${channel}`);
      setNotice(null);
      try {
        const res = await fetch(`/api/bots/store/mandate?channel=${channel}`, {
          method: "DELETE",
        });
        if (!res.ok) {
          setNotice({ kind: "error", text: await readErrorMessage(res, "Não consegui revogar.") });
          return;
        }
        setNotice({
          kind: "ok",
          text: `Mandato do ${channel === "youtube" ? "YouTube" : "Instagram"} revogado. Nada mais publica nesse canal até você conceder outro.`,
        });
        await refresh();
      } catch {
        setNotice({ kind: "error", text: "Sem resposta do servidor ao revogar." });
      } finally {
        setBusy(null);
      }
    },
    [refresh, setNotice]
  );

  const tableMissing = vault !== null && !vault.tableExists;
  const hasToken = mandate?.hasInstagramCredential ?? false;
  const mandateActive = !!mandate?.mandate && !mandate.mandate.revokedAt;
  const declaredOk = mandate?.mandate?.constraints.declaredAccount === true;
  const cap = mandate?.mandate?.constraints.maxPerDay ?? DEFAULT_INSTAGRAM_DAILY_CAP;
  const publishedToday = mandate?.publishedToday ?? 0;
  const hasYoutubeCredential = mandate?.hasYoutubeCredential ?? false;
  const youtubeMandateActive = !!mandate?.youtubeMandate && !mandate.youtubeMandate.revokedAt;
  const youtubeDeclaredOk = mandate?.youtubeMandate?.constraints.declaredAccount === true;
  const youtubeCap = mandate?.youtubeMandate?.constraints.maxPerDay ?? DEFAULT_YOUTUBE_DAILY_CAP;
  const youtubePublishedToday = mandate?.youtubePublishedToday ?? 0;

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 space-y-2">
        <p className="text-xs font-mono font-semibold text-[var(--text-muted)]">
          PRONTIDÃO PARA PUBLICAR NO INSTAGRAM
        </p>
        {loadError && (
          <div className="space-y-2">
            <p className="text-xs text-[var(--danger)]">{loadError}</p>
            <button
              type="button"
              onClick={() => void refresh()}
              className="min-h-11 rounded-lg border border-[var(--danger)] px-4 py-2 text-xs font-semibold text-[var(--danger)] cursor-pointer"
            >
              Nova tentativa
            </button>
          </div>
        )}
        {loadError && !vault && !mandate ? null : tableMissing ? (
          <p className="text-xs text-[var(--warning)]">
            Cofre ainda não ativado (migration 0051 aguardando aplicação). Coleta, vídeos e fila
            seguem normais; a publicação liga quando a migration for aplicada.
          </p>
        ) : (
          <ul className="text-xs space-y-1">
            <li>{hasToken ? "✓" : "○"} Token do Meta no cofre{hasToken ? "" : " — cole abaixo (roteiro em docs/INSTAGRAM_PUBLICACAO_ROTEIRO.md)"}</li>
            <li>{mandateActive ? "✓" : "○"} Mandato de publicação{mandateActive ? ` (até ${cap}/dia)` : " — conceda abaixo"}</li>
            <li>{declaredOk ? "✓" : "○"} Conta declarada no cadastro de afiliado do ML{declaredOk ? "" : " — sem declarar, venda não paga comissão"}</li>
            <li>
              Publicados hoje: <RollingNumber value={publishedToday} />
              {mandateActive ? ` de ${cap}` : ""}
            </li>
          </ul>
        )}
        {!tableMissing && !(loadError && !vault && !mandate) && (
          <>
            <p className="text-xs font-mono font-semibold text-[var(--text-muted)] pt-2">
              PRONTIDÃO PARA PUBLICAR NO YOUTUBE
            </p>
            <ul className="text-xs space-y-1">
              <li>{hasYoutubeCredential ? "✓" : "○"} Credencial OAuth do canal no cofre{hasYoutubeCredential ? "" : " — cole abaixo (roteiro em docs/YOUTUBE_PUBLICACAO_ROTEIRO.md)"}</li>
              <li>{youtubeMandateActive ? "✓" : "○"} Mandato de publicação{youtubeMandateActive ? ` (até ${youtubeCap}/dia)` : " — conceda abaixo"}</li>
              <li>{youtubeDeclaredOk ? "✓" : "○"} Canal declarado no cadastro de afiliado do ML{youtubeDeclaredOk ? "" : " — sem declarar, venda não paga comissão"}</li>
              <li>
                Publicados hoje: <RollingNumber value={youtubePublishedToday} />
                {youtubeMandateActive ? ` de ${youtubeCap}` : ""}
              </li>
            </ul>
          </>
        )}
        {notice && (
          <p className={`text-xs ${notice.kind === "ok" ? "text-[var(--success)]" : "text-[var(--danger)]"}`}>
            {notice.text}
          </p>
        )}
      </div>

      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
        <p className="text-xs font-mono font-semibold text-[var(--text-muted)]">
          CREDENCIAIS DO BOT
        </p>
        {!vault && !loadError && <SkeletonList rows={2} />}
        {vault && vault.credentials.length === 0 && !tableMissing && (
          <EmptyState
            title="Nenhuma credencial guardada ainda"
            description="A primeira é o token do Meta para publicar no Instagram — o roteiro rápido está no fim desta aba. O valor é cifrado e nunca volta a aparecer."
          />
        )}
        {vault?.credentials.map((credential) => (
          <div
            key={credential.id}
            className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border)] p-2"
          >
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold truncate">{credential.label}</p>
              <p className="text-xs text-[var(--text-muted)]">
                {credential.site}
                {credential.usernameMasked ? ` · usuário ${credential.usernameMasked}` : ""} ·{" "}
                {BOT_CREDENTIAL_PURPOSE_LABELS[credential.purpose]} · último uso:{" "}
                {formatWhen(credential.lastUsedAt)}
              </p>
            </div>
            <button
              type="button"
              disabled={busy === `delete:${credential.id}`}
              onClick={() =>
                setConfirm({
                  title: "Excluir esta credencial?",
                  confirmLabel: "Excluir credencial",
                  detail: {
                    does: `Apaga “${credential.label}” (${credential.site}) do cofre. O bot para de usar esse segredo na hora.`,
                    doesNot:
                      "Não revoga o token no serviço de origem nem mexe no mandato — só remove a cópia guardada aqui.",
                    target: `${credential.site} · ${BOT_CREDENTIAL_PURPOSE_LABELS[credential.purpose]}`,
                    reversible: false,
                    reversibleNote: "para voltar, é preciso colar a credencial de novo",
                    requestedBy: "Você, pelo botão Excluir",
                  },
                  action: () => deleteCredential(credential.id),
                })
              }
              className="min-h-11 px-3 py-2 rounded-lg border border-[var(--danger)] text-xs font-medium text-[var(--danger)] cursor-pointer disabled:opacity-40"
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
              onChange={(event) => {
                const next = event.target.value as BotCredentialPurpose;
                setPurpose(next);
                if (next === "youtube_publish") {
                  setSite("youtube.com");
                  setLabel("OAuth YouTube — publicação de Shorts");
                } else if (next === "instagram_publish") {
                  setSite("instagram.com");
                  setLabel("Token Meta — publicação Instagram");
                }
              }}
              className={inputClass}
            >
              <option value="instagram_publish">
                {BOT_CREDENTIAL_PURPOSE_LABELS.instagram_publish}
              </option>
              <option value="youtube_publish">
                {BOT_CREDENTIAL_PURPOSE_LABELS.youtube_publish}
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
              placeholder={
                purpose === "youtube_publish" ? "@seu_canal" : "@sua_conta_profissional"
              }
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
          {purpose === "youtube_publish" ? (
            <>
              <div>
                <label className={labelClass} htmlFor="vault-yt-client-id">
                  CLIENT ID DO OAUTH (Google Cloud — o roteiro mostra onde achar)
                </label>
                <input
                  id="vault-yt-client-id"
                  value={ytClientId}
                  onChange={(event) => setYtClientId(event.target.value)}
                  className={inputClass}
                  autoComplete="off"
                  placeholder="1234567890-abc.apps.googleusercontent.com"
                />
              </div>
              <div>
                <label className={labelClass} htmlFor="vault-yt-client-secret">
                  CLIENT SECRET (não volta a aparecer depois de salvar)
                </label>
                <input
                  id="vault-yt-client-secret"
                  type="password"
                  value={ytClientSecret}
                  onChange={(event) => setYtClientSecret(event.target.value)}
                  className={inputClass}
                  autoComplete="new-password"
                  placeholder="Cole aqui — nunca no chat"
                />
              </div>
              <div>
                <label className={labelClass} htmlFor="vault-yt-refresh-token">
                  REFRESH TOKEN DO CANAL (autorização única do roteiro — não volta a aparecer)
                </label>
                <input
                  id="vault-yt-refresh-token"
                  type="password"
                  value={ytRefreshToken}
                  onChange={(event) => setYtRefreshToken(event.target.value)}
                  className={inputClass}
                  autoComplete="new-password"
                  placeholder="Cole aqui — nunca no chat"
                />
              </div>
            </>
          ) : (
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
          )}
          <button
            type="button"
            disabled={busy === "save-credential" || tableMissing}
            onClick={() => void saveCredential()}
            className="min-h-11 px-3 py-2 rounded-lg border border-[var(--selo)]/50 bg-[var(--selo)]/10 text-xs font-semibold text-[var(--selo)] cursor-pointer disabled:opacity-40"
          >
            Guardar no cofre
          </button>
          <p className="text-xs text-[var(--text-muted)]">
            Salvar de novo a mesma finalidade substitui a credencial (rotação de token). O valor é
            cifrado no servidor e só o bot usa, no momento da publicação.
          </p>
        </div>
      </div>

      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
        <p className="text-xs font-mono font-semibold text-[var(--text-muted)]">
          MANDATO DE PUBLICAÇÃO (INSTAGRAM)
          <HelpTip label="mandato de publicação">
            É a sua autorização prévia e limitada para o bot publicar sozinho:
            só item aprovado com link e vídeo aprovado, até o teto por dia e só
            na conta declarada. Sem mandato, cada publicação espera você. Revogar
            para tudo na hora.
          </HelpTip>
        </p>
        <p className="text-xs text-[var(--text-muted)]">
          Sua autorização prévia e limitada: o bot publica só item aprovado com link e vídeo
          aprovado, até o teto diário, e só na conta declarada. Cada publicação gera registro
          visível (feed do Computador + evidência no item). Revogar para tudo na hora.
        </p>
        <div>
          <label className={labelClass} htmlFor="mandate-cap">TETO POR DIA (1–{MAX_INSTAGRAM_DAILY_CAP})</label>
          <Stepper
            id="mandate-cap"
            label="teto de Reels por dia"
            value={maxPerDay}
            min={1}
            max={MAX_INSTAGRAM_DAILY_CAP}
            onChange={setMaxPerDay}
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
        <DrawCheckbox checked={declared} onChange={setDeclared}>
          Declarei esta conta/mídia no cadastro de afiliado do Mercado Livre. Sem essa
          declaração, venda gerada pela mídia não paga comissão — por isso nada publica sem
          ela marcada.
        </DrawCheckbox>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy === "save-mandate-instagram" || tableMissing}
            onClick={() => void saveMandate("instagram")}
            className="plutao-press min-h-11 px-3 py-2 rounded-lg border border-[var(--success)] bg-[var(--surface)] text-xs font-semibold text-[var(--success)] cursor-pointer disabled:opacity-40"
          >
            {mandateActive ? "Atualizar mandato" : "Conceder mandato"}
          </button>
          {mandateActive && (
            <button
              type="button"
              disabled={busy === "revoke-mandate-instagram"}
              onClick={() =>
                setConfirm({
                  title: "Revogar o mandato do Instagram?",
                  confirmLabel: "Revogar mandato",
                  detail: {
                    does: "Para toda publicação automática nesse canal na hora, até você conceder outro mandato.",
                    doesNot:
                      "Não apaga credencial do cofre, não apaga o que já foi publicado e não mexe no outro canal.",
                    target: "Mandato de publicação do Instagram",
                    reversible: true,
                    reversibleNote: "dá para conceder de novo nesta aba quando quiser",
                    requestedBy: "Você, pelo botão Revogar mandato",
                  },
                  action: () => revokeMandate("instagram"),
                })
              }
              className="min-h-11 px-3 py-2 rounded-lg border border-[var(--danger)] text-xs font-medium text-[var(--danger)] cursor-pointer disabled:opacity-40"
            >
              Revogar mandato
            </button>
          )}
        </div>
      </div>

      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
        <p className="text-xs font-mono font-semibold text-[var(--text-muted)]">
          MANDATO DE PUBLICAÇÃO (YOUTUBE)
          <HelpTip label="mandato de publicação">
            Mesma regra do Instagram, mandato separado por canal: só Short de
            item aprovado com link e vídeo aprovado, até o teto por dia e só no
            canal declarado. Revogar para o YouTube sem mexer no Instagram.
          </HelpTip>
        </p>
        <p className="text-xs text-[var(--text-muted)]">
          Mesma regra do Instagram, mandato separado: o bot publica Short só de item
          aprovado com link e vídeo aprovado, até o teto diário, e só no canal
          declarado. Cada publicação gera registro visível. Revogar para o YouTube
          na hora, sem mexer no Instagram.
        </p>
        <div>
          <label className={labelClass} htmlFor="yt-mandate-cap">TETO POR DIA (1–{MAX_YOUTUBE_DAILY_CAP})</label>
          <Stepper
            id="yt-mandate-cap"
            label="teto de Shorts por dia"
            value={ytMaxPerDay}
            min={1}
            max={MAX_YOUTUBE_DAILY_CAP}
            onChange={setYtMaxPerDay}
          />
        </div>
        <div>
          <label className={labelClass} htmlFor="yt-mandate-username">@ DO CANAL QUE VAI PUBLICAR</label>
          <input
            id="yt-mandate-username"
            value={ytAccountUsername}
            onChange={(event) => setYtAccountUsername(event.target.value)}
            className={inputClass}
            autoComplete="off"
            placeholder="@seu_canal"
          />
        </div>
        <DrawCheckbox checked={ytDeclared} onChange={setYtDeclared}>
          Declarei este canal/mídia no cadastro de afiliado do Mercado Livre. Sem
          essa declaração, venda gerada pela mídia não paga comissão — por isso
          nada publica sem ela marcada.
        </DrawCheckbox>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy === "save-mandate-youtube" || tableMissing}
            onClick={() => void saveMandate("youtube")}
            className="plutao-press min-h-11 px-3 py-2 rounded-lg border border-[var(--success)] bg-[var(--surface)] text-xs font-semibold text-[var(--success)] cursor-pointer disabled:opacity-40"
          >
            {youtubeMandateActive ? "Atualizar mandato" : "Conceder mandato"}
          </button>
          {youtubeMandateActive && (
            <button
              type="button"
              disabled={busy === "revoke-mandate-youtube"}
              onClick={() =>
                setConfirm({
                  title: "Revogar o mandato do YouTube?",
                  confirmLabel: "Revogar mandato",
                  detail: {
                    does: "Para toda publicação automática nesse canal na hora, até você conceder outro mandato.",
                    doesNot:
                      "Não apaga credencial do cofre, não apaga o que já foi publicado e não mexe no outro canal.",
                    target: "Mandato de publicação do YouTube",
                    reversible: true,
                    reversibleNote: "dá para conceder de novo nesta aba quando quiser",
                    requestedBy: "Você, pelo botão Revogar mandato",
                  },
                  action: () => revokeMandate("youtube"),
                })
              }
              className="min-h-11 px-3 py-2 rounded-lg border border-[var(--danger)] text-xs font-medium text-[var(--danger)] cursor-pointer disabled:opacity-40"
            >
              Revogar mandato
            </button>
          )}
        </div>
      </div>

      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 space-y-2">
        <p className="text-xs font-mono font-semibold text-[var(--text-muted)]">
          ROTEIRO RÁPIDO (≈15 MIN, UMA VEZ)
        </p>
        <ol className="text-xs space-y-1 list-decimal pl-4">
          <li>Confirme que a conta do Instagram é profissional (Business ou Creator) e ligada a uma Página do Facebook.</li>
          <li>Crie um app em developers.facebook.com (tipo Empresa) e adicione o produto Instagram.</li>
          <li>No Graph API Explorer do seu app, gere o token com as permissões de publicação e troque por token de longa duração.</li>
          <li>Pegue o ID numérico da conta profissional (o roteiro completo mostra a consulta).</li>
          <li>Cole token + ID aqui no cofre, declare a mídia no cadastro de afiliado do ML e conceda o mandato acima.</li>
        </ol>
        <p className="text-xs text-[var(--text-muted)]">
          Passo a passo completo: <span className="font-mono">docs/INSTAGRAM_PUBLICACAO_ROTEIRO.md</span>.
          Você faz login e cola o token você mesmo — nunca mande token ou senha no chat.
        </p>
        <p className="text-xs font-mono font-semibold text-[var(--text-muted)] pt-2">
          ROTEIRO RÁPIDO YOUTUBE (≈20 MIN, UMA VEZ)
        </p>
        <ol className="text-xs space-y-1 list-decimal pl-4">
          <li>Crie o canal faceless no YouTube (sem aparecer) e confirme o @ do canal.</li>
          <li>No Google Cloud, crie um projeto e ative a YouTube Data API v3 (grátis, 100 uploads/dia).</li>
          <li>Crie a credencial OAuth (tipo Web) e autorize o canal uma vez para gerar o refresh token.</li>
          <li>Cole Client ID, Client Secret e refresh token aqui no cofre (finalidade YouTube).</li>
          <li>Declare o canal no cadastro de afiliado do ML e conceda o mandato do YouTube acima.</li>
        </ol>
        <p className="text-xs text-[var(--text-muted)]">
          Passo a passo completo: <span className="font-mono">docs/YOUTUBE_PUBLICACAO_ROTEIRO.md</span>.
          Você autoriza e cola as credenciais você mesmo — nunca mande segredo no chat.
        </p>
      </div>

      <ConfirmDialog
        open={confirm !== null}
        title={confirm?.title ?? ""}
        detail={confirm?.detail ?? { does: "", reversible: true }}
        confirmLabel={confirm?.confirmLabel}
        busy={confirmBusy}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          if (!confirm) return;
          setConfirmBusy(true);
          void confirm.action().finally(() => {
            setConfirmBusy(false);
            setConfirm(null);
          });
        }}
      />
    </div>
  );
}
