"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { FormEvent, MouseEvent, useState } from "react";
import { ArrowRight, Check, Eye, EyeOff, Loader2 } from "lucide-react";
import { AuthShell } from "@/components/auth/AuthShell";
import { migrateGuestChatLocalStorage } from "@/lib/auth/migrateGuestChatLocalStorage";
import { isNativeCapacitor, openOAuthInSystemBrowser } from "@/lib/auth/mobileOAuth";

export default function RegisterPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  const passwordStrength = Math.min(
    4,
    (password.length >= 8 ? 1 : 0) +
      (/[A-Z]/.test(password) ? 1 : 0) +
      (/[0-9]/.test(password) ? 1 : 0) +
      (/[^A-Za-z0-9]/.test(password) ? 1 : 0)
  );
  const strengthLabel = ["Muito curta", "Fraca", "Média", "Boa", "Forte"][passwordStrength];

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setConfirmError(null);

    if (password !== confirmPassword) {
      setConfirmError("As senhas não conferem.");
      return;
    }

    setLoading(true);
    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name || null,
          email,
          password,
          confirmPassword,
          termsAccepted,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Falha no cadastro");
        return;
      }
      const realEmail = typeof data.user?.email === "string" ? data.user.email : email;
      migrateGuestChatLocalStorage(realEmail);
      router.push("/chat");
      router.refresh();
    } catch {
      setError("Erro de rede ao cadastrar usuário");
    } finally {
      setLoading(false);
    }
  }

  async function onOAuthClick(e: MouseEvent<HTMLAnchorElement>) {
    if (!isNativeCapacitor()) return;
    e.preventDefault();
    const url = new URL(e.currentTarget.href, window.location.origin);
    url.searchParams.set("mobile", "1");
    await openOAuthInSystemBrowser(url.toString());
  }

  return (
    <AuthShell
      eyebrow="Novo workspace"
      title="Criar conta no Plutão"
      subtitle="Um cockpit pessoal para missões, agentes e construção."
      footer={
        <p className="text-center text-[12px] text-[var(--v2-text-3)]">
          Já tem conta?{" "}
          <Link href="/login" className="font-medium text-[var(--selo)] hover:underline">
            Entrar
          </Link>
        </p>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-2 sm:grid-cols-2">
          <a
            href="/api/auth/google/authorize"
            onClick={(e) => void onOAuthClick(e)}
            className="btn btn-secondary w-full"
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden>
              <path
                fill="#EA4335"
                d="M12 5c1.6 0 3 .6 4.1 1.6l3.1-3.1C17.3 1.7 14.8 1 12 1 7.5 1 3.7 3.6 1.9 7.3l3.7 2.9C6.5 7.3 9 5 12 5z"
              />
              <path
                fill="#4285F4"
                d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5c-.3 1.5-1.1 2.8-2.4 3.7l3.7 2.9c2.2-2 3.7-5 3.7-8.8z"
              />
              <path
                fill="#FBBC05"
                d="M5.6 14.8c-.2-.7-.4-1.5-.4-2.3s.2-1.6.4-2.3L1.9 7.3C.7 9.7 0 12.3 0 15s.7 5.3 1.9 7.7l3.7-2.9z"
              />
              <path
                fill="#34A853"
                d="M12 23c3.2 0 6-1.1 8-3l-3.7-2.9c-1.1.7-2.5 1.2-4.3 1.2-3 0-5.5-2.3-6.4-5.2L1.9 16C3.7 19.7 7.5 23 12 23z"
              />
            </svg>
            Google
          </a>
          <a
            href="/api/auth/github/authorize"
            onClick={(e) => void onOAuthClick(e)}
            className="btn btn-secondary w-full"
          >
            <svg className="h-4 w-4 fill-current" viewBox="0 0 24 24" aria-hidden>
              <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0024 12c0-6.63-5.37-12-12-12z" />
            </svg>
            GitHub
          </a>
        </div>

        <div className="flex items-center gap-3 py-1">
          <div className="h-px flex-1 bg-[var(--v2-line)]" />
          <span className="font-mono text-[9px] uppercase tracking-[0.18em] text-[var(--v2-text-3)]">
            ou com e-mail
          </span>
          <div className="h-px flex-1 bg-[var(--v2-line)]" />
        </div>

        <form onSubmit={onSubmit} className="panel space-y-4 p-5">
          <div className="space-y-1.5">
            <label htmlFor="register-name" className="eyebrow">
              Nome
            </label>
            <input
              id="register-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Como devemos chamar você?"
              className="field"
              autoComplete="name"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="register-email" className="eyebrow">
              E-mail
            </label>
            <input
              id="register-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="seu@email.com"
              className="field"
              autoComplete="email"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="register-password" className="eyebrow">
              Senha (mín. 8)
            </label>
            <div className="relative">
              <input
                id="register-password"
                type={showPassword ? "text" : "password"}
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Mínimo de 8 caracteres"
                className="field pr-11"
                autoComplete="new-password"
              />
              <button
                type="button"
                onClick={() => setShowPassword((value) => !value)}
                className="absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-[var(--v2-text-3)] hover:bg-white/[0.05] hover:text-[var(--v2-text)]"
                aria-label={showPassword ? "Ocultar senha" : "Mostrar senha"}
              >
                {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>
            {password ? (
              <div className="flex items-center gap-2">
                <div className="flex flex-1 gap-1">
                  {[1, 2, 3, 4].map((level) => (
                    <span
                      key={level}
                      className={`h-1 flex-1 rounded-full ${
                        passwordStrength >= level
                          ? passwordStrength >= 3
                            ? "bg-emerald-400"
                            : "bg-amber-400"
                          : "bg-white/10"
                      }`}
                    />
                  ))}
                </div>
                <span className="text-[10px] text-[var(--v2-text-3)]">{strengthLabel}</span>
              </div>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="register-confirm" className="eyebrow">
              Confirmar senha
            </label>
            <input
              id="register-confirm"
              type={showPassword ? "text" : "password"}
              required
              minLength={8}
              value={confirmPassword}
              onChange={(e) => {
                setConfirmPassword(e.target.value);
                if (confirmError) setConfirmError(null);
              }}
              placeholder="Repita a senha"
              className="field"
              autoComplete="new-password"
              aria-invalid={Boolean(confirmError)}
            />
            {confirmError ? (
              <p className="text-[11px] text-rose-300" role="alert">
                {confirmError}
              </p>
            ) : null}
          </div>

          <label className="flex items-start gap-2.5 text-[11.5px] leading-relaxed text-[var(--v2-text-2)]">
            <input
              type="checkbox"
              checked={termsAccepted}
              onChange={(e) => setTermsAccepted(e.target.checked)}
              required
              className="mt-0.5 h-4 w-4 rounded border-white/20 bg-black/30 accent-[var(--selo)]"
            />
            <span>
              Concordo com os{" "}
              <Link href="/legal/termos" className="text-[var(--selo)] hover:underline">
                Termos
              </Link>{" "}
              e a{" "}
              <Link href="/legal/privacidade" className="text-[var(--selo)] hover:underline">
                Privacidade
              </Link>
              .
            </span>
          </label>

          <button type="submit" disabled={loading} className="btn btn-primary w-full py-3">
            {loading ? <Loader2 size={15} className="animate-spin" /> : null}
            {loading ? "Criando conta…" : "Criar conta com e-mail"}
            {!loading ? <ArrowRight size={15} /> : null}
          </button>

          <div className="flex items-center justify-center gap-1.5 text-[10.5px] text-[var(--v2-text-3)]">
            <Check size={12} className="text-[var(--selo)]" />
            Sem cartão de crédito para começar
          </div>
        </form>

        {error ? (
          <div
            className="rounded-xl border border-rose-500/30 bg-rose-500/[0.07] p-3 text-center text-[11.5px] text-rose-300"
            role="alert"
          >
            {error}
          </div>
        ) : null}
      </div>
    </AuthShell>
  );
}
