"use client";

import { useEffect, useRef, useState } from "react";
import { animatedCountValue } from "@/lib/chat/animatedCount";

/**
 * Número rolando do chat: quando a contagem muda, o valor exibido
 * rola até o novo em ~450ms. Interrompível (nova mudança parte do
 * valor exibido) e respeita prefers-reduced-motion.
 */
export function AnimatedCount({ value }: { value: number }) {
  const [shown, setShown] = useState(value);
  const shownRef = useRef(value);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const from = shownRef.current;
    if (from === value) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      shownRef.current = value;
      setShown(value);
      return;
    }
    const start = performance.now();
    const tick = (now: number) => {
      const next = animatedCountValue(from, value, (now - start) / 450);
      shownRef.current = next;
      setShown(next);
      if (next !== value) rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [value]);

  return <span className="tabular-nums">{shown}</span>;
}
