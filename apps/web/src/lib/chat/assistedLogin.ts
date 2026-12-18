/**
 * F6 — login assistido completo (servidor).
 * Consulta o cofre ANTES do handoff; com mandato (reuso) ou
 * consentimento agora (card seguro recém-salvo), preenche server-side
 * sem o valor passar pelo modelo/chat e confirma se saiu do login.
 * Plataforma que proíbe automatizar sessão logada: nunca preenche.
 */
import { findBotSiteLoginForUse } from "@/lib/bots/botVault";
import { hasActiveBotMandateForBot } from "@/lib/bots/botMandate";
import { ASSISTED_LOGIN_CAPABILITY } from "@/lib/bots/botMandateView";
import { decideAssistedLogin, classifyDomLogin } from "@/lib/computer/loginDetect";
import { isLoginScreen } from "@/lib/computer/urlGuard";
import type { ComputerSession } from "@/lib/computer/provider";

export type AssistedLoginOutcome =
  | { status: "logged_in"; pageUrl: string | null; detail: string }
  | { status: "still_login"; pageUrl: string | null; detail: string }
  | { status: "ask_card" | "manual_only" | "email_code" | "no_bot"; pageUrl: string; detail: string };

export async function attemptAssistedLogin(opts: {
  userId: string;
  botId: string | null;
  session: ComputerSession;
  pageUrl: string;
  consentNow?: boolean;
}): Promise<AssistedLoginOutcome> {
  if (!opts.botId) {
    return { status: "no_bot", pageUrl: opts.pageUrl, detail: "sem bot da conversa — card seguro pede o bot do cofre" };
  }
  const login = await findBotSiteLoginForUse(opts.userId, opts.botId, opts.pageUrl).catch(() => null);
  const hasMandate = login
    ? await hasActiveBotMandateForBot(opts.userId, opts.botId, ASSISTED_LOGIN_CAPABILITY).catch(() => false)
    : false;
  const decision = decideAssistedLogin({
    pageUrl: opts.pageUrl,
    hasVaultLogin: Boolean(login),
    method: login?.method ?? null,
    hasMandate,
    consentNow: opts.consentNow,
  });
  if (decision.action !== "fill" || !login?.password || !opts.session.fillLoginForm) {
    const status = decision.action === "fill" ? "ask_card" : decision.action;
    return {
      status,
      pageUrl: opts.pageUrl,
      detail: decision.action === "fill"
        ? "preenchimento indisponível nesta sessão — card seguro/login manual"
        : decision.reason,
    };
  }
  const filled = await opts.session.fillLoginForm(login.username, login.password).catch(() => null);
  if (!filled?.filled) {
    return { status: "still_login", pageUrl: opts.pageUrl, detail: "não achei o formulário de login para preencher — card seguro/login manual" };
  }
  const info = opts.session.refreshPageInfo ? await opts.session.refreshPageInfo().catch(() => null) : null;
  const dom = opts.session.detectLoginDom ? await opts.session.detectLoginDom().catch(() => null) : null;
  const still = isLoginScreen(info?.pageUrl ?? opts.pageUrl, info?.pageTitle) ||
    (dom ? classifyDomLogin(dom) : false);
  return still
    ? { status: "still_login", pageUrl: info?.pageUrl ?? opts.pageUrl, detail: "preenchi com o cofre, mas a tela de login continua (senha recusada, captcha ou código?) — intervenção humana" }
    : { status: "logged_in", pageUrl: info?.pageUrl ?? opts.pageUrl, detail: `login feito com o cofre (${decision.reason}); sessão autenticada viva no navegador` };
}
