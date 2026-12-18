/**
 * Criação de bot personalizado — caminho único.
 *
 * Extraído de POST /api/bots (F3 do teste de fogo) para que a rota HTTP e
 * o gate de aprovação do chat ("crie um bot chamado X") criem o bot pelo
 * MESMO código: mesma validação (validateBotCreate), mesmo limite por
 * usuário, mesmo endereço interno único e mesmos padrões de espaço,
 * memória e ferramentas. Quem chama decide como apresentar o resultado
 * (status HTTP na rota, card/mensagem no gate) — a regra de criação é uma só.
 */
import { and, count, eq } from "drizzle-orm";
import { agents } from "@plutao/db";
import { getDb } from "@/lib/db";
import { BOT_KIND, BOT_LIMITS } from "./constants";
import { allocateBotHandle } from "./handle";
import { validateBotCreate } from "./validation";

export type CreatedBot = typeof agents.$inferSelect;

export type CreateBotResult =
  | { ok: true; bot: CreatedBot }
  | { ok: false; status: 400 | 403; error: string; field?: string };

/**
 * Cria o bot do usuário a partir de um corpo não confiável.
 * Erro de validação → 400; limite de bots → 403 (mesmos textos da rota).
 * Falha de banco propaga como exceção para o chamador tratar.
 */
export async function createBotForUser(
  userId: string,
  body: unknown
): Promise<CreateBotResult> {
  const parsed = validateBotCreate(body);
  if (!parsed.ok) {
    return { ok: false, status: 400, error: parsed.error, field: parsed.field };
  }

  const db = getDb();
  const [total] = await db
    .select({ total: count() })
    .from(agents)
    .where(and(eq(agents.userId, userId), eq(agents.kind, BOT_KIND)));
  if (Number(total?.total ?? 0) >= BOT_LIMITS.botsPerUser) {
    return {
      ok: false,
      status: 403,
      error: `Você atingiu o limite de ${BOT_LIMITS.botsPerUser} bots. Arquive bots que não usa mais para liberar espaço.`,
    };
  }

  // Endereço interno corporativo: derivado do nome e único por usuário.
  const existingHandles = await db
    .select({ handle: agents.handle })
    .from(agents)
    .where(and(eq(agents.userId, userId), eq(agents.kind, BOT_KIND)));
  const handle = allocateBotHandle(
    parsed.value.name,
    existingHandles.map((row) => row.handle ?? "").filter(Boolean)
  );

  const now = new Date();
  const inserted = await db
    .insert(agents)
    .values({
      userId,
      kind: BOT_KIND,
      name: parsed.value.name,
      handle,
      description: parsed.value.description,
      avatar: parsed.value.avatar,
      instructions: parsed.value.instructions,
      tools: parsed.value.tools,
      knowledge: parsed.value.knowledge,
      model: parsed.value.model,
      memoryEnabled: parsed.value.memoryEnabled,
      welcomeMessage: parsed.value.welcomeMessage,
      status: parsed.value.status,
      isFavorite: false,
      isArchived: parsed.value.status === "archived",
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  const bot = inserted[0] as CreatedBot | undefined;
  if (!bot) throw new Error("falha ao criar bot: inserção sem retorno");
  return { ok: true, bot };
}
