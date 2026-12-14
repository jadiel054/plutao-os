"use client";

/**
 * NixVoiceAssist — assistência por voz livre durante o uso do sistema.
 *
 * Web Speech API (pt-BR) → POST /api/agentic/assist (núcleo agêntico) →
 * execução autorizada de interações na própria página (InteractionExecutor
 * do cliente, sem coordenadas) + resposta falada. Compartilha o contexto da
 * página; não é uma experiência de voz isolada. Controles SENSÍVEIS exigem
 * confirmação falada explícita (confirmo/cancela). Recusa em navegadores sem
 * suporte (componente não renderiza). Páginas não registradas NUNCA são
 * assumidas como Chat. Sucesso só é anunciado APÓS verificação real do
 * estado: novo snapshot do DOM comparado às expectativas da própria ação
 * (resposta HTTP ou texto do servidor NÃO é evidência de sucesso).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { classifyPostActionVerification, findControl, verifyInteractionExpectations, type InteractionStep, type StateExpectation } from "@/lib/agentic/ui-perception";
import { pageIdForRoute } from "@/lib/agentic/voice-assist";
import { speakText } from "@/lib/voice/engine";
import { loadVoicePrefs } from "@/lib/voice/prefs";

type AssistResponse = {
  command?: { intent: string };
  response?: {
    reply?: string;
    intent?: string;
    navigateTo?: string;
    interaction?: { pageId: string; steps: InteractionStep[] };
  };
};

const CONFIRM_WORDS = ["confirmo", "confirma", "sim", "pode"];
const CANCEL_WORDS = ["cancela", "cancelar", "não", "nao", "desiste"];

type StepOutcome = {
  ok: boolean;
  observed?: string;
  error?: string;
  /** Expectativas geradas pela PRÓPRIA ação — base da verificação vinculada. */
  expectations?: StateExpectation[];
};

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, text: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) setter.call(el, text);
  else el.value = text;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

function findByTestId(testId: string): HTMLElement | null {
  return document.querySelector('[data-testid="' + testId + '"]');
}

export type NixVoiceAssistVariant = "floating" | "embedded";

