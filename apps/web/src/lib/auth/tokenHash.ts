import { createHash } from "node:crypto";

/**
 * Tokens opacos (sessão, guest, magic link) nunca são persistidos em
 * claro: a coluna `token` existente guarda `sha256:<hex>` do token, sem
 * migration. Um vazamento do banco não entrega credencial utilizável —
 * o token em claro só existe no cookie/link do cliente.
 *
 * Compatibilidade: linhas antigas guardam o token em claro. A leitura
 * tenta o hash primeiro e o valor legado depois; quem lê uma linha
 * legada de sessão/guest a migra para hash no uso (upgrade oportunista),
 * sem deslogar ninguém. Magic links legados expiram em 15 min.
 */
export type StoredTokenKind = "session" | "guest" | "magic-link";

export function hashStoredToken(kind: StoredTokenKind, token: string): string {
  const digest = createHash("sha256")
    .update(`plutao-${kind}-token:${token}`, "utf8")
    .digest("hex");
  return `sha256:${digest}`;
}

/** Valores aceitos na coluna, em ordem: hash atual, depois legado em claro. */
export function storedTokenLookupValues(
  kind: StoredTokenKind,
  token: string
): [string, string] {
  return [hashStoredToken(kind, token), token];
}

export function isHashedStoredToken(value: string): boolean {
  return /^sha256:[a-f0-9]{64}$/.test(value);
}
