import { describe, expect, it } from "vitest";
import { detectCapabilityIntent } from "../genericToolRunner";

describe("alcance Neon/Stripe no chat (fatia 5)", () => {
  it("palavra-chave específica vence a primeira capability", () => {
    expect(detectCapabilityIntent("lista os clientes stripe")?.capability.name).toBe("customers_list");
    expect(detectCapabilityIntent("quais produtos stripe eu tenho")?.capability.name).toBe("products_list");
    expect(detectCapabilityIntent("assinaturas stripe ativas")?.capability.name).toBe("subscriptions_list");
    expect(detectCapabilityIntent("saldo stripe")?.capability.name).toBe("balance_get");
  });

  it("branches/bancos do Neon são alcançáveis com projeto", () => {
    const branches = detectCapabilityIntent("branches neon do projeto abc-123");
    expect(branches?.capability.name).toBe("branches_list");
    expect(branches?.args.projectId).toBe("abc-123");
    expect(detectCapabilityIntent("bancos neon do projeto abc-123")?.capability.name).toBe("databases_list");
  });

  it("só o nome do provedor cai na primeira leitura", () => {
    expect(detectCapabilityIntent("neon")?.capability.name).toBe("projects_list");
    expect(detectCapabilityIntent("vercel")?.manifest.provider).toBe("vercel");
  });
});
