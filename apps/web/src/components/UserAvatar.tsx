"use client";

import { useEffect, useState } from "react";
import { userInitial, type UserIdentity } from "@/lib/auth/identity";

/**
 * Foto do usuário onde hoje aparece a letra (topo, menu, gaveta, chat).
 * Foto quando existe; letra inicial do nome/email só como fallback —
 * inclusive se a imagem falhar ao carregar.
 */
export function UserAvatar({
  identity,
  size = 28,
  className = "",
}: {
  identity: UserIdentity;
  size?: number;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  // Foto nova não herda a falha da anterior (senão trocar a foto não
  // atualizava a tela quando a URL antiga tinha falhado).
  useEffect(() => {
    setFailed(false);
  }, [identity.avatarUrl]);
  const showPhoto = Boolean(identity.avatarUrl) && !failed;
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--selo)] font-bold text-[var(--base)] ${className}`}
      style={{ width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.42)) }}
      aria-hidden
    >
      {showPhoto ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={identity.avatarUrl ?? undefined}
          alt=""
          className="h-full w-full object-cover"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        userInitial(identity)
      )}
    </span>
  );
}
