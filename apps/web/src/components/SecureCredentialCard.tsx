"use client";

/**
 * CARD SEGURO DE CREDENCIAL (F5 do teste de fogo; Fatia B 2026-12-20).
 *
 * Quando o agente/bot para numa tela de login, o backend abre um
 * gate pendente e este card é a renderização dele NA CONVERSA ATUAL
 * — chat principal, chat do bot ou tela do navegador. A fonte é só
 * `GET /api/computer/[conversationId]/gate` (polling 4s): nunca a
 * janela de eventos, que fazia o card sumir com a espera ativa.
 * Pergunta o método (email/senha ou email/código, pré-selecionado
 * quando o gate já sabe) e coleta sem o valor virar mensagem nem
 * passar pelo modelo: o formulário posta direto na rota do cofre do
 * bot escolhido e a resposta é só o DTO mascarado. Código de email
 * é de uso único: nunca é guardado, só o email e o método ficam
 * identificados no cofre. "Cancelar esta espera" cancela o gate por
 * identidade (POST cancel com gateId) — inclusive no login manual.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  buildCredentialCardPayload,
  credentialCardStateFromGate,
  type CredentialLoginMethod,
  type PendingGateDto,
} from "@/lib/chat/credentialCardView";
import { isAutomatedLoginForbiddenHost } from "@/lib/computer/loginDetect";
import { gatePlatformLabel } from "@/lib/computer/sessionPhase";
import { humanizeActivityText, loginPlatformPreposition } from "@/lib/chat/humanizeActivity";
import { announceGateChanged } from "@/components/chat/usePendingGate";

type BotOption = { id: string; name: string };
type SavedAccount = { id: string; usernameMasked: string | null; label: string };

type Props = {
  conversationId: string;
  /** Bot da conversa/selecionado — cofre padrão do card. */
  preferredBotId?: string | null;
};

