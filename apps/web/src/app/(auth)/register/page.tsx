import { redirect } from "next/navigation";

/** Acesso só por allowlist: não há cadastro público. */
export default function RegisterPage() {
  redirect("/login");
}
