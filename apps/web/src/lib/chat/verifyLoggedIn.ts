/**
 * Verificação pós-login fail-closed (PR-4): só declara logado com
 * leitura real da página fora da tela de login. Leitura que falha ou
 * inconclusiva = NÃO verificado (gate continua pendente), nunca
 * sucesso por ausência de sinal.
 */
import { classifyDomLogin } from "@/lib/computer/loginDetect";
import { isLoginScreen } from "@/lib/computer/urlGuard";
import type { ComputerSession } from "@/lib/computer/provider";

export type LoginVerification =
  | { verified: true; pageUrl: string | null }
  | { verified: false; pageUrl: string | null; reason: "still_login" | "unreadable" };

export async function verifyLoggedIn(
  session: ComputerSession,
  fallbackUrl: string,
  opts: { attempts?: number; delayMs?: number } = {}
): Promise<LoginVerification> {
  const attempts = opts.attempts ?? 3;
  const delayMs = opts.delayMs ?? 700;
  let lastUrl: string | null = fallbackUrl;
  let sawReadable = false;
  for (let i = 0; i < attempts; i++) {
    if (i > 0 && delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    const info = session.refreshPageInfo
      ? await session.refreshPageInfo().catch(() => null)
      : null;
    const dom = session.detectLoginDom
      ? await session.detectLoginDom().catch(() => null)
      : null;
    if (!info && !dom) continue;
    sawReadable = true;
    lastUrl = info?.pageUrl ?? lastUrl;
    const still =
      isLoginScreen(info?.pageUrl ?? fallbackUrl, info?.pageTitle) ||
      (dom ? classifyDomLogin(dom) : false);
    if (!still) return { verified: true, pageUrl: lastUrl };
  }
  return {
    verified: false,
    pageUrl: lastUrl,
    reason: sawReadable ? "still_login" : "unreadable",
  };
}