export function NixVoiceAssist({
  variant = "floating",
}: {
  variant?: NixVoiceAssistVariant;
} = {}) {
  const embedded = variant === "embedded";
  const router = useRouter();
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [lastReply, setLastReply] = useState<string | null>(null);
  const recognitionRef = useRef<{ start: () => void; stop: () => void } | null>(null);
  const pendingRef = useRef<{ pageId: string; steps: InteractionStep[] } | null>(null);
  const liveActiveRef = useRef(false);

  const pageId = useCallback(
    () => pageIdForRoute(window.location.pathname),
    []
  );

  const snapshotState = useCallback(() => {
    const controls: Array<{ id: string; state?: string | boolean | number }> = [];
    document.querySelectorAll<HTMLElement>("[data-testid]").forEach((el) => {
      const id = el.getAttribute("data-testid");
      if (!id) return;
      if (el instanceof HTMLInputElement && el.type === "checkbox") controls.push({ id, state: el.checked });
      else if (el instanceof HTMLInputElement && el.type === "text") controls.push({ id, state: el.value });
      else if (el instanceof HTMLSelectElement) controls.push({ id, state: el.value });
    });
    return {
      pageId: pageId(),
      visibleText: (document.body.innerText ?? "").slice(0, 2000),
      controls,
    };
  }, [pageId]);

  const speak = useCallback((text: string) => {
    if (liveActiveRef.current) {
      window.dispatchEvent(new CustomEvent("plutao:nix-live-feedback", { detail: { text } }));
      return;
    }
    // Mesmo engine de voz do sistema: pack on-device ativo (Piper
    // pt-BR) fala; sem pack, voz do aparelho com resume() anti-mudo.
    void loadVoicePrefs()
      .then((prefs) => speakText(text, prefs))
      .catch(() => undefined);
  }, []);

  const executeSteps = useCallback(
    async (page: string, steps: InteractionStep[]): Promise<StepOutcome> => {
      const expectations: StateExpectation[] = [];
      for (const step of steps) {
        const action = step.action;
        if (action.type === "navigate") {
          router.push(action.route);
          continue;
        }
        const control = findControl(page, action.control);
        if (!control?.testId) {
          return { ok: false, error: "controle sem seletor semântico: " + action.control };
        }
        const el = findByTestId(control.testId);
        if (!el) {
          return { ok: false, error: "controle não encontrado na página: " + action.control };
        }
        if (action.type === "click") {
          el.click();
        } else if (action.type === "toggle") {
          if (el instanceof HTMLInputElement && el.type === "checkbox") {
            if (el.checked !== action.to) el.click();
          } else {
            (el as HTMLElement).click();
          }
          expectations.push({ id: control.testId, expect: action.to });
        } else if (action.type === "type") {
          if (!action.text) {
            return { ok: false, error: "digitação recusada: texto vazio não é executado (o campo não seria limpo)" };
          }
          if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
            setInputValue(el, action.text);
          } else {
            return { ok: false, error: "controle não aceita digitação: " + action.control };
          }
          expectations.push({ id: control.testId, expect: action.text });
        } else if (action.type === "select") {
          if (!(el instanceof HTMLSelectElement)) {
            return { ok: false, error: "controle não é um select: " + action.control };
          }
          const option = [...el.options].find(
            (o) => o.value === action.value || o.text === action.value
          );
          if (!option) {
            return { ok: false, error: "opção inexistente no select (correspondência exata exigida): " + action.value };
          }
          el.value = option.value;
          el.dispatchEvent(new Event("change", { bubbles: true }));
          expectations.push({ id: control.testId, expect: option.value });
        } else {
          return { ok: false, error: "ação não suportada pelo executor do cliente" };
        }
      }
      // A verificação acontece em runInteraction com um NOVO snapshot:
      // evidência real do estado final, vinculada às expectativas da ação.
      return {
        ok: true,
        observed: "interação executada",
        expectations,
      };
    },
    [router]
  );

  const runInteraction = useCallback(
    async (interaction: { pageId: string; steps: InteractionStep[] }) => {
      const outcome = await executeSteps(interaction.pageId, interaction.steps);
      if (!outcome.ok && outcome.error) {
        setLastReply(outcome.error);
        speak(outcome.error);
        return;
      }
      // Verificação VINCULADA à ação original: novo snapshot do DOM (evidência
      // real do estado final) comparado às expectativas geradas pela ação. A
      // resposta do servidor NÃO é usada como prova de sucesso.
      const expectations = outcome.expectations ?? [];
      const check = verifyInteractionExpectations(expectations, snapshotState().controls);
      const verdict = classifyPostActionVerification(check, expectations.length > 0);
      let msg: string;
      if (verdict.verdict === "confirmed") {
        msg = "Interação concluída e confirmada.";
      } else if (verdict.verdict === "divergent") {
        msg = "Ação NÃO confirmada: " + verdict.detail + ".";
      } else {
        msg = "Ação NÃO confirmada: resultado não pôde ser verificado (" + verdict.detail + "). Verifique o estado antes de repetir.";
      }
      setLastReply(msg);
      speak(msg);
    },
    [executeSteps, speak, snapshotState]
  );

  const handleUtterance = useCallback(
    async (text: string) => {
      try {
        // Confirmação falada de controle sensível pendente.
        const pending = pendingRef.current;
        if (pending) {
          const t = text.toLowerCase().trim();
          if (CANCEL_WORDS.some((w) => t === w || t.startsWith(w))) {
            pendingRef.current = null;
            const msg = "Ação cancelada.";
            setLastReply(msg);
            speak(msg);
            return;
          }
          if (CONFIRM_WORDS.some((w) => t === w || t.startsWith(w))) {
            pendingRef.current = null;
            await runInteraction(pending);
            return;
          }
        }

        const res = await fetch("/api/agentic/assist", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, pageId: pageId(), pageState: snapshotState() }),
        });
        if (!res.ok) return;
        const data = (await res.json()) as AssistResponse;
        const reply = data.response?.reply ?? "";
        const intent = data.command?.intent;
        if (reply) {
          setLastReply(reply);
          speak(reply);
        }
        if (data.response?.navigateTo && intent === "navigate") {
          router.push(data.response.navigateTo);
          return;
        }
        const interaction = data.response?.interaction;
        if (interaction && interaction.steps.length > 0) {
          const sensitive = interaction.steps.some((s) => s.sensitive);
          if (sensitive) {
            // Guarda o plano e aguarda confirmação falada explícita.
            pendingRef.current = interaction;
            return;
          }
          await runInteraction(interaction);
        }
      } catch {
        /* rede/parse — não interrompe o uso */
      }
    },
    [pageId, router, runInteraction, snapshotState, speak]
  );

  useEffect(() => {
    const w = window as unknown as {
      webkitSpeechRecognition?: new () => unknown;
      SpeechRecognition?: new () => unknown;
    };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor) return;
    setSupported(true);
    const rec = new Ctor() as {
      lang: string;
      interimResults: boolean;
      continuous: boolean;
      onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
      onend: (() => void) | null;
      start: () => void;
      stop: () => void;
    };
    rec.lang = "pt-BR";
    rec.interimResults = false;
    rec.continuous = false;
    rec.onresult = (e) => {
      const transcript = e.results?.[0]?.[0]?.transcript ?? "";
      if (transcript.trim()) void handleUtterance(transcript.trim());
    };
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onLiveState = (event: Event) => {
      liveActiveRef.current = Boolean((event as CustomEvent<{ active?: boolean }>).detail?.active);
    };
    const onLiveTranscript = (event: Event) => {
      const text = (event as CustomEvent<{ text?: string }>).detail?.text?.trim();
      if (text) void handleUtterance(text);
    };
    window.addEventListener("plutao:nix-live-state", onLiveState);
    window.addEventListener("plutao:nix-live-transcript", onLiveTranscript);
    return () => {
      window.removeEventListener("plutao:nix-live-state", onLiveState);
      window.removeEventListener("plutao:nix-live-transcript", onLiveTranscript);
    };
  }, [handleUtterance]);

  // Variante embedded: sem UI própria — a orbe comanda a escuta por evento e
  // recebe o estado real por "plutao:nix-assist-state".
  useEffect(() => {
    if (!embedded) return;
    window.dispatchEvent(
      new CustomEvent("plutao:nix-assist-state", { detail: { listening } })
    );
  }, [embedded, listening]);

  useEffect(() => {
    if (!embedded) return;
    const onRequest = (event: Event) => {
      const action = (event as CustomEvent<{ action?: string }>).detail?.action;
      if (action !== "assist-toggle") return;
      if (!recognitionRef.current) return;
      if (listening) {
        recognitionRef.current.stop();
        setListening(false);
      } else {
        try {
          recognitionRef.current.start();
          setListening(true);
        } catch {
          /* já ativo */
        }
      }
    };
    window.addEventListener("plutao:nix-voice-orb-request", onRequest);
    return () => window.removeEventListener("plutao:nix-voice-orb-request", onRequest);
  }, [embedded, listening]);

  if (embedded) return null;
  if (!supported) return null;

  return (
    <div className="fixed bottom-4 right-4 z-50">
      <button
        type="button"
        data-testid="nix-voice-assist"
        aria-label={listening ? "Parar assistência por voz" : "Iniciar assistência por voz"}
        onClick={() => {
          if (listening) {
            recognitionRef.current?.stop();
            setListening(false);
          } else {
            try {
              recognitionRef.current?.start();
              setListening(true);
            } catch {
              /* já ativo */
            }
          }
        }}
        className="rounded-full bg-[var(--selo)]/15 px-4 py-2 text-sm text-[var(--fg)] shadow-sm hover:bg-[var(--selo)]/25"
      >
        {listening ? "Ouvindo…" : "Falar com a Nix"}
      </button>
      {lastReply ? (
        <p role="status" className="mt-2 max-w-xs rounded-lg bg-[var(--surface)] p-2 text-xs text-[var(--fg-muted)]">
          {lastReply}
        </p>
      ) : null}
    </div>
  );
}
