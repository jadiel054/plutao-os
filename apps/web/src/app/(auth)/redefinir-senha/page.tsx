"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useId, useState } from "react";
import { AuthShell } from "@/components/auth/AuthShell";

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
    <AuthShell
      eyebrow="Nova credencial"
      title="Criar nova senha"
      subtitle="Use o código de 6 dígitos enviado para seu e-mail."
      footer={
        <p className="text-center text-[12px] text-[var(--v2-text-3)]">
          Não recebeu o código?{" "}
          <Link href="/recuperar-senha" className="font-medium text-[var(--selo)] hover:underline">
            Solicitar novo código
          </Link>
        </p>
      }
    >
      <div className="space-y-4">

        {success ? (
          <div
            role="status"
            aria-live="polite"
            className="panel space-y-4 border-emerald-500/30 p-5 text-center"
          >
            <p className="text-sm text-emerald-400">
              Senha redefinida com sucesso. Todas as sessões anteriores foram
              encerradas.
            </p>
            <Link
              href="/login"
              className="btn btn-primary w-full py-3"
            >
              Entrar com a nova senha
            </Link>
          </div>
        ) : (
          <form
            onSubmit={onSubmit}
            className="panel space-y-4 p-5"
            aria-busy={loading}
          >
            <div className="space-y-1.5">
              <label
                htmlFor="reset-email"
                className="eyebrow"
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
                className="field"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={codeId}
                className="eyebrow"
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
                className="field font-mono tracking-[0.4em] aria-[invalid=true]:border-red-500/60"
              />
              <p id={`${codeId}-hint`} className="text-[11px] text-[var(--v2-text-3)]">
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
                className="eyebrow"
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
                className="field aria-[invalid=true]:border-red-500/60"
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
                className="eyebrow"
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
                className="field aria-[invalid=true]:border-red-500/60"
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
                className="rounded-xl border border-rose-500/30 bg-rose-500/[0.07] p-3 text-center text-[11.5px] text-rose-300"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="btn btn-primary w-full py-3"
            >
              {loading ? "Redefinindo…" : "Redefinir senha"}
            </button>
          </form>
        )}

      </div>
    </AuthShell>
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
