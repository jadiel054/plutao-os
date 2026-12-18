"use client";

/**
 * Nova home/login (protótipo aprovado pelo Jadiel em 2026-12-14):
 * fluxo único sem abas, Google em destaque com etiqueta de último
 * acesso, email com rótulos flutuantes, código por e-mail padrão banco
 * e feedback animado de erro/sucesso. Métodos existentes (Google,
 * GitHub, senha, magic link, convidado) continuam funcionando.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ClipboardEvent,
  FormEvent,
  KeyboardEvent,
  MouseEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { BrandMark } from "@/components/BrandMark";
import { migrateGuestChatLocalStorage } from "@/lib/auth/migrateGuestChatLocalStorage";
import { isNativeCapacitor, openOAuthInSystemBrowser } from "@/lib/auth/mobileOAuth";
import {
  LastAccessMethod,
  readLastAccessMethod,
  rememberLastAccessMethod,
} from "@/lib/auth/lastAccess";

type Mode = "enter" | "register" | "code" | "new-password";
type CodePurpose = "confirm" | "login" | "recover";

const CODE_TITLES: Record<CodePurpose, string> = {
  confirm: "Confirme seu e-mail",
  login: "Código de acesso",
  recover: "Recuperar conta",
};

function LastAccessBadge() {
  return (
    <span className="absolute -top-2 right-3 rounded-full bg-[var(--selo)] px-2 py-0.5 text-[10px] font-semibold text-[var(--base)]">
      Último acesso
    </span>
  );
}

function passwordStrength(password: string): { score: number; label: string } {
  let score = 0;
  if (password.length >= 8) score += 1;
  if (password.length >= 12) score += 1;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score += 1;
  if (/\d/.test(password)) score += 1;
  if (/[^A-Za-z0-9]/.test(password)) score += 1;
  const label = score <= 1 ? "Fraca" : score <= 3 ? "Boa" : "Forte";
  return { score, label };
}

export function AuthExperience({
  initialMode = "enter",
  nextPath = "/chat",
}: {
  initialMode?: "enter" | "register" | "recover";
  nextPath?: string;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>(initialMode === "register" ? "register" : "enter");
  const [recoverIntent, setRecoverIntent] = useState(initialMode === "recover");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [succeeded, setSucceeded] = useState(false);
  const [shakeKey, setShakeKey] = useState(0);
  const [lastAccess, setLastAccess] = useState<LastAccessMethod | null>(null);

  const [codePurpose, setCodePurpose] = useState<CodePurpose>("login");
  const [digits, setDigits] = useState<string[]>(["", "", "", "", "", ""]);
  const [codeState, setCodeState] = useState<"idle" | "error" | "success">("idle");
  const [verifiedCode, setVerifiedCode] = useState("");
  const digitRefs = useRef<Array<HTMLInputElement | null>>([]);

  useEffect(() => {
    setLastAccess(readLastAccessMethod());
  }, []);

  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const fillProgress =
    mode === "register"
      ? (emailValid ? 0.4 : 0) + (password.length >= 8 ? 0.4 : 0) + (termsAccepted ? 0.2 : 0)
      : (emailValid ? 0.5 : 0) + (password.length >= 8 ? 0.5 : 0);
  const strength = passwordStrength(password);

  function fail(text: string) {
    setError(text);
    setShakeKey((k) => k + 1);
  }

  function goAfterAuth(method: LastAccessMethod, realEmail?: string) {
    rememberLastAccessMethod(method);
    if (realEmail) migrateGuestChatLocalStorage(realEmail);
    setSucceeded(true);
    window.setTimeout(() => {
      router.push(nextPath);
      router.refresh();
    }, 650);
  }

  async function onOAuthClick(e: MouseEvent<HTMLAnchorElement>, method: LastAccessMethod) {
    rememberLastAccessMethod(method);
    if (!isNativeCapacitor()) return;
    e.preventDefault();
    const url = new URL(e.currentTarget.href, window.location.origin);
    url.searchParams.set("mobile", "1");
    await openOAuthInSystemBrowser(url.toString());
  }

  async function onGuest() {
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/guest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        fail(data.error || "Falha ao iniciar sessão como convidado.");
        return;
      }
      goAfterAuth("guest");
    } catch {
      fail("Erro de conexão. Tente novamente.");
    } finally {
      setLoading(false);
    }
  }

  async function requestCode(purpose: CodePurpose) {
    if (!emailValid) {
      fail("Informe seu e-mail para receber o código.");
      return;
    }
    setError(null);
    setMessage(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/email-code/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), purpose }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        fail(data.error ?? "Falha ao enviar o código.");
        return;
      }
      setCodePurpose(purpose);
      setDigits(["", "", "", "", "", ""]);
      setCodeState("idle");
      setMode("code");
      setMessage("Se o e-mail estiver correto, um código de 6 dígitos foi enviado.");
      window.setTimeout(() => digitRefs.current[0]?.focus(), 60);
    } catch {
      fail("Erro de rede ao enviar o código.");
    } finally {
      setLoading(false);
    }
  }

  async function onMagicLink() {
    if (!emailValid) {
      fail("Informe seu e-mail para receber o link.");
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/magic-link/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        fail(data.error ?? "Falha ao solicitar link de acesso.");
        return;
      }
      setMessage(data.message || "Link enviado com sucesso!");
    } catch {
      fail("Erro de rede ao solicitar link de acesso.");
    } finally {
      setLoading(false);
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setLoading(true);
    try {
      if (mode === "register") {
        const res = await fetch("/api/auth/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: name || null,
            email: email.trim(),
            password,
            termsAccepted,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          fail(data.error ?? "Falha no cadastro.");
          return;
        }
        if (data.needsConfirmation) {
          setCodePurpose("confirm");
          setDigits(["", "", "", "", "", ""]);
          setCodeState("idle");
          setMode("code");
          setMessage("Enviamos um código de 6 dígitos para confirmar seu e-mail.");
          window.setTimeout(() => digitRefs.current[0]?.focus(), 60);
          return;
        }
        goAfterAuth("email", data.user?.email ?? email.trim());
        return;
      }

      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        fail(data.error ?? "Falha no login.");
        return;
      }
      goAfterAuth("email", data.user?.email ?? email.trim());
    } catch {
      fail("Erro de rede ao conectar ao servidor.");
    } finally {
      setLoading(false);
    }
  }

  async function verifyCode(code: string) {
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/email-code/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), code, purpose: codePurpose }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setCodeState("error");
        fail(data.error ?? "Código inválido.");
        window.setTimeout(() => {
          setDigits(["", "", "", "", "", ""]);
          setCodeState("idle");
          digitRefs.current[0]?.focus();
        }, 900);
        return;
      }
      setCodeState("success");
      if (data.needsNewPassword) {
        setVerifiedCode(code);
        setPassword("");
        window.setTimeout(() => setMode("new-password"), 650);
        return;
      }
      goAfterAuth("code", data.user?.email ?? email.trim());
    } catch {
      setCodeState("error");
      fail("Erro de rede ao verificar o código.");
    } finally {
      setLoading(false);
    }
  }

  function onDigitChange(index: number, raw: string) {
    const only = raw.replace(/\D/g, "");
    if (!only) {
      const next = [...digits];
      next[index] = "";
      setDigits(next);
      return;
    }
    if (only.length > 1) {
      fillDigits(only);
      return;
    }
    const next = [...digits];
    next[index] = only;
    setDigits(next);
    if (index < 5) digitRefs.current[index + 1]?.focus();
    if (next.every((d) => d !== "")) void verifyCode(next.join(""));
  }

  function fillDigits(raw: string) {
    const only = raw.replace(/\D/g, "").slice(0, 6);
    const next = ["", "", "", "", "", ""];
    only.split("").forEach((d, i) => {
      next[i] = d;
    });
    setDigits(next);
    const focusIndex = Math.min(only.length, 5);
    digitRefs.current[focusIndex]?.focus();
    if (only.length === 6) void verifyCode(only);
  }

  function onDigitKeyDown(index: number, e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Backspace" && !digits[index] && index > 0) {
      digitRefs.current[index - 1]?.focus();
    }
  }

  function onCodePaste(e: ClipboardEvent<HTMLInputElement>) {
    e.preventDefault();
    fillDigits(e.clipboardData.getData("text"));
  }

  async function onNewPassword(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/email-code/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: email.trim(),
          code: verifiedCode,
          purpose: "recover",
          newPassword: password,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        fail(data.error ?? "Falha ao redefinir a senha.");
        return;
      }
      goAfterAuth("code", data.user?.email ?? email.trim());
    } catch {
      fail("Erro de rede ao redefinir a senha.");
    } finally {
      setLoading(false);
    }
  }

  const inputClass =
    "peer w-full min-h-11 rounded-xl bg-[var(--surface)] px-3.5 pt-5 pb-2 text-base text-[var(--text-primary)] outline-none ring-1 ring-[var(--border)] focus:ring-2 focus:ring-[var(--selo)] transition-shadow";
  const labelClass =
    "pointer-events-none absolute left-3.5 top-3.5 text-sm text-[var(--text-muted)] transition-all peer-focus:top-1.5 peer-focus:text-[11px] peer-[:not(:placeholder-shown)]:top-1.5 peer-[:not(:placeholder-shown)]:text-[11px]";

  return (
    <div className="plutao-auth-art min-h-dvh flex flex-col text-[var(--text-primary)]">
      <main className="flex-1 flex flex-col items-center justify-center px-4 py-10">
        <div className="w-full max-w-sm space-y-5">
          <div className="text-center space-y-3 plutao-stagger-in">
            <div className="flex justify-center">
              <BrandMark size={56} />
            </div>
            <h1 className="text-2xl font-semibold tracking-tight">
              {mode === "register"
                ? "Criar conta no Plutão"
                : mode === "code"
                  ? CODE_TITLES[codePurpose]
                  : mode === "new-password"
                    ? "Nova senha"
                    : "Entrar no Plutão"}
            </h1>
            <p className="text-sm text-[var(--text-muted)]">
              Seu sistema operacional autônomo pessoal.
            </p>
          </div>

          {mode === "code" ? (
            <section className="space-y-5 plutao-stagger-in" aria-label="Código por e-mail">
              <p className="text-center text-sm text-[var(--text-secondary)]">
                Código de 6 dígitos enviado para{" "}
                <span className="break-all font-medium text-[var(--text-primary)]">{email.trim()}</span>
              </p>
              <div className="relative flex justify-center gap-2" key={shakeKey}>
                {digits.map((digit, i) => (
                  <input
                    key={i}
                    ref={(el) => {
                      digitRefs.current[i] = el;
                    }}
                    value={digit}
                    onChange={(e) => onDigitChange(i, e.target.value)}
                    onKeyDown={(e) => onDigitKeyDown(i, e)}
                    onPaste={onCodePaste}
                    inputMode="numeric"
                    autoComplete={i === 0 ? "one-time-code" : "off"}
                    aria-label={`Dígito ${i + 1} do código`}
                    className={`h-14 w-11 min-w-0 rounded-xl bg-[var(--surface)] text-center text-xl font-semibold outline-none ring-1 ring-transparent focus:ring-2 focus:ring-[var(--selo)] ${
                      codeState === "error" ? "plutao-domino-fall" : ""
                    }`}
                    style={
                      codeState === "error" ? { animationDelay: `${i * 70}ms` } : undefined
                    }
                  />
                ))}
                {codeState === "success" && (
                  <span className="plutao-stamp-in absolute -right-1 -top-3 rounded-md border-2 border-[var(--selo)] px-2 py-0.5 text-xs font-bold uppercase tracking-wider text-[var(--selo)]">
                    Confirmado
                  </span>
                )}
              </div>
              <div className="flex items-center justify-between text-sm">
                <button
                  type="button"
                  onClick={() => {
                    setMode(codePurpose === "confirm" ? "register" : "enter");
                    setError(null);
                  }}
                  className="min-h-11 px-2 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  Voltar
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void requestCode(codePurpose)}
                  className="min-h-11 px-2 font-medium text-[var(--selo)] hover:underline disabled:opacity-50"
                >
                  Reenviar código
                </button>
              </div>
            </section>
          ) : mode === "new-password" ? (
            <form onSubmit={onNewPassword} className="space-y-4 plutao-stagger-in">
              <div className="relative" key={shakeKey}>
                <input
                  id="new-password"
                  type={showPassword ? "text" : "password"}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder=" "
                  className={`${inputClass} pr-12 ${error ? "plutao-shake" : ""}`}
                />
                <label htmlFor="new-password" className={labelClass}>
                  Nova senha
                </label>
                <button
                  type="button"
                  aria-label={showPassword ? "Esconder senha" : "Mostrar senha"}
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-1 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center text-[var(--text-muted)]"
                >
                  {showPassword ? "◉" : "◎"}
                </button>
              </div>
              <StrengthBar score={strength.score} label={strength.label} />
              <SubmitButton loading={loading} succeeded={succeeded} progress={password.length >= 8 ? 1 : 0.4}>
                Salvar nova senha
              </SubmitButton>
            </form>
          ) : (
            <>
              <div className="space-y-2.5 plutao-stagger-in" style={{ animationDelay: "40ms" }}>
                <div className="relative">
                  {lastAccess === "google" && <LastAccessBadge />}
                  <a
                    href={`/api/auth/google/authorize?next=${encodeURIComponent(nextPath)}`}
                    onClick={(e) => void onOAuthClick(e, "google")}
                    className="plutao-press flex min-h-12 w-full items-center justify-center gap-3 rounded-xl bg-[var(--text-primary)] px-4 py-3 text-base font-semibold text-[var(--base)]"
                  >
                    <GoogleIcon /> Continuar com Google
                  </a>
                </div>
                <div className="relative">
                  {lastAccess === "github" && <LastAccessBadge />}
                  <a
                    href={`/api/auth/github/authorize?next=${encodeURIComponent(nextPath)}`}
                    onClick={(e) => void onOAuthClick(e, "github")}
                    className="plutao-press flex min-h-12 w-full items-center justify-center gap-3 rounded-xl bg-[var(--surface)] px-4 py-3 text-base font-medium ring-1 ring-[var(--border)]"
                  >
                    <GitHubIcon /> Continuar com GitHub
                  </a>
                </div>
              </div>

              <div className="flex items-center gap-3" aria-hidden="true">
                <div className="flex-grow border-t border-[var(--border)]" />
                <span className="text-xs uppercase tracking-wider text-[var(--text-muted)]">ou</span>
                <div className="flex-grow border-t border-[var(--border)]" />
              </div>

              <form
                onSubmit={onSubmit}
                className="space-y-4 plutao-stagger-in"
                style={{ animationDelay: "80ms" }}
              >
                {mode === "register" && (
                  <div className="relative">
                    <input
                      id="auth-name"
                      type="text"
                      autoComplete="name"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder=" "
                      className={inputClass}
                    />
                    <label htmlFor="auth-name" className={labelClass}>
                      Nome
                    </label>
                  </div>
                )}
                <div className="relative" key={`email-${shakeKey}`}>
                  <input
                    id="auth-email"
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder=" "
                    className={`${inputClass} ${error && !emailValid ? "plutao-shake" : ""}`}
                  />
                  <label htmlFor="auth-email" className={labelClass}>
                    E-mail
                  </label>
                  {lastAccess === "email" && <LastAccessBadge />}
                </div>
                <div className="relative" key={`password-${shakeKey}`}>
                  <input
                    id="auth-password"
                    type={showPassword ? "text" : "password"}
                    required
                    minLength={8}
                    autoComplete={mode === "register" ? "new-password" : "current-password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder=" "
                    className={`${inputClass} pr-12 ${error && mode === "enter" ? "plutao-shake" : ""}`}
                  />
                  <label htmlFor="auth-password" className={labelClass}>
                    Senha
                  </label>
                  <button
                    type="button"
                    aria-label={showPassword ? "Esconder senha" : "Mostrar senha"}
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-1 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center text-[var(--text-muted)]"
                  >
                    {showPassword ? "◉" : "◎"}
                  </button>
                  {error && mode === "enter" && password.length > 0 && (
                    <div aria-hidden="true" className="pointer-events-none absolute -bottom-1 left-4 flex gap-1.5">
                      {password.slice(0, 12).split("").map((_, i) => (
                        <span
                          key={i}
                          className="plutao-dot-fall h-1.5 w-1.5 rounded-full bg-[var(--danger)]"
                          style={{ animationDelay: `${i * 45}ms` }}
                        />
                      ))}
                    </div>
                  )}
                </div>

                {mode === "register" && password.length > 0 && (
                  <StrengthBar score={strength.score} label={strength.label} />
                )}

                {mode === "register" && (
                  <label className="flex min-h-11 items-center gap-3 text-sm text-[var(--text-secondary)]">
                    <input
                      type="checkbox"
                      required
                      checked={termsAccepted}
                      onChange={(e) => setTermsAccepted(e.target.checked)}
                      className="h-5 w-5 accent-[var(--selo)]"
                    />
                    <span>
                      Li e aceito os{" "}
                      <Link href="/legal/termos" target="_blank" className="text-[var(--selo)] hover:underline">
                        Termos de Uso
                      </Link>{" "}
                      e a{" "}
                      <Link href="/legal/privacidade" target="_blank" className="text-[var(--selo)] hover:underline">
                        Política de Privacidade
                      </Link>
                      .
                    </span>
                  </label>
                )}

                <div className="relative">
                  {lastAccess === "email" && mode === "enter" && <LastAccessBadge />}
                  <SubmitButton loading={loading} succeeded={succeeded} progress={fillProgress}>
                    {mode === "register" ? "Criar conta" : "Entrar"}
                  </SubmitButton>
                </div>
              </form>

              <div className="space-y-1 text-center text-sm plutao-stagger-in" style={{ animationDelay: "120ms" }}>
                {mode === "enter" && (
                  <>
                    <div className="relative inline-block">
                      {lastAccess === "code" && <LastAccessBadge />}
                      <button
                        type="button"
                        disabled={loading}
                        onClick={() => void requestCode(recoverIntent ? "recover" : "login")}
                        className="min-h-11 px-3 font-medium text-[var(--selo)] hover:underline disabled:opacity-50"
                      >
                        {recoverIntent ? "Recuperar com código por e-mail" : "Entrar com código por e-mail"}
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center justify-center">
                      <button
                        type="button"
                        disabled={loading}
                        onClick={() => void onMagicLink()}
                        className="min-h-11 px-3 text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
                      >
                        Entrar com magic link
                      </button>
                      <button
                        type="button"
                        onClick={() => setRecoverIntent((v) => !v)}
                        className="min-h-11 px-3 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      >
                        {recoverIntent ? "Voltar ao acesso" : "Esqueci minha senha"}
                      </button>
                    </div>
                  </>
                )}
                <p className="text-[var(--text-secondary)]">
                  {mode === "register" ? "Já tem conta? " : "Não tem conta? "}
                  <button
                    type="button"
                    onClick={() => {
                      setMode(mode === "register" ? "enter" : "register");
                      setError(null);
                      setMessage(null);
                    }}
                    className="min-h-11 px-1 font-medium text-[var(--selo)] hover:underline"
                  >
                    {mode === "register" ? "Entrar" : "Criar conta"}
                  </button>
                </p>
                <div className="relative">
                  {lastAccess === "guest" && <LastAccessBadge />}
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void onGuest()}
                    className="plutao-press min-h-11 w-full rounded-xl border border-dashed border-[var(--border)] px-4 py-2.5 text-sm font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-50"
                  >
                    Explorar como convidado
                  </button>
                </div>
              </div>
            </>
          )}

          {error && (
            <div
              className="rounded-xl bg-[var(--surface)] p-3 text-center text-sm text-[var(--danger)] ring-1 ring-[var(--danger)]/40"
              role="alert"
            >
              {error}
            </div>
          )}
          {message && !error && (
            <div
              className="rounded-xl bg-[var(--surface)] p-3 text-center text-sm text-[var(--text-secondary)] ring-1 ring-[var(--border)]"
              role="status"
            >
              {message}
            </div>
          )}
        </div>
      </main>
      <footer className="pb-6 text-center text-xs text-[var(--text-muted)]">
        <Link href="/legal/privacidade" className="px-2 py-2 hover:text-[var(--text-primary)]">
          Privacidade
        </Link>
        ·
        <Link href="/legal/termos" className="px-2 py-2 hover:text-[var(--text-primary)]">
          Termos
        </Link>
      </footer>
    </div>
  );
}

function SubmitButton({
  children,
  loading,
  succeeded,
  progress,
}: {
  children: string;
  loading: boolean;
  succeeded: boolean;
  progress: number;
}) {
  return (
    <button
      type="submit"
      disabled={loading || succeeded}
      className="plutao-press flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[var(--selo)] px-4 py-3 text-base font-semibold text-[var(--base)] transition-all duration-300 disabled:cursor-default"
      style={{
        opacity: 0.45 + progress * 0.55,
        transform: `translateY(${(1 - progress) * 4}px)`,
      }}
    >
      {succeeded ? (
        <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" aria-label="Sucesso">
          <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="2" className="plutao-check-circle" />
          <path d="M8 12.5l2.5 2.5L16 9.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="plutao-check-mark" />
        </svg>
      ) : loading ? (
        <span className="plutao-spin inline-block h-5 w-5 rounded-full border-2 border-current border-t-transparent" aria-label="Carregando" />
      ) : (
        children
      )}
    </button>
  );
}

function StrengthBar({ score, label }: { score: number; label: string }) {
  return (
    <div aria-label={`Força da senha: ${label}`}>
      <div className="flex gap-1.5">
        {[0, 1, 2, 3, 4].map((i) => (
          <span
            key={i}
            className="h-1.5 flex-1 rounded-full transition-colors"
            style={{
              backgroundColor: i < score ? "var(--selo)" : "var(--border)",
            }}
          />
        ))}
      </div>
      <p className="mt-1 text-xs text-[var(--text-muted)]">Senha {label.toLowerCase()}</p>
    </div>
  );
}

function GoogleIcon() {
  return (
    <svg className="h-5 w-5" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#EA4335" d="M12 5c1.6 0 3 .6 4.1 1.6l3.1-3.1C17.3 1.7 14.8 1 12 1 7.5 1 3.7 3.6 1.9 7.3l3.7 2.9C6.5 7.3 9 5 12 5z" />
      <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5c-.3 1.5-1.1 2.8-2.4 3.7l3.7 2.9c2.2-2 3.7-5 3.7-8.8z" />
      <path fill="#FBBC05" d="M5.6 14.8c-.2-.7-.4-1.5-.4-2.3s.2-1.6.4-2.3L1.9 7.3C.7 9.7 0 12.3 0 15s.7 5.3 1.9 7.7l3.7-2.9z" />
      <path fill="#34A853" d="M12 23c3.2 0 6-1.1 8-3l-3.7-2.9c-1.1.7-2.5 1.2-4.3 1.2-3 0-5.5-2.3-6.4-5.2L1.9 16C3.7 19.7 7.5 23 12 23z" />
    </svg>
  );
}

function GitHubIcon() {
  return (
    <svg className="h-5 w-5 fill-current" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0024 12c0-6.63-5.37-12-12-12z" />
    </svg>
  );
}
