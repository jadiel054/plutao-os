"use client";

import Link from "next/link";
import { FormEvent, useEffect, useId, useState } from "react";
import { BrandMark } from "@/components/BrandMark";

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
    <div className="min-h-dvh flex flex-col items-center justify-center px-4 bg-[var(--base)] text-[var(--text-primary)]">
      <div className="w-full max-w-sm space-y-6">
        <div className="text-center space-y-3">
          <div className="flex justify-center">
            <BrandMark size={52} />
          </div>
          <h1 className="text-xl font-semibold tracking-tight">Recuperar senha</h1>
          <p className="text-xs text-[var(--text-muted)]">
            Informe seu e-mail para receber um código de verificação.
          </p>
        </div>

        <form
          onSubmit={onSubmit}
          className="space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-xl"
          aria-busy={sending}
        >
          <div className="space-y-1.5">
            <label
              htmlFor={emailId}
              className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]"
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
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--selo)] transition-colors aria-[invalid=true]:border-red-500/60"
            />
            <p id={hintId} className="text-[11px] leading-4 text-[var(--text-muted)]">
              Por segurança, a resposta é a mesma para qualquer e-mail informado.
            </p>
          </div>

          <button
            type="submit"
            disabled={sending || (codeSent && cooldown > 0)}
            className="w-full rounded-xl bg-[var(--selo)] text-[var(--base)] font-semibold py-3 text-sm hover:bg-[var(--nucleo)] transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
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
              className="p-3 rounded-xl border border-red-500/40 bg-red-950/20 text-red-400 text-xs text-center"
            >
              {error}
            </div>
          )}

          {message && (
            <div
              role="status"
              aria-live="polite"
              className="space-y-3 p-3 rounded-xl border border-emerald-500/40 bg-emerald-950/20 text-emerald-400 text-xs"
            >
              <p className="text-center">{message}</p>
              {codeSent && (
                <div className="flex flex-col gap-2 text-center">
                  <Link
                    href={`/redefinir-senha?email=${encodeURIComponent(sentTo ?? "")}`}
                    className="rounded-xl bg-[var(--selo)] text-[var(--base)] font-semibold py-2.5 hover:bg-[var(--nucleo)] transition-colors"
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

        <p className="text-center text-xs text-[var(--text-secondary)]">
          Lembrou a senha?{" "}
          <Link href="/login" className="text-[var(--selo)] hover:underline font-medium">
            Entrar
          </Link>
        </p>
      </div>
    </div>
  );
}
