import { beforeEach, describe, expect, it, vi } from "vitest";

const execute = vi.fn();
vi.mock("@/lib/db", () => ({ getDb: () => ({ execute }) }));

import { persistChatBuildArtifacts, restoreChatBuildArtifacts } from "../buildDelivery";
import { sandboxNamespace } from "@/lib/runtime/tools/namespace";
import { resetStorage, storageRead, storageWrite } from "@/lib/runtime/tools/storage";

const USER = "11111111-1111-4111-8111-111111111111";
const CONV = "22222222-2222-4222-8222-222222222222";

describe("buildDelivery (F2 artifacts)", () => {
  beforeEach(() => {
    execute.mockReset();
    execute.mockResolvedValue({ rows: [] });
    resetStorage();
  });

  it("entrega lê o namespace userId__conversa onde o sandbox escreve", async () => {
    const ns = sandboxNamespace(USER, CONV);
    await storageWrite(ns, { path: "index.html", content: "<h1>lista</h1>" });
    await storageWrite(ns, { path: "src/app.js", content: "console.log(1)" });
    // Arquivo em namespace errado (só conversa) NÃO entra na entrega.
    await storageWrite(CONV, { path: "fantasma.txt", content: "não" });

    const delivery = await persistChatBuildArtifacts({ userId: USER, conversationId: CONV });

    expect(delivery.persisted).toBe(2);
    expect(delivery.paths.sort()).toEqual(["index.html", "src/app.js"]);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(execute.mock.calls[0][0])).toContain("index.html");
  });

  it("sandbox vazio não apaga a entrega anterior", async () => {
    const delivery = await persistChatBuildArtifacts({ userId: USER, conversationId: CONV });
    expect(delivery).toEqual({ persisted: 0, paths: [] });
    expect(execute).not.toHaveBeenCalled();
  });

  it("restaura o snapshot no sandbox sem sobrescrever edição presente", async () => {
    const ns = sandboxNamespace(USER, CONV);
    await storageWrite(ns, { path: "index.html", content: "edição nova" });
    execute.mockResolvedValue({
      rows: [
        { name: "index.html", content: "versão entregue" },
        { name: "src/app.js", content: "console.log(2)" },
        { name: "../fora.txt", content: "escape" },
      ],
    });

    const restored = await restoreChatBuildArtifacts({ userId: USER, conversationId: CONV });

    expect(restored).toEqual({ restored: 1, paths: ["src/app.js"] });
    expect((await storageRead(ns, { path: "index.html" }))?.content).toBe("edição nova");
    expect((await storageRead(ns, { path: "src/app.js" }))?.content).toBe("console.log(2)");
  });

  it("sem conversa não entrega nem restaura", async () => {
    expect(await persistChatBuildArtifacts({ userId: USER, conversationId: null })).toEqual({
      persisted: 0,
      paths: [],
    });
    expect(await restoreChatBuildArtifacts({ userId: USER, conversationId: null })).toEqual({
      restored: 0,
      paths: [],
    });
    expect(execute).not.toHaveBeenCalled();
  });
});
