/**
 * Detecção automática do ambiente das ferramentas — mesma lógica da
 * detecção de provedor do navegador/Kernel (decisão do Jadiel,
 * 2026-12-13/15): o que está configurado e bem-formado no servidor é o
 * que vale, sem ligar manual.
 *
 * Servidor persistente (VPS) é detectado quando:
 * - `PLUTAO_PERSISTENT_SERVER` está ligado ("true"/"1"/"sim"), ou
 * - o computador self-hosted está configurado
 *   (`SELF_HOSTED_COMPUTER_ENDPOINT` bem-formado), que só existe com
 *   servidor próprio de pé.
 *
 * Ao migrar para VPS, a condição vira verdadeira, as ferramentas
 * `futuro-servidor` acendem sozinhas no manifesto e os bots as
 * descobrem consultando o registro — sem ensinar de novo.
 * Só nomes/flags aqui: valores de segredo nunca saem.
 */
import type { AgentToolEnvironment } from "@plutao/domain";
import { normalizeEnvValue, SELF_HOSTED_ENV_NAMES } from "@/lib/computer/env";

export function detectToolEnvironment(
  env: Record<string, string | undefined> = process.env
): AgentToolEnvironment {
  const flag = normalizeEnvValue(env.PLUTAO_PERSISTENT_SERVER).toLowerCase();
  const declared = ["true", "1", "sim", "yes"].includes(flag);
  const endpoint = normalizeEnvValue(env[SELF_HOSTED_ENV_NAMES.endpoint]);
  let selfHostedConfigured = false;
  if (endpoint) {
    try {
      const url = new URL(endpoint);
      selfHostedConfigured =
        ["ws:", "wss:", "http:", "https:"].includes(url.protocol) && Boolean(url.host);
    } catch {
      selfHostedConfigured = false;
    }
  }
  return { "servidor-persistente": declared || selfHostedConfigured };
}
