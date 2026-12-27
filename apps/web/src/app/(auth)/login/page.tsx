"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { AuthExperience } from "@/components/auth/AuthExperience";

function safeNextPath(raw: string | null): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//")) return "/chat";
  return raw;
}

function LoginContent() {
  const searchParams = useSearchParams();
  return (
    <AuthExperience
      initialMode="enter"
      nextPath={safeNextPath(searchParams.get("next"))}
      initialError={searchParams.get("error")}
    />
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="plutao-auth-art min-h-dvh flex items-center justify-center text-[var(--text-muted)]">
          Carregando…
        </div>
      }
    >
      <LoginContent />
    </Suspense>
  );
}
