"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useId, useState } from "react";
import { BrandMark } from "@/components/BrandMark";

const MIN_PASSWORD_LENGTH = 8;

type FieldErrors = {
  code?: string;
  password?: string;
  confirmPassword?: string;
};

function ResetPasswordForm() {
  const searchParams = useSearchParams();
  const codeId = useId();
  const passwordId = useId();
  const confirmId = useId();
  const errorId = useId();

  const [email, setEmail] = useState(searchParams.get("email") ?? "");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [loading, setLoading] = useState(false);

  function validate(): boolean {
    const next: FieldErrors = {};
    if (!/^\d{6}$/.test(code.trim())) {
      next.code = "Informe o código de 6 dígitos recebido por e-mail.";
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      next.password = `A nova senha deve ter no mínimo ${MIN_PASSWORD_LENGTH} caracteres.`;
    }
    if (confirmPassword !== password) {
      next.confirmPassword = "As senhas não conferem.";
    }
    setFieldErrors(next);
    return Object.keys(next).length === 0;
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!validate()) return;

    setLoading(true);
    try {
      const res = await fetch("/api/auth/password/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          code: code.trim(),
          password,
          confirmPassword,
        }),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        setError(
          data.error ??
            "Não foi possível redefinir a senha. Solicite um novo código."
        );
        return;
      }

      setSuccess(true);
    } catch {
      setError("Erro de rede ao redefinir a senha. Tente novamente.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-dvh flex flex-col items-center justify-center px-4 bg-[var(--base)] text-[var(--text-primary)]">
      <div className="w-full max-w-sm space-y-6">
        <div className="text-center space-y-3">
          <div className="flex justify-center">
            <BrandMark size={52} />
          </div>
          <h1 className="text-xl font-semibold tracking-tight">Criar nova senha</h1>
          <p className="text-xs text-[var(--text-muted)]">
            Use o código de 6 dígitos enviado para seu e-mail.
          </p>
        </div>

        {success ? (
          <div
            role="status"
            aria-live="polite"
            className="space-y-4 rounded-2xl border border-emerald-500/40 bg-emerald-950/20 p-5 text-center shadow-xl"
          >
            <p className="text-sm text-emerald-400">
              Senha redefinida com sucesso. Todas as sessões anteriores foram
              encerradas.
            </p>
            <Link
              href="/login"
              className="block w-full rounded-xl bg-[var(--selo)] text-[var(--base)] font-semibold py-3 text-sm hover:bg-[var(--nucleo)] transition-all"
            >
              Entrar com a nova senha
            </Link>
          </div>
        ) : (
          <form
            onSubmit={onSubmit}
            className="space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-xl"
            aria-busy={loading}
          >
            <div className="space-y-1.5">
              <label
                htmlFor="reset-email"
                className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]"
              >
                E-mail
              </label>
              <input
                id="reset-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="seu@email.com"
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--selo)] transition-colors"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={codeId}
                className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]"
              >
                Código de verificação
              </label>
              <input
                id={codeId}
                type="text"
                required
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                pattern="\d{6}"
                value={code}
                onChange={(e) =>
                  setCode(e.target.value.replace(/\D/g, "").slice(0, 6))
                }
                placeholder="000000"
                aria-invalid={Boolean(fieldErrors.code)}
                aria-describedby={
                  fieldErrors.code ? `${codeId}-error` : `${codeId}-hint`
                }
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3.5 py-2.5 text-sm tracking-[0.4em] font-mono text-[var(--text-primary)] outline-none focus:border-[var(--selo)] transition-colors aria-[invalid=true]:border-red-500/60"
              />
              <p id={`${codeId}-hint`} className="text-[11px] text-[var(--text-muted)]">
                O código expira em 15 minutos e só pode ser usado uma vez.
              </p>
              {fieldErrors.code && (
                <p id={`${codeId}-error`} role="alert" className="text-[11px] text-red-400">
                  {fieldErrors.code}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={passwordId}
                className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]"
              >
                Nova senha (mín. {MIN_PASSWORD_LENGTH})
              </label>
              <input
                id={passwordId}
                type="password"
                required
                minLength={MIN_PASSWORD_LENGTH}
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                aria-invalid={Boolean(fieldErrors.password)}
                aria-describedby={
                  fieldErrors.password ? `${passwordId}-error` : undefined
                }
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--selo)] transition-colors aria-[invalid=true]:border-red-500/60"
              />
              {fieldErrors.password && (
                <p id={`${passwordId}-error`} role="alert" className="text-[11px] text-red-400">
                  {fieldErrors.password}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={confirmId}
                className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]"
              >
                Confirmar nova senha
              </label>
              <input
                id={confirmId}
                type="password"
                required
                minLength={MIN_PASSWORD_LENGTH}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="••••••••"
                aria-invalid={Boolean(fieldErrors.confirmPassword)}
                aria-describedby={
                  fieldErrors.confirmPassword ? `${confirmId}-error` : undefined
                }
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--selo)] transition-colors aria-[invalid=true]:border-red-500/60"
              />
              {fieldErrors.confirmPassword && (
                <p id={`${confirmId}-error`} role="alert" className="text-[11px] text-red-400">
                  {fieldErrors.confirmPassword}
                </p>
              )}
            </div>

            {error && (
              <div
                id={errorId}
                role="alert"
                className="p-3 rounded-xl border border-red-500/40 bg-red-950/20 text-red-400 text-xs text-center"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-xl bg-[var(--selo)] text-[var(--base)] font-semibold py-3 text-sm hover:bg-[var(--nucleo)] transition-all disabled:opacity-50 cursor-pointer"
            >
              {loading ? "Redefinindo…" : "Redefinir senha"}
            </button>
          </form>
        )}

        <p className="text-center text-xs text-[var(--text-secondary)]">
          Não recebeu o código?{" "}
          <Link
            href="/recuperar-senha"
            className="text-[var(--selo)] hover:underline font-medium"
          >
            Solicitar novo código
          </Link>
        </p>
      </div>
    </div>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-dvh flex items-center justify-center bg-[var(--base)] text-[var(--text-muted)] text-sm font-mono">
          Carregando…
        </div>
      }
    >
      <ResetPasswordForm />
    </Suspense>
  );
}
