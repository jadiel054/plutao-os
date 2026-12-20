"use client";

/**
 * Botão do compositor (três superfícies: toque no app/mobile, mouse no
 * desktop — mesma semântica):
 * - parado: Enviar (submit);
 * - executando sem texto: só Parar;
 * - executando COM texto digitado: Enfileirar (submit — o handleSend
 *   enfileira durante a execução) e Parar continua visível ao lado.
 * Antes, durante a execução só havia Parar e enfileirar só existia
 * pelo Enter — no celular (sem Enter físico) a fila era inalcançável
 * pelo botão (bateria 2026-12-20).
 */
type SendMessageButtonProps = {
  isProcessing: boolean;
  /** Texto/anexo digitado aguardando: durante a execução vira fila. */
  hasDraft?: boolean;
  disabled?: boolean;
  onStop?: () => void;
};

export function getSendMessageButtonMode(isProcessing: boolean, hasDraft = false) {
  if (isProcessing && hasDraft) {
    return { type: "submit" as const, icon: "queue" as const, ariaLabel: "Enfileirar mensagem" };
  }
  return isProcessing
    ? { type: "button" as const, icon: "square" as const, ariaLabel: "Parar execução do agente" }
    : { type: "submit" as const, icon: "arrow-up" as const, ariaLabel: "Enviar mensagem" };
}

const baseClass =
  "group relative flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-xl px-3.5 py-2 text-xs font-semibold font-mono transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--selo)] disabled:cursor-not-allowed disabled:opacity-40";

function StopButton({ onStop }: { onStop?: () => void }) {
  return (
    <button
      type="button"
      onClick={onStop}
      aria-label="Parar execução do agente"
      title="Parar execução"
      className={`${baseClass} bg-[var(--text-primary)] text-[var(--base)] hover:bg-[var(--danger)] hover:text-white`}
    >
      <span className="sr-only">Parar</span>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <rect x="6.5" y="6.5" width="11" height="11" rx="1.5" />
      </svg>
    </button>
  );
}

export function SendMessageButton({
  isProcessing,
  hasDraft = false,
  disabled = false,
  onStop,
}: SendMessageButtonProps) {
  const mode = getSendMessageButtonMode(isProcessing, hasDraft);

  if (isProcessing && hasDraft) {
    return (
      <span className="flex shrink-0 items-center gap-1.5">
        <StopButton onStop={onStop} />
        <button
          type="submit"
          disabled={disabled}
          aria-label={mode.ariaLabel}
          title="Enfileirar para quando o turno terminar"
          className={`${baseClass} bg-[var(--selo)] text-[var(--base)] hover:bg-[var(--nucleo)]`}
        >
          Enfileirar
        </button>
      </span>
    );
  }

  if (isProcessing) {
    return <StopButton onStop={onStop} />;
  }

  return (
    <button
      type="submit"
      disabled={disabled}
      aria-label={mode.ariaLabel}
      title="Enviar mensagem"
      className={`${baseClass} bg-[var(--selo)] text-[var(--base)] hover:bg-[var(--nucleo)]`}
    >
      <span className="sr-only">Enviar</span>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 19V5" />
        <path d="m6 11 6-6 6 6" />
      </svg>
    </button>
  );
}
