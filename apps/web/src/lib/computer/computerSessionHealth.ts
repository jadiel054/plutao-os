/**
 * M2 — leitura das sessões duráveis do computador para o Cockpit (servidor).
 *
 * Problema (terceira fatia): as sessões duráveis da #238 (navegador,
 * `browser_session_states`, migration 0046) e da #239 (terminal,
 * `terminal_sessions`, migration 0047) existem no Neon, mas são invisíveis —
 * o Jadiel só saberia se o bot continua logado lendo o `store-run.json` de
 * cada rodada. O Cockpit mostra o estado da persistência sem precisar de
 * migration nova, segredo novo ou mudança no workflow.
 *
 * Segurança (visão, seção 7 — segredos nunca em texto claro fora do cofre):
 *  - esta leitura é SÓ METADADOS: `scope`, `updated_at` e `octet_length` do
 *    blob cifrado. O estado NUNCA é decifrado aqui — nem o servidor do
 *    Cockpit (Vercel) tem a chave (ela vive só no GitHub secret do worker),
 *    e o blob cifrado nunca sai do banco para o cliente. Cookies, env,
 *    comandos e saídas não aparecem no painel por construção, não por filtro;
 *  - a linha nunca é escrita por esta rota: só leitura, só o usuário
 *    autenticado da sessão (a rota exige login, como `/api/runtime/queue`);
 *  - tabela ausente (migration ainda não aplicada) NÃO é erro 500: é o
 *    estado "inactive" — é justamente o que o painel precisa mostrar para a
 *    ativação (§6 do doc do M2). Outro erro de banco vira `readError: true`
 *    (o painel mostra "erro ao ler", nunca um estado inventado).
 */
import { sql } from "drizzle-orm";
import { browserSessionStates, terminalSessions } from "@plutao/db";
import { getDb } from "@/lib/db";
import type {
  ComputerSessionHealth,
  ComputerSessionKind,
  ComputerSessionKindHealth,
  ComputerSessionRowSummary,
} from "./computerSessionHealthView";

/** Erro de tabela ausente (42P01) — a migration ainda não foi aplicada. */
function isMissingTableError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    if (typeof current === "object") {
      const code = (current as { code?: unknown }).code;
      if (code === "42P01") return true;
      current = (current as { cause?: unknown }).cause;
      continue;
    }
    break;
  }
  const text = error instanceof Error ? error.message : String(error ?? "");
  return /relation "?(browser_session_states|terminal_sessions)"? does not exist/i.test(text);
}

type RawSessionRow = { scope: unknown; updatedAt: unknown; sizeBytes: unknown };

/**
 * Lê os metadados das sessões de um tipo. Linha malformada é ignorada
 * (nunca inventa escopo/tamanho); timestamp inválido vira `updatedAt: null`.
 */
async function readKindSessions(kind: ComputerSessionKind): Promise<ComputerSessionKindHealth> {
  try {
    const db = getDb();
    const rows =
      kind === "browser"
        ? await db
            .select({
              scope: browserSessionStates.scope,
              updatedAt: browserSessionStates.updatedAt,
              sizeBytes: sql<number>`octet_length(${browserSessionStates.storageStateEncrypted})`,
            })
            .from(browserSessionStates)
            .orderBy(browserSessionStates.scope)
        : await db
            .select({
              scope: terminalSessions.scope,
              updatedAt: terminalSessions.updatedAt,
              sizeBytes: sql<number>`octet_length(${terminalSessions.stateEncrypted})`,
            })
            .from(terminalSessions)
            .orderBy(terminalSessions.scope);
    const sessions: ComputerSessionRowSummary[] = [];
    for (const row of rows as RawSessionRow[]) {
      if (typeof row.scope !== "string" || row.scope.length === 0) continue;
      const sizeBytes =
        typeof row.sizeBytes === "number" && Number.isFinite(row.sizeBytes) && row.sizeBytes >= 0
          ? row.sizeBytes
          : 0;
      let updatedAt: string | null = null;
      const raw = row.updatedAt;
      if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
        updatedAt = raw.toISOString();
      } else if (typeof raw === "string") {
        const parsed = new Date(raw);
        if (!Number.isNaN(parsed.getTime())) updatedAt = parsed.toISOString();
      }
      sessions.push({ scope: row.scope, updatedAt, sizeBytes });
    }
    return { kind, tableExists: true, readError: false, sessions };
  } catch (error) {
    if (isMissingTableError(error)) {
      return { kind, tableExists: false, readError: false, sessions: [] };
    }
    console.warn(
      `[computerSessionHealth] leitura das sessões de ${kind} falhou:`,
      error instanceof Error ? error.message : "unknown"
    );
    return { kind, tableExists: false, readError: true, sessions: [] };
  }
}

/**
 * Saúde das sessões do computador (navegador + terminal). Nunca lança por
 * tabela ausente ou erro de leitura — esses estados vêm no payload.
 */
export async function getComputerSessionHealth(): Promise<ComputerSessionHealth> {
  const browser = await readKindSessions("browser");
  const terminal = await readKindSessions("terminal");
  return { checkedAt: new Date().toISOString(), browser, terminal };
}
