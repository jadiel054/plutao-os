"use client";

import Link from "next/link";
import { FormEvent, useEffect, useId, useState } from "react";
import { AuthShell } from "@/components/auth/AuthShell";

const RESEND_COOLDOWN_SECONDS = 60;
const GENERIC_MESSAGE =
  "Se os dados estiverem corretos, enviaremos um código de verificação. Verifique sua caixa de entrada e a pasta de spam.";

export default function RecoverPasswordPage() {
  const emailId = useId();
  const hintId = useId();
  const errorId = useId();

  const [email, setEmail] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setInterval(() => {
      setCooldown((current) => Math.max(0, current - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (sending || cooldown > 0) return;

    setError(null);
    setMessage(null);
    setSending(true);

    try {
      const res = await fetch("/api/auth/password/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = await res.json().catch(() => ({}));

      if (res.status === 429) {
        const retryAfter = Number(res.headers.get("Retry-After"));
        setCooldown(
          Number.isFinite(retryAfter) && retryAfter > 0
            ? retryAfter
            : RESEND_COOLDOWN_SECONDS
        );
        setError(
          data.error ??
            "Muitas tentativas em pouco tempo. Aguarde alguns minutos antes de tentar novamente."
        );
        return;
      }

      if (!res.ok) {
        setError(data.error ?? "Não foi possível solicitar o código agora.");
        return;
      }

      setMessage(data.message ?? GENERIC_MESSAGE);
      setSentTo(email.trim().toLowerCase());
      setCooldown(RESEND_COOLDOWN_SECONDS);
    } catch {
      setError("Erro de rede ao solicitar o código. Tente novamente.");
    } finally {
      setSending(false);
    }
  }

  function useAnotherEmail() {
    setSentTo(null);
    setMessage(null);
    setError(null);
    setCooldown(0);
  }

  const codeSent = sentTo !== null;
  const resendLabel =
    cooldown > 0 ? `Reenviar código (${cooldown}s)` : "Reenviar código";

  return (
    <AuthShell
      eyebrow="Recuperação"
      title="Recuperar senha"
      subtitle="Informe seu e-mail para receber um código de verificação de uso único."
      footer={
        <p className="text-center text-[12px] text-[var(--v2-text-3)]">
          Lembrou a senha?{" "}
          <Link href="/login" className="font-medium text-[var(--selo)] hover:underline">
            Entrar
          </Link>
        </p>
      }
    >
      <div className="space-y-4">

        <form
          onSubmit={onSubmit}
          className="panel space-y-4 p-5"
          aria-busy={sending}
        >
          <div className="space-y-1.5">
            <label
              htmlFor={emailId}
              className="eyebrow"
            >
              E-mail
            </label>
            <input
              id={emailId}
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="seu@email.com"
              aria-invalid={Boolean(error)}
              aria-describedby={error ? `${hintId} ${errorId}` : hintId}
              className="field aria-[invalid=true]:border-red-500/60"
            />
            <p id={hintId} className="text-[11px] leading-4 text-[var(--v2-text-3)]">
              Por segurança, a resposta é a mesma para qualquer e-mail informado.
            </p>
          </div>

          <button
            type="submit"
            disabled={sending || (codeSent && cooldown > 0)}
            className="btn btn-primary w-full py-3"
          >
            {sending
              ? "Enviando…"
              : codeSent
                ? resendLabel
                : "Enviar código de recuperação"}
          </button>

          {error && (
            <div
              id={errorId}
              role="alert"
              className="rounded-xl border border-rose-500/30 bg-rose-500/[0.07] p-3 text-center text-[11.5px] text-rose-300"
            >
              {error}
            </div>
          )}

          {message && (
            <div
              role="status"
              aria-live="polite"
              className="space-y-3 rounded-xl border border-emerald-500/30 bg-emerald-500/[0.07] p-3 text-[11.5px] text-emerald-300"
            >
              <p className="text-center">{message}</p>
              {codeSent && (
                <div className="flex flex-col gap-2 text-center">
                  <Link
                    href={`/redefinir-senha?email=${encodeURIComponent(sentTo ?? "")}`}
                    className="btn btn-primary w-full"
                  >
                    Já tenho o código
                  </Link>
                  <button
                    type="button"
                    onClick={useAnotherEmail}
                    className="text-[var(--text-secondary)] underline underline-offset-2 hover:text-[var(--text-primary)]"
                  >
                    Usar outro e-mail
                  </button>
                </div>
              )}
            </div>
          )}
        </form>

      </div>
    </AuthShell>
  );
}
