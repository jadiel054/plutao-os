/**
 * Último método de acesso usado neste aparelho — alimenta a etiqueta
 * "Último acesso" da home/login. Só o método é guardado, nunca e-mail
 * ou qualquer credencial.
 */

export type LastAccessMethod = "google" | "github" | "email" | "code" | "guest";

export const LAST_ACCESS_STORAGE_KEY = "plutao:last-access-method";

const METHODS: readonly LastAccessMethod[] = ["google", "github", "email", "code", "guest"];

export function parseLastAccessMethod(raw: string | null | undefined): LastAccessMethod | null {
  if (!raw) return null;
  return (METHODS as readonly string[]).includes(raw) ? (raw as LastAccessMethod) : null;
}

export function readLastAccessMethod(): LastAccessMethod | null {
  try {
    return parseLastAccessMethod(window.localStorage.getItem(LAST_ACCESS_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function rememberLastAccessMethod(method: LastAccessMethod): void {
  try {
    window.localStorage.setItem(LAST_ACCESS_STORAGE_KEY, method);
  } catch {
    // Armazenamento indisponível: a etiqueta só não aparece.
  }
}
