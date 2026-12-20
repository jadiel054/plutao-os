import { describe, expect, it } from "vitest";
import {
  COMPOSER_QUEUE_MAX,
  enqueueComposerMessage,
  nextQueuedAfterTurn,
  queuedMessageLabel,
} from "../composerQueue";

const msg = (id: string, text = id) => ({ id, text });

describe("composerQueue", () => {
  it("enfileira rotulado e respeita o teto", () => {
    let queue = [msg("a")];
    const ok = enqueueComposerMessage(queue, msg("b"));
    expect(ok.accepted).toBe(true);
    queue = ok.queue;
    expect(queuedMessageLabel(queue[1], 1, queue.length)).toBe("2/2 · na fila: b");
    expect(queuedMessageLabel(msg("solo"), 0, 1)).toBe("na fila: solo");
    const full = Array.from({ length: COMPOSER_QUEUE_MAX }, (_, i) => msg(String(i)));
    expect(enqueueComposerMessage(full, msg("extra")).accepted).toBe(false);
  });

  it("processa ao fim do turno: concluído, erro e cancelamento manual", () => {
    const queue = [msg("a"), msg("b")];
    for (const reason of ["completed", "error", "manual_cancel"] as const) {
      const { next, rest } = nextQueuedAfterTurn(queue, reason);
      expect(next?.id).toBe("a");
      expect(rest.map((m) => m.id)).toEqual(["b"]);
    }
  });

  it("'enviar agora' com outro turno rodando não despacha concorrente", () => {
    const queue = [msg("a")];
    const held = nextQueuedAfterTurn(queue, "send_now_abort", { anotherTurnRunning: true });
    expect(held.next).toBeNull();
    expect(held.rest).toHaveLength(1);
    // Quando o turno disparado termina, a fila anda.
    const after = nextQueuedAfterTurn(held.rest, "completed");
    expect(after.next?.id).toBe("a");
  });

  it("fila vazia não inventa mensagem", () => {
    expect(nextQueuedAfterTurn([], "completed")).toEqual({ next: null, rest: [] });
  });
});
