/**
 * F6 — detecção de login por DOM + decisão do login assistido (puro).
 * URL/título escapam modal e /auth; campo de senha visível é o sinal forte.
 */
export type DomLoginSignals = {
  visiblePasswordInputs: number;
  visibleUsernameInputs: number;
  visibleCodeInputs: number;
  hasSubmit: boolean;
  /** Etapa só-email (sem senha ainda): campo de email/usuário visível. */
  visibleEmailInputs?: number;
  /** Contexto textual de acesso ao redor do formulário (entrar/login/conta). */
  hasLoginContext?: boolean;
};

export function classifyDomLogin(s: DomLoginSignals): boolean {
  if (s.visiblePasswordInputs > 0 && (s.visibleUsernameInputs > 0 || s.hasSubmit)) return true;
  // OTP/código de uso único: mesmo sem /login na URL e sem senha, é
  // etapa de autenticação e precisa parar para humano.
  if (s.visibleCodeInputs > 0 && (s.hasSubmit || s.hasLoginContext)) return true;
  // Etapa só-email: exige contexto de acesso + submit para não confundir
  // newsletter/busca com login.
  return Boolean(
    (s.visibleEmailInputs ?? 0) > 0 && s.hasSubmit && s.hasLoginContext
  );
}

/** Plataformas cuja regra proíbe automatizar a sessão logada do dono. */
export function isAutomatedLoginForbiddenHost(pageUrl: string | null | undefined): boolean {
  if (!pageUrl) return false;
  try {
    const host = new URL(pageUrl).hostname.toLowerCase();
    return /(^|\.)mercadolivre\./.test(host) || /(^|\.)mercadolibre\./.test(host);
  } catch {
    return false;
  }
}

export type AssistedLoginDecision =
  | { action: "fill"; reason: string }
  | { action: "ask_card"; reason: string }
  | { action: "manual_only"; reason: string }
  | { action: "email_code"; reason: string };

export function decideAssistedLogin(input: {
  pageUrl: string;
  hasVaultLogin: boolean;
  method: "email_password" | "email_code" | null;
  hasMandate: boolean;
  /** Consentimento explícito agora (acabou de salvar no card seguro). */
  consentNow?: boolean;
}): AssistedLoginDecision {
  if (isAutomatedLoginForbiddenHost(input.pageUrl)) {
    return { action: "manual_only", reason: "plataforma proíbe automatizar a sessão logada — login manual assistido" };
  }
  if (!input.hasVaultLogin) {
    return { action: "ask_card", reason: "sem login guardado no cofre para este site — card seguro na conversa" };
  }
  if (input.method === "email_code") {
    return { action: "email_code", reason: "método email/código — código de uso único nunca é guardado nem digitado pelo agente" };
  }
  if (!input.hasMandate && !input.consentNow) {
    return { action: "ask_card", reason: "login guardado, mas sem mandato para reusar sozinho — confirmar no card" };
  }
  return { action: "fill", reason: input.consentNow ? "consentimento no card seguro" : "mandato ativo do bot" };
}
