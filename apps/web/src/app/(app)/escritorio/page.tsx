"use client";
/**
 * Escritório Digital (/escritorio).
 *
 * Visão geral da equipe digital: estado operacional real de cada bot
 * (derivado de missões, inbox, relatórios e sessões), indicadores de
 * colaboração/delegação e acesso às salas individuais.
 * Nenhum estado aqui é decorativo: tudo vem de /api/escritorio (dados persistidos).
 */
import { Header } from "@/components/Header";
import { OfficeFloor } from "@/components/office/OfficeFloor";

export default function EscritorioPage() {
  return (
    <main className="min-h-screen bg-[var(--base)] pb-24 md:pb-8">
      <Header />
      <div className="mx-auto w-full max-w-6xl px-4 py-6">
        <div className="mb-6">
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
            Escritório Digital
          </h1>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            Sua equipe digital de profissionais coordenada pelo Nix. Entre na sala de um bot para
            conversar, acompanhar o computador dele e acompanhar as missões em andamento.
          </p>
        </div>
        <OfficeFloor />
      </div>
    </main>
  );
}
