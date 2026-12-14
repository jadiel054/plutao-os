/**
 * Agent autonomy levels — control write-gate friction.
 *
 * Stored in users.preferences.autonomyMode:
 *   - "standard" (default): every write creates GATE_PENDING (human must approve)
 *   - "elevated": allowlisted low-risk writes auto-approve (audit gate still created)
 *   - "full": ALL writes auto-approve except the hard denylist (delete/DROP/force-push/etc.)
 *
 * Destructive capabilities are never auto-approved in any mode.
 */

import { eq } from "drizzle-orm";
import { users } from "@plutao/db";
import { getDb } from "@/lib/db";

export type AutonomyMode = "standard" | "elevated" | "full";

/** Capabilities that may auto-approve under elevated mode (low-risk writes). */
export const ELEVATED_WRITE_ALLOWLIST = new Set<string>([
  "github.branches.create",
  "github.files.write",
  "github.prs.create",
  "note.write",
  "filesystem.write",
  "filesystem.mkdir",
  "telegram.send_message",
  "files.export_pdf",
  "files.export_xlsx",
  "files.export_markdown",
  "files.export_html",
]);

/** Never auto-approve these in any mode (canonical `provider.capability` names). */
export const AUTO_APPROVE_DENYLIST = new Set<string>([
  "github.repos.delete",
  "supabase.sql_exec",
  "cloudflare.dns_record_create",
  "cloudflare.pages_deploy",
  "render.deploy_trigger",
  "render.env_set",
  "vercel.deploy_create",
  // Execução em device/browser real: gate obrigatório (registry declara assim).
  "artemis.device_execute",
  "maestro.device_execute",
  "appium.device_execute",
  "playwright.browser_execute",
  // Ferramenta MCP de terceiro (fatia 6): escrita nunca auto-aprova,
  // nem no modo Total — card humano sempre.
  "mcp.tool_call_write",
]);

/**
 * Aliases históricos dos executores → nome canônico `provider.capability`.
 *
 * Os executores chamam o guardWrite com a capability "crua" do registry
 * (ex.: `deploy_create`, `push_files`), enquanto allowlist/denylist usam o
 * nome canônico com prefixo (`vercel.deploy_create`, `github.files.write`).
 * Sem normalizar, nada casa e o modo Total auto-aprova deploy/SQL/DNS.
 * A normalização acontece aqui, na entrada da trava, para nenhum chamador
 * precisar lembrar do prefixo.
 */
const CAPABILITY_ALIASES: Record<string, string> = {
  "github.push_files": "github.files.write",
  "github.branches_create": "github.branches.create",
  "github.prs_create": "github.prs.create",
};

/** Nome canônico `provider.capability` a partir do provider + capability crua. */
export function canonicalCapabilityName(provider: string, capability: string): string {
  const p = provider.trim().toLowerCase();
  const cap = capability.trim();
  const raw = cap.toLowerCase().startsWith(`${p}.`) ? cap : `${p}.${cap}`;
  return CAPABILITY_ALIASES[raw] ?? raw;
}

/** @deprecated use AUTO_APPROVE_DENYLIST */
export const ELEVATED_WRITE_DENYLIST = AUTO_APPROVE_DENYLIST;

export function isDestructiveCapability(capability: string, provider?: string): boolean {
  const canonical = provider ? canonicalCapabilityName(provider, capability) : capability;
  if (AUTO_APPROVE_DENYLIST.has(canonical)) return true;
  // Fail-closed: nome cru sem provider (ex.: "deploy_create") também casa com
  // a denylist pelo sufixo, para nenhum chamador escapar por esquecer o prefixo.
  if (!canonical.includes(".")) {
    for (const denied of AUTO_APPROVE_DENYLIST) {
      if (denied.endsWith(`.${canonical}`)) return true;
    }
  }
  const lower = canonical.toLowerCase();
  // Destruição + FINANCEIRO (proteção da continuidade econômica do Plutão):
  // pagamentos, cobranças e reembolsos nunca são auto-aprovados.
  return /(delete|destroy|drop|truncate|force.?push|production|payment|charge|payout|refund)/.test(lower);
}

/**
 * Whether this capability should skip the human write-gate card.
 * Gate rows are still created for audit; they are auto-approved + consumed.
 */
export function isAutoApproveCapable(
  capability: string,
  mode: AutonomyMode,
  provider?: string
): boolean {
  if (mode === "standard") return false;
  if (isDestructiveCapability(capability, provider)) return false;
  if (mode === "full") return true;
  // elevated: só a allowlist, pelo nome canônico
  const canonical = provider ? canonicalCapabilityName(provider, capability) : capability;
  return ELEVATED_WRITE_ALLOWLIST.has(canonical);
}

/** @deprecated use isAutoApproveCapable */
export function isElevatedAutoApprove(capability: string, mode: AutonomyMode): boolean {
  return isAutoApproveCapable(capability, mode);
}

export async function loadAutonomyMode(userId: string): Promise<AutonomyMode> {
  try {
    const rows = await getDb()
      .select({ preferences: users.preferences })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    const prefs = (rows[0]?.preferences ?? {}) as Record<string, unknown>;
    const mode = prefs.autonomyMode;
    if (mode === "full" || mode === "elevated" || mode === "standard") return mode;
    return "standard";
  } catch {
    return "standard";
  }
}

export function autonomyModeLabel(mode: AutonomyMode): string {
  switch (mode) {
    case "full":
      return "Total (auto-aprova escritas)";
    case "elevated":
      return "Elevada (allowlist)";
    default:
      return "Padrão (aprovação humana)";
  }
}
