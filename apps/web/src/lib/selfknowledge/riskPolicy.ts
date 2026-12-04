/**
 * Política de risco por CAMINHO do repositório — proteção proporcional da
 * existência do Nix/Plutão.
 *
 * Complementa `lib/agente/autonomy.ts` (que classifica por CAPABILITY):
 * aqui o risco é classificado pelo IMPACTO REAL da operação sobre o próprio
 * sistema. Leitura/conhecimento NUNCA é confundida com autorização: este
 * módulo só classifica; a execução continua passando pelas tools existentes
 * (`github` com gates, filesystem com sandbox) e pelo registro de capacidades.
 *
 * Regra central (exigência da frente):
 *   - normal    → execução autônoma, sem burocracia.
 *   - relevant  → execução com isolamento (branch/PR), testes e rollback.
 *   - critical  → autorização explícita SEMPRE (mesmo em modo full).
 *
 * Fail-closed: caminho desconhecido/ambíguo é classificado como `relevant`
 * (nunca rebaixado a normal por engano).
 */

export type RepoRiskTier = "normal" | "relevant" | "critical";

/**
 * Caminhos CRÍTICOS: podem destruir identidade, bootstrap, mecanismos de
 * recuperação, credenciais ou a capacidade do sistema de se reparar.
 */
const CRITICAL_RULES: readonly { test: RegExp; reason: string }[] = [
  { test: /(^|\/)\.github\/workflows\//, reason: "pipeline de CI/CD e bootstrap" },
  { test: /(^|\/)instrumentation\.(ts|js)$/, reason: "bootstrap do servidor" },
  { test: /(^|\/)middleware\.(ts|js)$/, reason: "borda de autenticação" },
  { test: /(^|\/)(auth|login|session)(\/|$)/i, reason: "autenticação e identidade" },
  { test: /(^|\/)connectors\/(crypto|service)\.ts$/, reason: "credenciais de conectores" },
  { test: /(^|\/)security\//, reason: "segurança e sanitização" },
  { test: /(^|\/)writeGateGuard\.ts$/, reason: "gate de escrita (aprovação)" },
  { test: /(^|\/)capabilities\/registry\.ts$/, reason: "registro de capacidades (fail-closed)" },
  { test: /(^|\/)agente\/autonomy\.ts$/, reason: "política de autonomia" },
  { test: /(^|\/)packages\/db\//, reason: "schema e migrations do banco" },
  { test: /(^|\/)drizzle\//, reason: "migrations do banco" },
  { test: /(^|\/)lib\/db\.ts$/, reason: "conexão central de dados" },
  { test: /(^|\/)env\.(ts|js|mjs)$/, reason: "configuração central" },
  { test: /(^|\/)\.env/, reason: "segredos" },
  { test: /(^|\/)(vercel|next)\.config\.(ts|js|mjs)$/, reason: "build/deploy do sistema" },
  { test: /(^|\/)package\.json$/, reason: "dependências e scripts do sistema" },
  { test: /(^|\/)(android|ios)\/native\//, reason: "shell nativo do APK" },
];

/**
 * Caminhos RELEVANTES: afetam execução/comportamento, mas são recuperáveis
 * via branch/PR + testes + rollback.
 */
const RELEVANT_RULES: readonly RegExp[] = [
  /(^|\/)lib\/runtime\//,
  /(^|\/)lib\/(agentic|agente|evolution|selfknowledge)\//,
  /(^|\/)lib\/bots\//,
  /(^|\/)lib\/missions\//,
  /(^|\/)app\/api\//,
  /(^|\/)lib\/connectors\//,
  /(^|\/)lib\/voice\//,
  /(^|\/)lib\/platform\//,
  /(^|\/)dockerfile$/i,
  /(^|\/)\.github\//,
];

export type RiskClassification = {
  tier: RepoRiskTier;
  reason: string;
};

/** Normaliza separadores e remove prefixos irrelevantes para comparação. */
export function normalizeRepoPath(path: string): string {
  return String(path ?? "")
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/\/{2,}/g, "/")
    .replace(/^\/+/, "")
    .trim();
}

/**
 * Classifica o risco de ALTERAR o caminho. Fail-closed: desconhecido → relevant.
 */
export function classifyPathRisk(path: string): RiskClassification {
  const p = normalizeRepoPath(path);
  if (!p) return { tier: "critical", reason: "caminho vazio — não é possível avaliar impacto" };

  for (const rule of CRITICAL_RULES) {
    if (rule.test.test(p)) return { tier: "critical", reason: rule.reason };
  }
  for (const rule of RELEVANT_RULES) {
    if (rule.test(p)) return { tier: "relevant", reason: "afeta execução do sistema (recuperável via branch/PR + testes)" };
  }
  if (/\.(ts|tsx|js|jsx|mjs|cjs|java|kt|sql)$/.test(p)) {
    return { tier: "relevant", reason: "código executável sem regra específica — tratado com isolamento por padrão" };
  }
  return { tier: "normal", reason: "documentação/assets — sem impacto na execução" };
}

/** Conveniência: caminho crítico exige autorização explícita, sempre. */
export function isCriticalPath(path: string): boolean {
  return classifyPathRisk(path).tier === "critical";
}

/**
 * Avalia um PLANO de escritas (lista de caminhos) sob a política:
 * o tier do plano é o MAIOR tier entre os caminhos — uma única alteração
 * crítica torna o plano inteiro crítico.
 */
export function classifyPlanRisk(paths: readonly string[]): RiskClassification {
  let worst: RiskClassification = { tier: "normal", reason: "sem arquivos" };
  for (const path of paths) {
    const c = classifyPathRisk(path);
    if (worst.tier === "critical") break;
    if (c.tier === "critical") {
      worst = c;
      break;
    }
    if (c.tier === "relevant" && worst.tier === "normal") worst = c;
  }
  return worst;
}
