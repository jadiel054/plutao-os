import { describe, expect, it } from "vitest";
import {
  AUTO_APPROVE_DENYLIST,
  ELEVATED_WRITE_ALLOWLIST,
  autonomyModeLabel,
  isAutoApproveCapable,
  isDestructiveCapability,
} from "../autonomy";

describe("autonomy — proteção proporcional (destruição + financeiro nunca auto-aprovados)", () => {
  it("capacidades destrutivas clássicas são bloqueadas em qualquer modo", () => {
    expect(isDestructiveCapability("github.repos.delete")).toBe(true);
    expect(isDestructiveCapability("github.prs.merge_force_push")).toBe(true);
    expect(isDestructiveCapability("supabase.sql_exec_drop_table")).toBe(true);
    expect(isDestructiveCapability("db.truncate_users")).toBe(true);
    expect(isDestructiveCapability("deploy.production.push")).toBe(true);
  });

  it("operações FINANCEIRAS são bloqueadas em qualquer modo (proteção da continuidade econômica)", () => {
    expect(isDestructiveCapability("stripe.payment.create")).toBe(true);
    expect(isDestructiveCapability("billing.charge_customer")).toBe(true);
    expect(isDestructiveCapability("payouts.request")).toBe(true);
    expect(isDestructiveCapability("orders.refund_issue")).toBe(true);
  });

  it("desenvolvimento e operação normal NÃO são bloqueados (autonomia real, sem burocracia)", () => {
    expect(isDestructiveCapability("github.files.write")).toBe(false);
    expect(isDestructiveCapability("github.branches.create")).toBe(false);
    expect(isDestructiveCapability("github.prs.create")).toBe(false);
    expect(isDestructiveCapability("note.write")).toBe(false);
    expect(isDestructiveCapability("filesystem.mkdir")).toBe(false);
    expect(isDestructiveCapability("web.search")).toBe(false);
  });

  it("denylist nunca é auto-aprovada mesmo em modo full", () => {
    for (const capability of AUTO_APPROVE_DENYLIST) {
      expect(isAutoApproveCapable(capability, "full")).toBe(false);
      expect(isDestructiveCapability(capability)).toBe(true);
    }
  });

  it("elevated só auto-aprova a allowlist de escritas de baixo risco", () => {
    for (const capability of ELEVATED_WRITE_ALLOWLIST) {
      expect(isAutoApproveCapable(capability, "elevated")).toBe(true);
    }
    expect(isAutoApproveCapable("telegram.send_message", "elevated")).toBe(true);
    expect(isAutoApproveCapable("stripe.payment.create", "elevated")).toBe(false);
    expect(isAutoApproveCapable("github.files.write", "elevated")).toBe(true);
    expect(isAutoApproveCapable("random.unknown.write", "elevated")).toBe(false);
  });

  it("standard nunca auto-aprova (aprovação humana por padrão)", () => {
    expect(isAutoApproveCapable("github.files.write", "standard")).toBe(false);
    expect(isAutoApproveCapable("note.write", "standard")).toBe(false);
  });

  it("full auto-aprova tudo exceto destrutivo/financeiro", () => {
    expect(isAutoApproveCapable("browser.navigate", "full")).toBe(true);
    expect(isAutoApproveCapable("github.files.write", "full")).toBe(true);
    expect(isAutoApproveCapable("github.repos.delete", "full")).toBe(false);
    expect(isAutoApproveCapable("stripe.payment.create", "full")).toBe(false);
  });

  it("label do modo é legível para o usuário", () => {
    expect(autonomyModeLabel("standard")).toContain("Padrão");
    expect(autonomyModeLabel("elevated")).toContain("Elevada");
    expect(autonomyModeLabel("full")).toContain("Total");
  });
});
