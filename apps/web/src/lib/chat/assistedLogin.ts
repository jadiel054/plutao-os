/**
 * F6 — login assistido completo (servidor).
 * A decisão manual/mandato/consentimento usa PEEK do cofre (metadados
 * mascarados, sem decifrar e sem marcar uso). Só o caminho "fill"
 * decifra, no servidor, sem o valor passar pelo modelo/chat, e
 * confirma se saiu do login. Plataforma que proíbe automatizar sessão
 * logada: nunca preenche nem consulta o cofre. Várias contas no mesmo
 * site sem escolha explícita: pergunta, nunca pega a mais recente.
 */
import {
  findBotSiteLoginForUse,
  peekBotSiteLogins,
  siteLoginAccountHash,
} from "@/lib/bots/botVault";
import { assistedLoginMandateCovers } from "@/lib/bots/botMandate";
import {
  decideAssistedLogin,
  isAutomatedLoginForbiddenHost,
} from "@/lib/computer/loginDetect";
import { verifyLoggedIn } from "./verifyLoggedIn";
import type { ComputerSession } from "@/lib/computer/provider";

export type AssistedLoginOutcome =
  | { status: "logged_in"; pageUrl: string | null; detail: string }
  | { status: "still_login"; pageUrl: string | null; detail: string }
  | {
      status: "ask_card" | "manual_only" | "email_code" | "no_bot" | "choose_account";
      pageUrl: string;
      detail: string;
    };

export async function attemptAssistedLogin(opts: {
  userId: string;
  botId: string | null;
  session: ComputerSession;
  pageUrl: string;
  consentNow?: boolean;
  /** Conta escolhida explicitamente (card seguro); sem ela, várias contas perguntam. */
  credentialId?: string | null;
  username?: string | null;
}): Promise<AssistedLoginOutcome> {
  // Manual_only decide ANTES de bot/cofre: nada é consultado nem decifrado.
  if (isAutomatedLoginForbiddenHost(opts.pageUrl)) {
    return {
      status: "manual_only",
      pageUrl: opts.pageUrl,
      detail: "plataforma proíbe automatizar a sessão logada — login manual direto no navegador, sem guardar",
    };
  }
  if (!opts.botId) {
    return { status: "no_bot", pageUrl: opts.pageUrl, detail: "escolha no card qual bot guarda o login" };
  }
  const peeks = await peekBotSiteLogins(opts.userId, opts.botId, opts.pageUrl).catch(() => []);
  const selected = opts.credentialId
    ? peeks.find((p) => p.id === opts.credentialId) ?? null
    : opts.username
      ? peeks.find((p) => p.accountHash === siteLoginAccountHash(opts.username!)) ?? null
      : peeks.length === 1
        ? peeks[0]!
        : null;
  if (peeks.length > 1 && !opts.credentialId && !opts.username) {
    const accounts = peeks
      .map((p) => p.usernameMasked ?? p.label)
      .join(", ");
    return {
      status: "choose_account",
      pageUrl: opts.pageUrl,
      detail: `há ${peeks.length} contas guardadas para este site (${accounts}) — escolha qual usar no card seguro; nenhuma foi usada`,
    };
  }
  // PR-4: mandato só vale dentro do escopo concedido (origem+conta
  // exatas). Mandato genérico de outro site/conta não autoriza nada.
  const hasMandate = selected
    ? await assistedLoginMandateCovers({
        userId: opts.userId,
        botId: opts.botId,
        pageUrl: opts.pageUrl,
        credentialId: selected.id,
        accountHash: selected.accountHash,
      }).catch(() => false)
    : false;
  const decision = decideAssistedLogin({
    pageUrl: opts.pageUrl,
    hasVaultLogin: peeks.length > 0,
    method: selected?.method ?? null,
    hasMandate,
    consentNow: opts.consentNow,
  });
  if (decision.action === "email_code" && opts.consentNow && selected && opts.session.fillEmailForm) {
    // PR-4: email/código não é beco — com o sim do card, preenche o
    // email guardado e submete para disparar o código; o código em si
    // nunca é guardado nem digitado pelo agente (humano digita).
    const login = await findBotSiteLoginForUse(
      opts.userId, opts.botId, opts.pageUrl,
      opts.username ?? null, opts.credentialId ?? selected.id
    ).catch(() => null);
    if (login?.username) {
      const filled = await opts.session.fillEmailForm(login.username).catch(() => null);
      if (filled?.filled) {
        return {
          status: "email_code",
          pageUrl: opts.pageUrl,
          detail: "preenchi seu email e pedi o código — confira sua caixa de entrada, assuma o navegador e digite o código; depois devolva o controle que eu continuo",
        };
      }
    }
  }
  if (decision.action !== "fill") {
    return { status: decision.action, pageUrl: opts.pageUrl, detail: decision.reason };
  }
  // Só agora decifra — decisão de preencher já tomada.
  const login = await findBotSiteLoginForUse(
    opts.userId,
    opts.botId,
    opts.pageUrl,
    opts.username ?? null,
    opts.credentialId ?? selected?.id ?? null
  ).catch(() => null);
  if (!login?.password || !opts.session.fillLoginForm) {
    return {
      status: "ask_card",
      pageUrl: opts.pageUrl,
      detail: "preenchimento indisponível nesta sessão — card seguro/login manual",
    };
  }
  const filled = await opts.session.fillLoginForm(login.username, login.password).catch(() => null);
  if (!filled?.filled || !filled.submitted) {
    return { status: "still_login", pageUrl: opts.pageUrl, detail: "não achei o formulário de login para preencher e enviar — card seguro/login manual" };
  }
  // PR-4: verificação fail-closed — leitura inconclusiva não vira sucesso.
  const verification = await verifyLoggedIn(opts.session, opts.pageUrl);
  return verification.verified
    ? { status: "logged_in", pageUrl: verification.pageUrl, detail: `login feito com o cofre (${decision.reason}); sessão autenticada viva no navegador` }
    : {
        status: "still_login",
        pageUrl: verification.pageUrl ?? opts.pageUrl,
        detail:
          verification.reason === "unreadable"
            ? "preenchi com o cofre, mas não consegui confirmar a saída da tela de login — a espera continua aberta"
            : "preenchi com o cofre, mas a tela de login continua (senha recusada, captcha ou código?) — intervenção humana",
      };
}
