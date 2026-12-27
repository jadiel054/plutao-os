import { reportServerError } from "@/lib/observability/errorReporter";

/**
 * Captura erro de servidor não tratado (render RSC, route handler, action)
 * que antes só virava linha solta no log: agora entra no reporter
 * estruturado com scrub e alerta opcional. Sem serviço pago.
 */
export async function onRequestError(
  error: unknown,
  request: { path?: string; method?: string },
  context: { routerKind?: string; routePath?: string; routeType?: string },
) {
  reportServerError("http.onRequestError", error, {
    context: {
      path: request.path ?? null,
      method: request.method ?? null,
      routerKind: context.routerKind ?? null,
      routePath: context.routePath ?? null,
      routeType: context.routeType ?? null,
    },
  });
}
