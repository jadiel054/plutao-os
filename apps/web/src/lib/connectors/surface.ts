/**
 * Superfície única de Conectores.
 *
 * A lista, o estado real e as ações (conectar, desconectar, testar e
 * MCP personalizado) moram só em `/conectores`
 * (`ConnectorsExperience`). Configurações e a folha do chat apenas
 * apontam para cá — nenhuma outra tela busca `/api/connectors` para
 * montar uma segunda lista com estado próprio.
 */
export const CONNECTORS_HREF = "/conectores";
