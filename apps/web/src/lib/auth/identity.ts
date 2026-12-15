/**
 * Identidade do usuário — uma verdade só em todas as telas.
 *
 * Nome real quando existe; senão a parte local do e-mail (nunca "Usuário"
 * genérico nem letra "U" quando há e-mail). A letra inicial deriva do
 * nome exibido, então topo, menu, gaveta e chat mostram a mesma pessoa.
 */

export type UserIdentity = {
  name?: string | null;
  email?: string | null;
  avatarUrl?: string | null;
};

export function userDisplayName(identity: UserIdentity): string {
  const name = identity.name?.trim();
  if (name) return name;
  const email = identity.email?.trim();
  if (email) {
    const local = email.split("@")[0]?.trim();
    if (local) return local;
    return email;
  }
  return "Conta Plutão";
}

export function userInitial(identity: UserIdentity): string {
  const display = userDisplayName(identity);
  const letter = display.replace(/^[^A-Za-zÀ-ÖØ-öø-ÿ0-9]+/, "").charAt(0);
  return (letter || "P").toUpperCase();
}

/**
 * Evento de identidade atualizada (foto/nome trocados no perfil).
 * Topo, menu e gaveta escutam e atualizam na hora, sem recarregar a
 * página — antes cada um buscava /api/auth/me uma vez e ficava com a
 * foto velha até o próximo carregamento.
 */
export const USER_IDENTITY_EVENT = "plutao:user-identity";

export type UserIdentityChange = {
  name: string | null;
  avatarUrl: string | null;
};

export function announceUserIdentity(change: UserIdentityChange): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(USER_IDENTITY_EVENT, { detail: change }));
}
