import { AuthError, requireUser } from "@/lib/auth/session";
import {
  StoreChatModelUnavailableError,
  getStoreChatState,
  sendStoreChatMessage,
} from "@/lib/bots/storeChat";
import { newRuntimeErrorReference, safeJsonResponse } from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SCOPE = "api/bots/store/chat";
const MAX_MESSAGE_CHARS = 2000;

/**
 * GET/POST /api/bots/store/chat — chat com o Bot Loja no espaço dele
 * (F2, parte B). Mesmo padrão das rotas store: `requireUser`, toda saída
 * JSON tipado (`ok`/`code`/`message`/`retryable`/`reference`).
 *
 * GET: `{ ok, bot, messages, cards }` — histórico (últimas 50, asc, com
 * reações do bot) + cards de trabalho das rodadas recentes (eventos de
 * atividade agrupados; sem tabela de atividade → `cards: []`).
 *
 * POST `{ message }` (1–2000 chars): grava a mensagem do Jadiel com a
 * reação do bot, chama o modelo 20B com o estado real das rodadas e
 * devolve `{ ok, userMessage, reply, reaction }`. Modelo indisponível →
 * 502 `STORE_CHAT_MODEL_UNAVAILABLE` com `userMessage`/`reaction` no
 * corpo (a mensagem dele ficou gravada; nada de resposta inventada).
 * Sem ações de escrita pelo chat nesta fatia.
 */

function unauthorized(reference: string) {
  return safeJsonResponse(
    {
      ok: false,
      code: "UNAUTHORIZED",
      message: "Faça login para conversar com o Bot Loja.",
      retryable: false,
      reference,
    },
    401
  );
}

export async function GET() {
  const reference = newRuntimeErrorReference("r");
  try {
    const user = await requireUser();
    const state = await getStoreChatState(user.id);
    return safeJsonResponse(
      {
        ok: true,
        reference,
        bot: state.bot,
        conversationId: state.conversationId,
        messages: state.messages,
        cards: state.cards,
      },
      200
    );
  } catch (error) {
    if (error instanceof AuthError) return unauthorized(reference);
    console.warn(
      `[GET ${SCOPE}] leitura do chat falhou:`,
      error instanceof Error ? error.message : "unknown"
    );
    return safeJsonResponse(
      {
        ok: false,
        code: "STORE_CHAT_UNAVAILABLE",
        message: "Não foi possível abrir o chat do Bot Loja.",
        retryable: true,
        reference,
      },
      500
    );
  }
}

export async function POST(req: Request) {
  const reference = newRuntimeErrorReference("r");
  try {
    const user = await requireUser();
    const body = (await req.json().catch(() => null)) as { message?: unknown } | null;
    const message = typeof body?.message === "string" ? body.message.trim() : "";
    if (!message || message.length > MAX_MESSAGE_CHARS) {
      return safeJsonResponse(
        {
          ok: false,
          code: "STORE_CHAT_INVALID_MESSAGE",
          message: `Escreva uma mensagem de 1 a ${MAX_MESSAGE_CHARS} caracteres.`,
          retryable: false,
          reference,
        },
        400
      );
    }

    const { userMessage, reply, reaction } = await sendStoreChatMessage(user.id, message);
    return safeJsonResponse({ ok: true, reference, userMessage, reply, reaction }, 200);
  } catch (error) {
    if (error instanceof AuthError) return unauthorized(reference);
    if (error instanceof StoreChatModelUnavailableError) {
      console.warn(`[POST ${SCOPE}] modelo indisponível:`, error.message);
      return safeJsonResponse(
        {
          ok: false,
          code: "STORE_CHAT_MODEL_UNAVAILABLE",
          message:
            "O Bot Loja não conseguiu responder agora (modelo indisponível). Sua mensagem ficou gravada — tente de novo em instantes.",
          retryable: true,
          reference,
          userMessage: error.userMessage,
          reaction: error.reaction,
        },
        502
      );
    }
    console.warn(
      `[POST ${SCOPE}] envio falhou:`,
      error instanceof Error ? error.message : "unknown"
    );
    return safeJsonResponse(
      {
        ok: false,
        code: "STORE_CHAT_UNAVAILABLE",
        message: "Não foi possível falar com o Bot Loja agora.",
        retryable: true,
        reference,
      },
      500
    );
  }
}
