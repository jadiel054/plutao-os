/**
 * Helpers HTTP das rotas da fila/stop (Fatia E): auth, corpo e erro
 * nomeado em pt-BR. Resposta nunca carrega termo interno nem detalhe
 * de exceção; log só com código/nome do erro (sem texto do usuário,
 * sem segredo).
 */
import { NextResponse } from "next/server";
import { getAuthOrGuestUser } from "@/lib/auth/session";
import { ServerQueueError } from "@/lib/chat/serverQueueServer";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export async function requireQueueUser(): Promise<
  { id: string } | NextResponse
> {
  const user = await getAuthOrGuestUser().catch(() => null);
  if (!user) {
    return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  }
  return { id: user.id };
}

export async function readJsonBody(
  req: Request
): Promise<Record<string, unknown> | null> {
  const body = await req.json().catch(() => null);
  return body && typeof body === "object" && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : null;
}

export function invalidBody(): NextResponse {
  return NextResponse.json(
    { error: "Pedido inválido — confira os dados e tente de novo.", code: "pedido_invalido" },
    { status: 400 }
  );
}

export function queueErrorResponse(err: unknown, routeTag: string): NextResponse {
  if (err instanceof ServerQueueError) {
    return NextResponse.json(
      { error: err.message, code: err.code },
      { status: err.httpStatus }
    );
  }
  const code =
    err && typeof err === "object" && "code" in err
      ? String((err as { code?: unknown }).code ?? "")
      : "";
  console.error(`[${routeTag}]`, err instanceof Error ? err.name : "erro", code);
  return NextResponse.json(
    {
      error: "Não consegui completar isso agora — tente de novo em instantes.",
      code: "erro_interno",
    },
    { status: 500 }
  );
}
