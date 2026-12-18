"use client";

/**
 * CARD SEGURO DE CREDENCIAL (F5 do teste de fogo).
 *
 * Quando o agente/bot para numa tela de login (checkpoint
 * waiting_human), este card aparece NA CONVERSA ATUAL — chat
 * principal, chat do bot ou tela do navegador — pergunta o método
 * (email/senha ou email/código) e coleta sem o valor virar mensagem
 * nem passar pelo modelo: o formulário posta direto na rota do
 * cofre do bot escolhido e a resposta é só o DTO mascarado.
 * Código de email é de uso único: nunca é guardado, só o email e o
 * método ficam identificados no cofre. Logar sozinho e continuar é
 * a F6; aqui o card salva e avisa, e o login manual segue no card
 * de intervenção ao lado.
 */
import { useCallback, useEffect, useState } from "react";
import {
  buildCredentialCardPayload,
  credentialCardStateFromEvents,
  type CredentialLoginMethod,
} from "@/lib/chat/credentialCardView";
import type { InterventionEventLike } from "@/lib/chat/computerFlowView";

type BotOption = { id: string; name: string };

type Props = {
  conversationId: string;
  /** Bot da conversa/selecionado — cofre padrão do card. */
  preferredBotId?: string | null;
};

export function SecureCredentialCard({ conversationId, preferredBotId }: Props) {
  const [state, setState] = useState(() => credentialCardStateFromEvents([]));
  const [bots, setBots] = useState<BotOption[]>([]);
  const [botId, setBotId] = useState<string>("");
  const [method, setMethod] = useState<CredentialLoginMethod | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/conversations/${encodeURIComponent(conversationId)}/events?limit=30`,
        { cache: "no-store" }
      );
      if (res.ok) {
        const data = (await res.json()) as { events?: InterventionEventLike[] };
        setState(credentialCardStateFromEvents(data.events ?? []));
      }
    } catch {
      /* polling recupera */
    }
  }, [conversationId]);

  useEffect(() => {
    if (!conversationId) return;
    void refresh();
    const interval = window.setInterval(() => void refresh(), 4000);
    return () => window.clearInterval(interval);
  }, [conversationId, refresh]);

  useEffect(() => {
    if (!state.visible || bots.length > 0) return;
    void (async () => {
      try {
        const res = await fetch("/api/bots?archived=none", { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as { bots?: Array<{ id: string; name: string }> };
        const list = (data.bots ?? []).map((b) => ({ id: b.id, name: b.name }));
        setBots(list);
        setBotId((current) =>
          current ||
          (preferredBotId && list.some((b) => b.id === preferredBotId)
            ? preferredBotId
            : list[0]?.id ?? "")
        );
      } catch {
        /* sem lista, o card declara abaixo */
      }
    })();
  }, [state.visible, bots.length, preferredBotId]);

  const save = useCallback(async () => {
    if (!method) return;
    const payload = buildCredentialCardPayload(state.origin, { method, username, password });
    if (!payload.ok) {
      setFeedback(payload.message);
      return;
    }
    if (!botId) {
      setFeedback("Escolha de qual bot é o cofre — ou crie um bot primeiro.");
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
        credential?: { label?: string; usernameMasked?: string | null };
      };
      if (res.ok && data.ok) {
        // O valor sai da tela na hora; fica só a identificação.
        setPassword("");
        setSaved(true);
        const savedMsg =
          `Guardado no cofre: ${data.credential?.label ?? state.host} (${data.credential?.usernameMasked ?? "conta identificada"}). `;
        if (method === "email_code") {
          setFeedback(savedMsg + "O código chega no seu email quando for entrar — ele nunca fica guardado.");
        } else {
          // F6: salvar no card é o consentimento — loga e continua daí.
          setFeedback(savedMsg + "Entrando com o cofre e continuando a tarefa…");
          const loginRes = await fetch("/api/computer/assisted-login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ conversationId, botId }),
          }).catch(() => null);
          const loginData = loginRes
            ? ((await loginRes.json().catch(() => ({}))) as { ok?: boolean; message?: string })
            : {};
          setFeedback(savedMsg + (loginData.message ??
            "Login guardado; se a tela de login continuar, assuma o controle no card ao lado."));
        }
      } else {
        setFeedback(data.message ?? "Não consegui salvar no cofre agora. Tente de novo.");
      }
    } catch {
      setFeedback("Falha de rede ao salvar no cofre. Nada foi guardado — tente de novo.");
    } finally {
      setBusy(false);
    }
  }, [method, state.origin, state.host, username, password, botId, conversationId]);

  if (!state.visible) return null;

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
      <p className="text-[11px] font-mono font-semibold text-[var(--selo)] uppercase">
        Login necessário — card seguro
      </p>
      <p className="text-xs text-[var(--text-primary)]">
        Parei numa tela de login em <strong>{state.host}</strong>. Como você entra lá?
      </p>
      {state.objective ? (
        <p className="text-[10px] font-mono text-[var(--text-muted)]">
          Tarefa em andamento: {state.objective}
        </p>
      ) : null}

      {!saved ? (
        <>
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
                  Guardo só o email e o método — o código é de uso único e nunca fica no cofre.
                </p>
              )}
              {bots.length > 1 ? (
                <label className="block space-y-1">
                  <span className="text-[11px] text-[var(--text-secondary)]">
                    Guardar no cofre de
                  </span>
                  <select
                    value={botId}
                    onChange={(e) => setBotId(e.target.value)}
                    className={inputClass}
                    data-testid="credential-bot"
                  >
                    {bots.map((bot) => (
                      <option key={bot.id} value={bot.id}>
                        {bot.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : bots.length === 1 ? (
                <p className="text-[11px] text-[var(--text-muted)]">
                  Guardar no cofre de {bots[0].name}.
                </p>
              ) : (
                <p className="text-[11px] text-[var(--text-secondary)]">
                  Ainda não há bot para guardar no cofre — crie um bot no chat ou faça o login
                  manualmente no card de intervenção.
                </p>
              )}
              <button
                type="button"
                disabled={busy || bots.length === 0}
                onClick={() => void save()}
                className="min-h-11 px-4 py-2 rounded-lg bg-[var(--selo)] text-[var(--base)] text-xs font-semibold disabled:opacity-40"
                data-testid="credential-save"
              >
                {busy ? "Guardando…" : "Guardar no cofre"}
              </button>
              <p className="text-[10px] text-[var(--text-muted)]">
                O que você digitar aqui não vira mensagem e o agente não vê o valor.
              </p>
            </div>
          ) : null}
        </>
      ) : null}

      {feedback ? (
        <p className="text-[11px] text-[var(--text-secondary)]" data-testid="credential-feedback">
          {feedback}
        </p>
      ) : null}
    </div>
  );
}
