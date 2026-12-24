/**
 * Registro de ferramentas do agente — fonte declarativa única.
 *
 * Fatia 1 do estudo (2026-12-15): categoria 1 (controle do próprio
 * Plutão). As demais categorias entram nas fatias seguintes; o
 * manifesto (#288) e o changelog são gerados deste registro.
 */
import {
  SYSTEM_TOOLS,
  CHAT_EXECUTABLE_TOOL_NAMES,
  type AgentToolDefinition,
  type AgentToolState,
} from "./types";
import { CATALOG_TOOLS } from "./catalog";

export type {
  AgentToolAvailability,
  AgentToolCost,
  AgentToolEnvironment,
  AgentToolEnvironmentCondition,
  AgentToolDefinition,
  AgentToolExecutorKind,
  AgentToolRisk,
  AgentToolState,
} from "./types";
export {
  SYSTEM_TOOLS,
  resolveAgentToolAvailability,
  resolveHonestToolState,
  CHAT_EXECUTABLE_TOOL_NAMES,
} from "./types";
export type { HonestToolState } from "./types";
export { CATALOG_TOOLS } from "./catalog";

/**
 * Registro completo: as 320 ferramentas do estudo, inclusive as 15 de
 * futuro com servidor (condição de ambiente + detecção automática).
 * Bots criados depois consultam este registro/manifesto e descobrem as
 * ferramentas sem ensino manual.
 */
export const AGENT_TOOL_REGISTRY: AgentToolDefinition[] = [
  ...SYSTEM_TOOLS,
  ...CATALOG_TOOLS,
];

const BY_NAME = new Map(AGENT_TOOL_REGISTRY.map((t) => [t.name, t]));

export function getAgentTool(name: string): AgentToolDefinition | null {
  return BY_NAME.get(name) ?? null;
}

/**
 * Ferramentas marcadas existe com executor declarado em alguma
 * superfície. NÃO é promessa de execução pelo chat — para isso use
 * listChatExecutableAgentTools / resolveHonestToolState.
 */
export function listExecutableAgentTools(): AgentToolDefinition[] {
  return AGENT_TOOL_REGISTRY.filter((t) => t.state === "existe" && t.executor !== "nenhum");
}

/** Só as com despacho real no chat (manifesto honesto, PR-6). */
export function listChatExecutableAgentTools(): AgentToolDefinition[] {
  return AGENT_TOOL_REGISTRY.filter((t) => CHAT_EXECUTABLE_TOOL_NAMES.includes(t.name));
}

export function listAgentToolsByState(state: AgentToolState): AgentToolDefinition[] {
  return AGENT_TOOL_REGISTRY.filter((t) => t.state === state);
}

const NAME_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

/**
 * Validação do registro (rodada em teste): nome canônico único, schema
 * presente, ferramenta "existe" com executor e evidência, ferramenta sem
 * executor nunca marcada como existente.
 */
export function validateAgentToolRegistry(
  registry: AgentToolDefinition[] = AGENT_TOOL_REGISTRY
): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const t of registry) {
    if (!NAME_RE.test(t.name)) errors.push(`${t.name}: nome fora do padrão categoria.acao`);
    if (seen.has(t.name)) errors.push(`${t.name}: nome duplicado`);
    seen.add(t.name);
    if (!t.description.trim()) errors.push(`${t.name}: sem descrição`);
    if (!t.inputSchema || typeof t.inputSchema !== "object") errors.push(`${t.name}: sem inputSchema`);
    if (!t.outputSchema || typeof t.outputSchema !== "object") errors.push(`${t.name}: sem outputSchema`);
    if (!t.evidence.trim()) errors.push(`${t.name}: sem evidência exigida`);
    if (t.examples.length === 0) errors.push(`${t.name}: sem exemplo de uso`);
    if (t.state === "existe" && t.executor === "nenhum") {
      errors.push(`${t.name}: marcada como existe mas sem executor`);
    }
    if (
      t.state !== "existe" &&
      t.state !== "futuro-servidor" &&
      t.executor !== "nenhum"
    ) {
      errors.push(`${t.name}: executor declarado mas estado ${t.state}`);
    }
    if (t.state === "futuro-servidor" && !t.environment) {
      errors.push(`${t.name}: futuro com servidor sem condição de ambiente`);
    }
    if (t.environment && t.state !== "futuro-servidor") {
      errors.push(`${t.name}: condição de ambiente fora de futuro-servidor`);
    }
  }
  return errors;
}
