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
