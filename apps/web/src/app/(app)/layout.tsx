import type { ReactNode } from "react";
import { NixVoiceAssist } from "@/components/chat/NixVoiceAssist";
import { AppearanceApplier } from "@/components/AppearanceApplier";
import { AppSidebar } from "@/components/shell/AppSidebar";
import { CommandPalette } from "@/components/shell/CommandPalette";
import { NativeShell } from "@/components/shell/NativeShell";

/**
 * Layout do grupo (app): shell persistente com sidebar, command palette e
 * assistência por voz. Cada página mantém seu Header contextual e a MobileNav,
 * evitando duplicação de navegação no topo.
 */
export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <div className="app-shell orbital-bg min-h-dvh">
      <AppSidebar />
      <div className="app-content">{children}</div>
      <CommandPalette />
      <AppearanceApplier />
      <NixVoiceAssist />
      <NativeShell />
    </div>
  );
}
