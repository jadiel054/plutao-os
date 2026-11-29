import type { NextRequest } from "next/server";

/**
 * IP usado apenas como chave de rate limit (nunca exibido nem persistido em
 * claro). Em produção a plataforma injeta `x-forwarded-for`; o fallback
 * "unknown" agrupa requisições sem cabeçalho confiável.
 */
export function getClientIp(req: NextRequest): string {
  const forwarded = req.headers.get("x-forwarded-for");
  const first = forwarded?.split(",")[0]?.trim();
  if (first) return first;

  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;

  return "unknown";
}
