import { describe, expect, it } from "vitest";
import { createMemoryCronCursorStore, pickFallbackUsers } from "../supervisionStore";

describe("cronFairness — distribuição justa de usuários (cron_cursors, 0045)", () => {
  it("primeira execução: sem cursor, ordem de entrada é usada (determinística)", async () => {
    const store = createMemoryCronCursorStore();
    const due = await store.pickDueUsers(["u1", "u2", "u3", "u4"], 2);
    expect(due).toEqual(["u1", "u2"]);
  });

  it("rotação: usuários processados vão para o fim da fila (sem starvation dos últimos)", async () => {
    const store = createMemoryCronCursorStore();
    const users = ["u1", "u2", "u3", "u4", "u5", "u6"];

    const first = await store.pickDueUsers(users, 2);
    expect(first).toEqual(["u1", "u2"]);
    for (const u of first) await store.touch(u, "cycle-a");

    const second = await store.pickDueUsers(users, 2);
    expect(second).toEqual(["u3", "u4"]);
    for (const u of second) await store.touch(u, "cycle-b");

    const third = await store.pickDueUsers(users, 2);
    expect(third).toEqual(["u5", "u6"]);
    for (const u of third) await store.touch(u, "cycle-c");

    const fourth = await store.pickDueUsers(users, 2);
    expect(fourth).toEqual(["u1", "u2"]);
  });

  it("limit menor que o total: ninguém é excluído para sempre (rodízio completo)", async () => {
    const store = createMemoryCronCursorStore();
    const users = ["u1", "u2", "u3"];
    const seen = new Set<string>();
    for (let round = 0; round < 3; round++) {
      const due = await store.pickDueUsers(users, 1);
      expect(due).toHaveLength(1);
      seen.add(due[0]);
      await store.touch(due[0], "cycle");
    }
    expect(seen).toEqual(new Set(users));
  });

  it("touch registra lastRunAt e lastRunAt devolve a data", async () => {
    const store = createMemoryCronCursorStore();
    expect(await store.lastRunAt("u1")).toBeNull();
    await store.touch("u1", "cycle-1");
    const at = await store.lastRunAt("u1");
    expect(at).toBeInstanceOf(Date);
  });

  it("lista vazia de elegíveis nunca produz usuários", async () => {
    const store = createMemoryCronCursorStore();
    expect(await store.pickDueUsers([], 5)).toEqual([]);
  });
});

describe("cronFairness — lease atômico e degradação honesta", () => {
  it("CONCORRÊNCIA: duas aquisições simultâneas do mesmo usuário — só UMA vence", async () => {
    const store = createMemoryCronCursorStore();
    const [a, b] = await Promise.all([
      store.tryAcquire("u1", 60_000, "exec-1"),
      store.tryAcquire("u1", 60_000, "exec-2"),
    ]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
  });

  it("lease EXPIRADO é recuperável: novo chamador adquire após expiração", async () => {
    const store = createMemoryCronCursorStore();
    expect(await store.tryAcquire("u1", 1_000, "exec-1")).toBe(true);
    expect(await store.tryAcquire("u1", 1_000, "exec-2")).toBe(false);
    await new Promise((r) => setTimeout(r, 20));
    expect(await store.tryAcquire("u1", 1, "exec-2")).toBe(false);
    await new Promise((r) => setTimeout(r, 1_100));
    expect(await store.tryAcquire("u1", 60_000, "exec-2")).toBe(true);
    await store.release("u1");
    expect(await store.tryAcquire("u1", 60_000, "exec-3")).toBe(true);
  });

  it("release libera imediatamente (recuperação pós-processamento, sem esperar expiração)", async () => {
    const store = createMemoryCronCursorStore();
    expect(await store.tryAcquire("u1", 600_000, "exec-1")).toBe(true);
    expect(await store.tryAcquire("u1", 600_000, "exec-2")).toBe(false);
    await store.release("u1");
    expect(await store.tryAcquire("u1", 600_000, "exec-2")).toBe(true);
  });

  it("F4 A/B: A adquire, lease expira, B adquire, A tenta liberar — o lease de B PERMANECE", async () => {
    const store = createMemoryCronCursorStore();
    expect(await store.tryAcquire("u1", 20, "exec-A")).toBe(true);
    await new Promise((r) => setTimeout(r, 30));
    expect(await store.tryAcquire("u1", 600_000, "exec-B")).toBe(true);
    await store.release("u1", "exec-A");
    expect(await store.tryAcquire("u1", 600_000, "exec-C")).toBe(false);
    await store.release("u1", "exec-B");
    expect(await store.tryAcquire("u1", 600_000, "exec-C")).toBe(true);
  });

  it("F4: release com owner ERRADO não libera; release sem owner mantém comportamento anterior", async () => {
    const store = createMemoryCronCursorStore();
    expect(await store.tryAcquire("u1", 600_000, "exec-A")).toBe(true);
    await store.release("u1", "exec-ERRADO");
    expect(await store.tryAcquire("u1", 600_000, "exec-B")).toBe(false);
    await store.release("u1");
    expect(await store.tryAcquire("u1", 600_000, "exec-B")).toBe(true);
  });

  it("PERSISTÊNCIA INDISPONÍVEL: rotação fallback circula TODOS os usuários (sem starvation)", () => {
    const users = ["u1", "u2", "u3", "u4", "u5"];
    const seen: string[] = [];
    for (let round = 0; round < 5; round++) {
      const picked = pickFallbackUsers(users, 1);
      expect(picked).toHaveLength(1);
      seen.push(picked[0]);
    }
    expect(new Set(seen).size).toBe(users.length);
  });

  it("PERSISTÊNCIA INDISPONÍVEL: janela maior também rotaciona (nada de 'primeiros N' fixos)", () => {
    const users = ["u1", "u2", "u3", "u4"];
    const first = pickFallbackUsers(users, 2);
    const second = pickFallbackUsers(users, 2);
    expect(first).not.toEqual(second);
    expect([...first, ...second].sort()).toEqual([...users].sort());
  });

  it("fallback é determinístico e nunca repete dentro da mesma janela", () => {
    const users = ["u1", "u2", "u3"];
    const picked = pickFallbackUsers(users, 5);
    expect(new Set(picked).size).toBe(picked.length);
    expect(picked.length).toBe(users.length);
  });
});
