"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, MouseEvent, Suspense, useState } from "react";
import { ArrowRight, Eye, EyeOff, Loader2, Mail } from "lucide-react";
import { AuthShell } from "@/components/auth/AuthShell";
import { migrateGuestChatLocalStorage } from "@/lib/auth/migrateGuestChatLocalStorage";
import { isNativeCapacitor, openOAuthInSystemBrowser } from "@/lib/auth/mobileOAuth";

function safeNextPath(raw: string | null): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//")) return "/chat";
  return raw;
}

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextPath = safeNextPath(searchParams.get("next"));

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [magicLinkEmail, setMagicLinkEmail] = useState("");
  const [showMagicForm, setShowMagicForm] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [magicLoading, setMagicLoading] = useState(false);

  async function onSubmitPassword(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Falha no login");
        return;
      }
      const realEmail = typeof data.user?.email === "string" ? data.user.email : email;
      migrateGuestChatLocalStorage(realEmail);
      router.push(nextPath);
      router.refresh();
    } catch {
      setError("Erro de rede ao conectar ao servidor");
    } finally {
      setLoading(false);
    }
  }

  async function onSubmitMagicLink(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setMagicLoading(true);
    try {
      const res = await fetch("/api/auth/magic-link/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: magicLinkEmail }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Falha ao solicitar link de acesso");
        return;
      }
      setMessage(data.message || "Link enviado com sucesso!");
    } catch {
      setError("Erro de rede ao solicitar link de acesso");
    } finally {
      setMagicLoading(false);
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
      eyebrow="Bem-vindo de volta"
      title="Entrar no Plutão"
      subtitle="Acesse seu espaço de missões, bots e conectores."
      footer={
        <p className="text-center text-[12px] text-[var(--v2-text-3)]">
          Não tem conta?{" "}
          <Link href="/register" className="font-medium text-[var(--selo)] hover:underline">
            Criar conta
          </Link>
        </p>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-2 sm:grid-cols-2">
          <a
            href={`/api/auth/google/authorize?next=${encodeURIComponent(nextPath)}`}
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
            href={`/api/auth/github/authorize?next=${encodeURIComponent(nextPath)}`}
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

        {showMagicForm ? (
          <form onSubmit={onSubmitMagicLink} className="panel space-y-4 p-5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-[13px] font-semibold text-[var(--v2-text)]">Entrar com Magic Link</p>
                <p className="mt-0.5 text-[11px] text-[var(--v2-text-3)]">Enviamos um link de uso único.</p>
              </div>
              <button
                type="button"
                onClick={() => setShowMagicForm(false)}
                className="text-[11px] text-[var(--v2-text-3)] hover:text-[var(--v2-text)]"
              >
                Usar senha
              </button>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="magic-link-email" className="eyebrow">
                E-mail
              </label>
              <input
                id="magic-link-email"
                type="email"
                required
                value={magicLinkEmail}
                onChange={(e) => setMagicLinkEmail(e.target.value)}
                placeholder="seu@email.com"
                className="field"
              />
            </div>
            <button type="submit" disabled={magicLoading} className="btn btn-primary w-full">
              {magicLoading ? <Loader2 size={15} className="animate-spin" /> : <Mail size={15} />}
              {magicLoading ? "Enviando…" : "Enviar link por e-mail"}
            </button>
          </form>
        ) : (
          <form onSubmit={onSubmitPassword} className="panel space-y-4 p-5">
            <div className="space-y-1.5">
              <label htmlFor="login-email" className="eyebrow">
                E-mail
              </label>
              <input
                id="login-email"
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
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="login-password" className="eyebrow">
                  Senha
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setMagicLinkEmail(email);
                    setShowMagicForm(true);
                  }}
                  className="shrink-0 text-[10.5px] text-[var(--selo)] hover:underline"
                >
                  Entrar sem senha
                </button>
              </div>
              <div className="relative">
                <input
                  id="login-password"
                  type={showPassword ? "text" : "password"}
                  required
                  minLength={8}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="field pr-11"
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
              <div className="text-right">
                <Link
                  href="/recuperar-senha"
                  className="text-[10.5px] text-[var(--v2-text-3)] hover:text-[var(--v2-text)] hover:underline"
                >
                  Esqueci minha senha
                </Link>
              </div>
            </div>

            <button type="submit" disabled={loading} className="btn btn-primary w-full py-3">
              {loading ? <Loader2 size={15} className="animate-spin" /> : null}
              {loading ? "Autenticando…" : "Entrar"}
              {!loading ? <ArrowRight size={15} /> : null}
            </button>
          </form>
        )}

        {error ? (
          <div
            className="rounded-xl border border-rose-500/30 bg-rose-500/[0.07] p-3 text-center text-[11.5px] text-rose-300"
            role="alert"
          >
            {error}
          </div>
        ) : null}

        {message ? (
          <div
            className="rounded-xl border border-emerald-500/30 bg-emerald-500/[0.07] p-3 text-center text-[11.5px] text-emerald-300"
            role="status"
          >
            {message}
          </div>
        ) : null}
      </div>
    </AuthShell>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-dvh items-center justify-center bg-[#070a08] text-xs text-[var(--v2-text-3)]">
          Carregando…
        </div>
      }
    >
      <LoginForm />
    </Suspense>
  );
}
