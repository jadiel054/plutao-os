import type { ReactNode } from "react";
import { NixVoiceAssist } from "@/components/chat/NixVoiceAssist";
import { NixLiveControl } from "@/components/chat/NixLiveControl";
import { LiveVoiceStage } from "@/components/chat/LiveVoiceStage";
import { NixVoiceOrb } from "@/components/chat/NixVoiceOrb";
import { AppearanceApplier } from "@/components/AppearanceApplier";
import { MobileNav } from "@/components/MobileNav";
import { GlobalSearch } from "@/components/GlobalSearch";
import { PageTransition } from "@/components/PageTransition";
import { ScrollToTop } from "@/components/ui/micro";
import { GlobalPendingConfirmations } from "@/components/GlobalPendingConfirmations";

/**
 * Layout do grupo (app): voz global em TODAS as páginas autenticadas.
 *
 * A orbe (NixVoiceOrb) é a ÚNICA experiência flutuante de voz — um controle
 * circular que substitui botões retangulares repetidos. NixLiveControl e
 * NixVoiceAssist rodam "embedded": executam as sessões reais (WebRTC Live e
 * Web Speech) sem UI própria e são comandados pela orbe. O núcleo agêntico
 * compartilha o contexto da página atual. Componentes não renderizam em
 * navegadores sem suporte. AppearanceApplier aplica tema/densidade/idioma.
 */
export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <PageTransition>{children}</PageTransition>
      <AppearanceApplier />
      <NixVoiceAssist variant="embedded" />
      <NixLiveControl variant="embedded" />
      <LiveVoiceStage />
      <MobileNav />
      <GlobalSearch />
      <NixVoiceOrb />
      <ScrollToTop />
      <GlobalPendingConfirmations />
    </>
  );
}
