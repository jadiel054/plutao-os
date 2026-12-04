import { describe, expect, it } from "vitest";
import { createMemoryCronCursorStore } from "../supervisionStore";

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
