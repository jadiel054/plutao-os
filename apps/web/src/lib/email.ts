/**
 * Envio de e-mail transacional.
 *
 * Provedor atual: Resend (`RESEND_API_KEY`). O helper nunca registra o corpo da
 * mensagem, o destinatário, códigos ou senhas em log — apenas o motivo
 * sanitizado da falha.
 */

export type TransactionalEmail = {
  to: string;
  subject: string;
  html: string;
  text?: string;
};

export type SendEmailResult =
  | { delivered: true; provider: "resend" }
  | {
      delivered: false;
      provider: "resend" | "none";
      reason: "not_configured" | "provider_error" | "network_error";
    };

const RESEND_ENDPOINT = "https://api.resend.com/emails";
const FROM_ADDRESS = "Plutão <no-reply@plutao.ai>";

export function isEmailDeliveryConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY);
}

export async function sendTransactionalEmail(
  email: TransactionalEmail
): Promise<SendEmailResult> {
  const apiKey = process.env.RESEND_API_KEY;

  if (!apiKey) {
    // Erro sanitizado: sem destinatário, sem conteúdo e sem código.
    console.error(
      "[email] RESEND_API_KEY ausente: e-mail transacional não enviado (provedor não configurado)."
    );
    return { delivered: false, provider: "none", reason: "not_configured" };
  }

  try {
    const res = await fetch(RESEND_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: FROM_ADDRESS,
        to: [email.to],
        subject: email.subject,
        html: email.html,
        ...(email.text ? { text: email.text } : {}),
      }),
    });

    if (!res.ok) {
      // Nunca ecoar o corpo da resposta do provedor: pode conter dados da mensagem.
      console.error(
        `[email] Provedor recusou o envio (status ${res.status}); detalhes omitidos.`
      );
      return { delivered: false, provider: "resend", reason: "provider_error" };
    }

    return { delivered: true, provider: "resend" };
  } catch {
    console.error("[email] Falha de rede ao contatar o provedor de e-mail.");
    return { delivered: false, provider: "resend", reason: "network_error" };
  }
}