export function SecureCredentialCard({ conversationId, preferredBotId }: Props) {
  const [state, setState] = useState(() => credentialCardStateFromGate(null));
  const [bots, setBots] = useState<BotOption[]>([]);
  const [botId, setBotId] = useState<string>("");
  const [method, setMethod] = useState<CredentialLoginMethod | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [accounts, setAccounts] = useState<SavedAccount[]>([]);
  const [allowReuse, setAllowReuse] = useState(false);
  // Manual = gate manual_login OU host proibido (defesa #338: mesmo
  // que o backend abra o kind errado, Mercado Livre nunca oferece
  // método/cofre). Login direto no navegador, sem guardar senha.
  const manualOnly = Boolean(
    state.manualOnly || (state.origin && isAutomatedLoginForbiddenHost(state.origin))
  );

  // Cofre padrão: bot da conversa/selecionado, senão o bot dono do
  // run (chat principal sem bot não fica sem cofre nem contraditório).
  const effectivePreferredBotId = preferredBotId ?? state.runBotId;
  const gateUrl = useCallback(() => {
    const base = `/api/computer/${encodeURIComponent(conversationId)}/gate`;
    return preferredBotId ? `${base}?botId=${encodeURIComponent(preferredBotId)}` : base;
  }, [conversationId, preferredBotId]);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(gateUrl(), { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as PendingGateDto;
        setState(credentialCardStateFromGate(data));
      }
    } catch {
      /* polling recupera */
    }
  }, [gateUrl]);

  // Gate novo (identidade mudou): método pré-selecionado pelo kind,
  // formulário limpo. Polling do MESMO gate não mexe na escolha do
  // usuário; gate que some (resolvido/cancelado) mantém o feedback
  // de confirmação visível fora do card.
  const seenGateId = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (seenGateId.current === state.gateId) return;
    const first = seenGateId.current === undefined;
    seenGateId.current = state.gateId;
    if (state.gateId) {
      setMethod(state.preselectedMethod);
      setSaved(false);
      setPassword("");
      if (!first) setFeedback(null);
    } else if (!first) {
      setMethod(null);
      setSaved(false);
      setPassword("");
    }
  }, [state.gateId, state.preselectedMethod]);

  const prevConversationRef = useRef(conversationId);
  useEffect(() => {
    // Troca de conversa: nada da espera anterior fica na tela nova.
    // (Mudança só de bot preferido não reseta o card em uso.)
    if (prevConversationRef.current !== conversationId) {
      prevConversationRef.current = conversationId;
      setState(credentialCardStateFromGate(null));
      setFeedback(null);
      setSaved(false);
      setPassword("");
      seenGateId.current = undefined;
    }
    if (!conversationId) return;
    void refresh();
    const interval = window.setInterval(() => void refresh(), 4000);
    return () => window.clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, refresh]);

  useEffect(() => {
    if (!state.visible || manualOnly || bots.length > 0) return;
    void (async () => {
      try {
        const res = await fetch("/api/bots?archived=none", { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as { bots?: Array<{ id: string; name: string }> };
        const list = (data.bots ?? []).map((b) => ({ id: b.id, name: b.name }));
        setBots(list);
        // Sem bot preferido e com vários bots, NÃO assume o primeiro
        // (cofre errado): a escolha é explícita no seletor. Um único
        // bot é inequívoco.
        setBotId((current) =>
          current ||
          (effectivePreferredBotId && list.some((b) => b.id === effectivePreferredBotId)
            ? effectivePreferredBotId
            : list.length === 1
              ? list[0]!.id
              : "")
        );
      } catch {
        /* sem lista, o card declara abaixo */
      }
    })();
  }, [state.visible, manualOnly, bots.length, effectivePreferredBotId]);

  // Preferido que chega depois do fetch (run resolvido) também vale,
  // sem sobrescrever escolha manual já feita.
  useEffect(() => {
    if (!botId && effectivePreferredBotId && bots.some((b) => b.id === effectivePreferredBotId)) {
      setBotId(effectivePreferredBotId);
    }
  }, [botId, bots, effectivePreferredBotId]);

  // Contas já guardadas para este site no cofre do bot escolhido:
  // várias contas perguntam qual usar, nunca a mais recente sozinha.
  useEffect(() => {
    if (!state.visible || manualOnly || !botId || !state.origin) {
      setAccounts([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/bots/${encodeURIComponent(botId)}/vault`, {
          cache: "no-store",
        });
        if (!res.ok) return;
        const data = (await res.json()) as {
          credentials?: Array<{
            id: string;
            site: string | null;
            label: string;
            usernameMasked: string | null;
            purpose: string;
          }>;
        };
        if (cancelled) return;
        setAccounts(
          (data.credentials ?? [])
            .filter((c) => c.purpose === "site_login" && c.site === state.origin)
            .map((c) => ({ id: c.id, usernameMasked: c.usernameMasked, label: c.label }))
        );
      } catch {
        /* sem lista, o formulário de guardar segue disponível */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [state.visible, manualOnly, botId, state.origin]);

  const chooseSavedAccount = useCallback(
    async (account: SavedAccount) => {
      if (!botId) return;
      setBusy(true);
      setFeedback(null);
      try {
        const loginRes = await fetch("/api/computer/assisted-login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ conversationId, botId, credentialId: account.id, consent: true, gateId: state.gateId }),
        }).catch(() => null);
        const loginData = loginRes
          ? ((await loginRes.json().catch(() => ({}))) as { ok?: boolean; message?: string })
          : {};
        if (loginData.ok) setSaved(true);
        setFeedback(
          humanizeActivityText(loginData.message) ||
            "Não consegui entrar com a conta guardada — assuma o controle no card ao lado."
        );
        // O gate é a verdade: se o login assistido resolveu, o card
        // some já; se continua pendente, ele segue na tela.
        await refresh();
        announceGateChanged(conversationId);
      } finally {
        setBusy(false);
      }
    },
    [botId, conversationId, refresh, state.gateId]
  );

  const cancelWait = useCallback(async () => {
    if (!state.gateId) return;
    setCancelBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(gateUrl(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cancel", gateId: state.gateId }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
      };
      if (res.ok && data.ok) {
        setFeedback(
          "Espera cancelada — não estou mais parado nesse login. Peça de novo quando quiser."
        );
      } else {
        setFeedback(humanizeActivityText(data.message) || "Não consegui cancelar esta espera agora. Tente de novo.");
      }
      await refresh();
    } catch {
      setFeedback("Falha de rede ao cancelar a espera — ela continua aberta. Tente de novo.");
    } finally {
      setCancelBusy(false);
    }
  }, [state.gateId, gateUrl, refresh]);

  const save = useCallback(async () => {
    if (!method) return;
    const payload = buildCredentialCardPayload(state.origin, { method, username, password });
    if (!payload.ok) {
      setFeedback(payload.message);
      return;
    }
    if (!botId) {
      setFeedback("Escolha de qual bot é a conta guardada — ou crie um bot primeiro.");
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/bots/${encodeURIComponent(botId)}/vault`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload.body),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        credential?: { id?: string; label?: string; usernameMasked?: string | null };
      };
      if (res.ok && data.ok) {
        // O valor sai da tela na hora; fica só a identificação.
        setPassword("");
        setSaved(true);
        const savedMsg =
          `Guardado com segurança: ${data.credential?.label ?? state.host} (${data.credential?.usernameMasked ?? "conta identificada"}). `;
        if (allowReuse && method === "email_password" && data.credential?.id) {
          // Opt-in explícito: mandato só para este site+conta (merge
          // com concessões existentes, nunca apaga as outras).
          try {
            const current = await fetch(`/api/bots/${encodeURIComponent(botId)}/mandate`, { cache: "no-store" })
              .then((r) => r.json().catch(() => null)).catch(() => null);
            const existingIds: string[] = Array.isArray(current?.mandate?.assistedLogin?.grants)
              ? current.mandate.assistedLogin.grants.map((g: { credentialId?: unknown }) => g.credentialId).filter((v: unknown): v is string => typeof v === "string")
              : [];
            await fetch(`/api/bots/${encodeURIComponent(botId)}/mandate`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ credentialIds: [...new Set([...existingIds, data.credential.id])] }),
            }).catch(() => null);
          } catch { /* mandato é opt-in; login segue sem ele */ }
        }
        if (method === "email_code") {
          setFeedback(savedMsg + "Pedindo o código para o seu email…");
          const loginRes = await fetch("/api/computer/assisted-login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ conversationId, botId, username, consent: true, gateId: state.gateId }),
          }).catch(() => null);
          const loginData = loginRes
            ? ((await loginRes.json().catch(() => ({}))) as { ok?: boolean; message?: string })
            : {};
          setFeedback(savedMsg + (humanizeActivityText(loginData.message) ||
            "O código chega no seu email — assuma o navegador e digite o código; ele nunca fica guardado."));
        } else {
          // F6: salvar no card é o consentimento — loga e continua daí.
          setFeedback(savedMsg + "Entrando com a conta guardada e continuando a tarefa…");
          const loginRes = await fetch("/api/computer/assisted-login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ conversationId, botId, username, consent: true, gateId: state.gateId }),
          }).catch(() => null);
          const loginData = loginRes
            ? ((await loginRes.json().catch(() => ({}))) as { ok?: boolean; message?: string })
            : {};
          setFeedback(savedMsg + (humanizeActivityText(loginData.message) ||
            "Login guardado; se a tela de login continuar, assuma o controle no card ao lado."));
        }
        // Gate é a verdade pós-salvar: resolvido → card some (o
        // feedback fica); pendente (ex.: aguardando código) → segue.
        await refresh();
        announceGateChanged(conversationId);
      } else {
        setFeedback(humanizeActivityText(data.message) || "Não consegui guardar com segurança agora. Tente de novo.");
      }
    } catch {
      setFeedback("Falha de rede ao guardar. Nada foi guardado — tente de novo.");
    } finally {
      setBusy(false);
    }
  }, [method, state.origin, state.host, state.gateId, username, password, botId, conversationId, refresh, allowReuse]);

  if (!state.visible) {
    // Devolver o controle fecha o gate e a retomada pode abrir outro
    // segundos depois: sem placeholder o card "sumia" no meio (bateria
    // B). Run executando = retomando, nomeado, sem gap.
    if (state.resuming && !feedback) {
      return (
        <p
          className="mt-2 text-[11px] text-[var(--text-secondary)]"
          data-testid="credential-resuming"
        >
          Retomando a tarefa — verificando o login na tela…
        </p>
      );
    }
    // Gate resolvido/cancelado: o card some, mas a confirmação do
    // que aconteceu (guardado/cancelado) não some junto.
    return feedback ? (
      <p
        className="mt-2 text-xs text-[var(--text-secondary)]"
        data-testid="credential-feedback"
      >
        {humanizeActivityText(feedback)}
      </p>
    ) : null;
  }

  const inputClass =
    "min-h-11 w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none";
  const choiceClass = (active: boolean) =>
    `min-h-11 flex-1 rounded-lg border px-3 py-2 text-xs font-semibold ${
      active
        ? "border-[var(--selo)] bg-[var(--selo)]/15 text-[var(--text-primary)]"
        : "border-[var(--border)] text-[var(--text-secondary)]"
    }`;

  return (
    <div
      className="mt-2 rounded-xl border border-[var(--selo)]/40 bg-[var(--surface)]/70 p-3 space-y-2"
      data-testid="secure-credential-card"
    >
      <p className="text-xs font-semibold text-[var(--selo)]">
        Login necessário — card seguro
      </p>
      <p className="text-sm text-[var(--text-primary)]">
        Parei numa tela de login
        {gatePlatformLabel(state.platform ?? state.host)
          ? <> {loginPlatformPreposition(gatePlatformLabel(state.platform ?? state.host))}{" "}
              <strong>{gatePlatformLabel(state.platform ?? state.host)}</strong></>
          : <> em <strong>{state.host}</strong></>}
        .{" "}
        {manualOnly
          ? "Esta plataforma exige login manual direto no navegador — assuma o controle no card ao lado e entre você mesmo. Nada fica guardado."
          : "Como você entra lá?"}
      </p>
      {state.reason ? (
        <p className="text-xs text-[var(--text-secondary)]">
          {humanizeActivityText(state.reason)}
        </p>
      ) : null}
      {state.objective ? (
        <p className="text-xs text-[var(--text-muted)]">
          Tarefa em andamento: {humanizeActivityText(state.objective)}
        </p>
      ) : null}
      {state.supersededObjective ? (
        <p className="text-xs text-[var(--text-muted)]" data-testid="credential-superseded">
          Tarefa anterior substituída por este pedido:{" "}
          {humanizeActivityText(state.supersededObjective)}
        </p>
      ) : null}

      {manualOnly ? (
        <p className="text-[11px] text-[var(--text-secondary)]" data-testid="credential-manual-only">
          Login manual direto, sem guardar: sua senha não é salva nem digitada pelo agente.
          Depois de entrar, devolva o controle que eu continuo a tarefa.
        </p>
      ) : !saved ? (
        <>
          {bots.length > 1 ? (
            <label className="block space-y-1">
              <span className="text-[11px] text-[var(--text-secondary)]">
                Conta guardada de qual bot?
              </span>
              <select
                value={botId}
                onChange={(e) => setBotId(e.target.value)}
                className={inputClass}
                data-testid="credential-bot"
              >
                <option value="">Escolha o bot da conta</option>
                {bots.map((bot) => (
                  <option key={bot.id} value={bot.id}>
                    {bot.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {accounts.length > 0 ? (
            <div className="space-y-1.5" data-testid="credential-saved-accounts">
              <p className="text-[11px] text-[var(--text-secondary)]">
                {accounts.length > 1
                  ? "Há mais de uma conta guardada para este site — escolha qual usar:"
                  : "Conta já guardada para este site:"}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {accounts.map((account) => (
                  <button
                    key={account.id}
                    type="button"
                    disabled={busy}
                    onClick={() => void chooseSavedAccount(account)}
                    className="min-h-11 rounded-lg border border-[var(--border)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] disabled:opacity-40"
                    data-testid="credential-use-account"
                  >
                    Usar {account.usernameMasked ?? account.label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          <div className="flex gap-1.5" role="group" aria-label="Método de login">
            <button
              type="button"
              className={choiceClass(method === "email_password")}
              onClick={() => setMethod("email_password")}
              data-testid="credential-method-password"
            >
              Email e senha
            </button>
            <button
              type="button"
              className={choiceClass(method === "email_code")}
              onClick={() => setMethod("email_code")}
              data-testid="credential-method-code"
            >
              Email e código
            </button>
          </div>

          {method ? (
            <div className="space-y-2">
              <label className="block space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">
                  {method === "email_code" ? "Email que recebe o código" : "Email/usuário"}
                </span>
                <input
                  type="text"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className={inputClass}
                  data-testid="credential-username"
                />
              </label>
              {method === "email_password" ? (
                <label className="block space-y-1">
                  <span className="text-[11px] text-[var(--text-secondary)]">Senha</span>
                  <input
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className={inputClass}
                    data-testid="credential-password"
                  />
                </label>
              ) : (
                <p className="text-[11px] text-[var(--text-secondary)]">
                  Guardo só o email e o método — o código é de uso único e nunca fica guardado.
                </p>
              )}
              {botId ? (
                <p className="text-[11px] text-[var(--text-muted)]">
                  Guardar com segurança para {bots.find((b) => b.id === botId)?.name ?? "o bot escolhido"}.
                </p>
              ) : bots.length === 0 ? (
                <p className="text-[11px] text-[var(--text-secondary)]">
                  Ainda não há bot para guardar a conta — crie um bot no chat ou faça o login
                  manualmente no card de intervenção.
                </p>
              ) : (
                <p className="text-[11px] text-[var(--text-secondary)]">
                  Escolha o bot da conta acima para guardar.
                </p>
              )}
              {method === "email_password" ? (
                <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-[var(--border)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
                  <input
                    type="checkbox"
                    checked={allowReuse}
                    onChange={(e) => setAllowReuse(e.target.checked)}
                    className="h-5 w-5 shrink-0"
                    data-testid="credential-allow-reuse"
                  />
                  Permitir que o bot entre sozinho neste site com esta conta da próxima vez
                  (você pode revogar quando quiser nas permissões do bot)
                </label>
              ) : null}
              <button
                type="button"
                disabled={busy || bots.length === 0 || !botId}
                onClick={() => void save()}
                className="min-h-11 px-4 py-2 rounded-lg bg-[var(--selo)] text-[var(--base)] text-xs font-semibold disabled:opacity-40"
                data-testid="credential-save"
              >
                {busy ? "Guardando…" : "Guardar com segurança"}
              </button>
              <p className="text-[10px] text-[var(--text-muted)]">
                O que você digitar aqui não vira mensagem e o agente não vê o valor.
              </p>
            </div>
          ) : null}
        </>
      ) : null}

      {state.gateId ? (
        <div>
          <button
            type="button"
            disabled={busy || cancelBusy}
            onClick={() => void cancelWait()}
            className="min-h-11 px-2 py-2 text-[11px] font-semibold text-[var(--text-muted)] underline underline-offset-2 disabled:opacity-40"
            data-testid="credential-cancel-wait"
          >
            {cancelBusy ? "Cancelando…" : "Cancelar esta espera"}
          </button>
        </div>
      ) : null}

      {feedback ? (
        <p className="text-xs text-[var(--text-secondary)]" data-testid="credential-feedback">
          {humanizeActivityText(feedback)}
        </p>
      ) : null}
    </div>
  );
}
