/**
 * Parte social da mensagem: saudação e "como você está?".
 *
 * Caso 2026-12-15: "Olá pluto, boa madrugada meu querido.. como você
 * está? Troque meu avatar por favor." — a saudação foi ignorada e só o
 * comando foi (mal) tratado. Pedido com saudação não é só comando: a
 * resposta responde à pessoa junto com a ação, no mesmo clima.
 *
 * P3 (2026-12-17): a prova pós-P1 ignorou "Como você tá? Dormiu bem?" —
 * "tá" não casava com "está" e sono não era detectado. Agora os dois
 * entram, e o prefixo responde com o limite honesto (não dorme) em vez
 * de fingir que dormiu.
 */

function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export type SocialGreeting = {
  /** "boa madrugada" | "bom dia" | "boa tarde" | "boa noite" | null */
  period: string | null;
  asksHow: boolean;
  /** "dormiu bem?" e afins — responder sem fingir que dorme. */
  asksSlept: boolean;
};

const PERIOD_RE = /\b(boa madrugada|bom dia|boa tarde|boa noite)\b/;
const HELLO_RE = /^(ola|oi|opa|e ai|eae|hey|alo)\b/;
const HOW_RE =
  /\b(como voce esta|como voce ta|como vc esta|como vc ta|como esta|como ta|como vai|tudo bem|tudo certo|como andam as coisas)\b/;
const SLEPT_RE = /\b(dormiu bem|dormiu|acordou bem|descansou)\b/;

export function detectSocialGreeting(message: string): SocialGreeting | null {
  if (typeof message !== "string" || !message.trim()) return null;
  const text = normalize(message);
  // Saudação só conta no começo da mensagem (primeiros ~80 caracteres):
  // "boa noite" no meio de um texto longo não é abertura social.
  const opening = text.slice(0, 80);
  const period = opening.match(PERIOD_RE)?.[1] ?? null;
  const hello = HELLO_RE.test(opening);
  const asksHow = HOW_RE.test(text.slice(0, 160));
  const asksSlept = SLEPT_RE.test(text.slice(0, 160));
  if (!period && !hello && !asksHow && !asksSlept) return null;
  return { period, asksHow, asksSlept };
}

/**
 * Prefixo social da resposta, ou "" quando não há saudação.
 * Ecoa o período que a pessoa usou; responde ao "como você está?".
 */
export function greetingReplyPrefix(message: string): string {
  const greeting = detectSocialGreeting(message);
  if (!greeting) return "";
  const hello = greeting.period
    ? greeting.period.charAt(0).toUpperCase() + greeting.period.slice(1) + "!"
    : "Olá!";
  if (greeting.asksSlept) {
    return `${hello} Eu não durmo, então cheguei inteiro — e você, dormiu bem? `;
  }
  if (greeting.asksHow) {
    return `${hello} Estou bem, obrigado por perguntar — e você, como está? `;
  }
  return `${hello} `;
}
