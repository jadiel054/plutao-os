import { describe, expect, it } from "vitest";
import { buildDeleteAccountPlan, isDeleteAccountConfirmed } from "../deleteAccount";

describe("delete account", () => {
  it("requires the explicit confirmation word", () => {
    expect(isDeleteAccountConfirmed({ confirm: "EXCLUIR" })).toBe(true);
    expect(isDeleteAccountConfirmed({ confirm: "excluir" })).toBe(false);
    expect(isDeleteAccountConfirmed({})).toBe(false);
    expect(isDeleteAccountConfirmed(null)).toBe(false);
    expect(isDeleteAccountConfirmed("EXCLUIR")).toBe(false);
  });

  it("plan is scoped to the session user only (isolation)", () => {
    const plan = buildDeleteAccountPlan({ id: "user-a", email: "a@example.com" });
    expect(plan.userId).toBe("user-a");
    expect(plan.email).toBe("a@example.com");
    // Honest retained list: audit/billing anonymized, Stripe separate.
    expect(plan.retained.join(" ")).toContain("Stripe");
    expect(plan.cascades.length).toBeGreaterThan(0);
  });
});
