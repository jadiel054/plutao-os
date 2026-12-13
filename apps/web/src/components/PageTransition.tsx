"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/**
 * Transição de página com noção de origem (fatia 1): o conteúdo entra de
 * baixo para cima, como quem veio da barra inferior. Respeita
 * prefers-reduced-motion via CSS (.plutao-page-in).
 */
export function PageTransition({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  return (
    <div key={pathname} className="plutao-page-in">
      {children}
    </div>
  );
}
