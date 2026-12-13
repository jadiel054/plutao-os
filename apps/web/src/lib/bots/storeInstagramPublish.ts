/**
 * Publicação no Instagram via API oficial (F4 do executor, servidor).
 *
 * Capability `meta.instagram_publish_reel`: container de mídia a partir
 * da URL pública do MP4 (GitHub Releases, F3) + legenda da F1
 * (garantindo #publi, link de afiliado e marcação de IA), poll do
 * container até FINISHED, `media_publish` e evidência registrada
 * (media id, permalink, horário, gate, mandato) em
 * `store_publications` + evento no feed do Computador.
 *
 * Regras do mandato (validadas aqui, antes do Write Gate):
 *  - só vídeo APROVADO, com link de afiliado e MP4 público https;
 *  - só conta declarada no cadastro de afiliado do ML;
 *  - teto diário configurável (padrão 3/dia, America/Sao_Paulo);
 *  - token do Meta só do cofre do bot, decifrado no servidor no uso —
 *    nunca no cliente, log, payload do gate ou contexto de modelo.
 * O `guardWrite` revalida a linha do mandato e grava o gate de
 * auditoria; fora do mandato, a publicação é recusada explicando.
 *
 * Retomada honesta: se o processamento do container passar do tempo da
 * requisição, a linha fica `publishing` com o `container_id` e clicar
 * Publicar de novo continua do mesmo container — sem post duplicado.
 * Falha vira `failed` com erro legível e não derruba a fila.
 */
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { storePublications, storeVideos } from "@plutao/db";
import { getDb } from "@/lib/db";
import { extractSqlState } from "@/lib/runtime/runtimeJobErrors";
import { guardWrite } from "@/lib/connectors/writeGateGuard";
import { getBotCredentialSecretForUse, hasBotCredential } from "./botVault";
import { getActiveBotMandate } from "./botMandate";
import {
  evaluateInstagramMandate,
  INSTAGRAM_PUBLISH_CAPABILITY_NAME,
  INSTAGRAM_PUBLISH_PROVIDER,
  type BotMandateRecord,
} from "./botMandateView";
import { getOrCreateStoreBotAgent } from "./storeChat";
import { emitStoreActivityEvent } from "./storeActivity";

export const INSTAGRAM_GRAPH_BASE_URL = "https://graph.facebook.com/v21.0";
export const INSTAGRAM_CAPTION_MAX_CHARS = 2200;
export const AI_DISCLOSURE_LINE = "Vídeo gerado com ajuda de IA a partir de fotos do anúncio.";

function isMissingTableError(error: unknown): boolean {
  if (extractSqlState(error) === "42P01") return true;
  const text = error instanceof Error ? error.message : String(error ?? "");
  return /relation "?(store_publications|bot_mandates|bot_credentials)"? does not exist/i.test(text);
}

// ---------------------------------------------------------------------------
// Lógica pura (testável sem banco/rede)
// ---------------------------------------------------------------------------

export type PublishEligibilityVideo = {
  state: string;
  videoUrl: string | null;
  affiliateLink: string | null;
  caption: string | null;
  productTitle: string;
};

export type PublishEligibility =
  | { ok: true }
  | { ok: false; code: string; message: string };

/** Elegibilidade do item: aprovado + link + MP4 público. Pura. */
export function evaluatePublishEligibility(
  video: PublishEligibilityVideo
): PublishEligibility {
  if (video.state !== "approved") {
    return {
      ok: false,
      code: "VIDEO_NOT_APPROVED",
      message: "Só vídeo aprovado publica. Aprove o vídeo na fila antes de publicar.",
    };
  }
  if (!video.affiliateLink?.trim()) {
    return {
      ok: false,
      code: "AFFILIATE_LINK_MISSING",
      message: "Item sem link de afiliado — sem link não há comissão. Cole o link na fila primeiro.",
    };
  }
  if (!video.videoUrl || !/^https:\/\//i.test(video.videoUrl)) {
    return {
      ok: false,
      code: "VIDEO_URL_MISSING",
      message: "Vídeo ainda sem MP4 público (GitHub Releases). Aguarde a geração terminar.",
    };
  }
  return { ok: true };
}

/**
 * Legenda final da publicação: base da F1 (já traz #publi e preço
 * datado) + link de afiliado + marcação de IA, garantidos aqui mesmo
 * se a legenda gravada vier incompleta. Respeita o teto de 2200
 * caracteres do Instagram cortando o miolo, nunca o #publi/link/IA.
 * Pura.
 */
export function buildInstagramCaption(input: {
  caption: string | null;
  productTitle: string;
  affiliateLink: string;
}): string {
  const base = (input.caption?.trim() || input.productTitle.trim()).trim();
  const lines: string[] = [];
  if (!/#publi\b/i.test(base)) lines.push("#publi");
  if (!base.includes(input.affiliateLink)) {
    lines.push(`Link do produto: ${input.affiliateLink}`);
  }
  if (!/gerado com ajuda de IA|conteúdo (gerado|criado) com IA/i.test(base)) {
    lines.push(AI_DISCLOSURE_LINE);
  }
  const suffix = lines.length ? `\n\n${lines.join("\n")}` : "";
  const room = INSTAGRAM_CAPTION_MAX_CHARS - suffix.length;
  const trimmedBase = base.length > room ? `${base.slice(0, Math.max(0, room - 1)).trimEnd()}…` : base;
  return `${trimmedBase}${suffix}`.slice(0, INSTAGRAM_CAPTION_MAX_CHARS);
}

/**
 * Início do dia em America/Sao_Paulo como instante UTC — base do teto
 * diário do mandato. Brasil sem horário de verão desde 2019 (-03:00
 * fixo), mas calculamos pelo Intl para não depender disso. Pura.
 */
export function startOfDaySaoPaulo(now: Date): Date {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "01";
  const dateStr = `${get("year")}-${get("month")}-${get("day")}`;
  // Offset do fuso naquele dia: diferença entre meia-noite local e UTC.
  const asUtc = new Date(`${dateStr}T00:00:00Z`);
  const local = new Date(
    asUtc.toLocaleString("en-US", { timeZone: "America/Sao_Paulo" })
  );
  const offsetMs = asUtc.getTime() - local.getTime();
  return new Date(asUtc.getTime() + offsetMs);
}

// ---------------------------------------------------------------------------
// Cliente Graph API (fetch injetável para teste)
// ---------------------------------------------------------------------------

export type GraphFetch = typeof fetch;

export class InstagramGraphError extends Error {
  readonly status: number;
  readonly graphCode: number | null;
  constructor(message: string, status: number, graphCode: number | null) {
    super(message);
    this.name = "InstagramGraphError";
    this.status = status;
    this.graphCode = graphCode;
  }
}

async function graphRequest(
  fetchImpl: GraphFetch,
  path: string,
  token: string,
  init: { method: "GET" | "POST"; form?: Record<string, string> }
): Promise<Record<string, unknown>> {
  const response = await fetchImpl(`${INSTAGRAM_GRAPH_BASE_URL}${path}`, {
    method: init.method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
    },
    body: init.form ? new URLSearchParams(init.form).toString() : undefined,
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const error = (data.error ?? {}) as Record<string, unknown>;
    const message =
      typeof error.message === "string" && error.message
        ? error.message
        : `Graph API respondeu ${response.status}.`;
    throw new InstagramGraphError(
      message,
      response.status,
      typeof error.code === "number" ? error.code : null
    );
  }
  return data;
}

/** Cria o container de Reel a partir do MP4 público. */
export async function createReelContainer(
  fetchImpl: GraphFetch,
  input: { igUserId: string; token: string; videoUrl: string; caption: string }
): Promise<string> {
  const data = await graphRequest(fetchImpl, `/${input.igUserId}/media`, input.token, {
    method: "POST",
    form: {
      media_type: "REELS",
      video_url: input.videoUrl,
      caption: input.caption,
      share_to_feed: "true",
    },
  });
  if (typeof data.id !== "string" || !data.id) {
    throw new InstagramGraphError("Graph API não devolveu o container de mídia.", 200, null);
  }
  return data.id;
}

export type ContainerStatus = "IN_PROGRESS" | "FINISHED" | "ERROR" | "EXPIRED" | "PUBLISHED";

export async function getContainerStatus(
  fetchImpl: GraphFetch,
  input: { containerId: string; token: string }
): Promise<ContainerStatus> {
  const data = await graphRequest(
    fetchImpl,
    `/${input.containerId}?fields=status_code`,
    input.token,
    { method: "GET" }
  );
  const status = typeof data.status_code === "string" ? data.status_code : "";
  if (
    status === "IN_PROGRESS" ||
    status === "FINISHED" ||
    status === "ERROR" ||
    status === "EXPIRED" ||
    status === "PUBLISHED"
  ) {
    return status;
  }
  return "IN_PROGRESS";
}

/** Publica o container pronto; devolve o media id. */
export async function publishContainer(
  fetchImpl: GraphFetch,
  input: { igUserId: string; token: string; containerId: string }
): Promise<string> {
  const data = await graphRequest(
    fetchImpl,
    `/${input.igUserId}/media_publish`,
    input.token,
    { method: "POST", form: { creation_id: input.containerId } }
  );
  if (typeof data.id !== "string" || !data.id) {
    throw new InstagramGraphError("Graph API não devolveu o id da publicação.", 200, null);
  }
  return data.id;
}

/** Permalink da publicação (evidência). Best-effort: null se falhar. */
export async function getMediaPermalink(
  fetchImpl: GraphFetch,
  input: { mediaId: string; token: string }
): Promise<string | null> {
  try {
    const data = await graphRequest(
      fetchImpl,
      `/${input.mediaId}?fields=permalink`,
      input.token,
      { method: "GET" }
    );
    return typeof data.permalink === "string" && data.permalink ? data.permalink : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Publicações registradas (leitura para o painel + contagem do teto)
// ---------------------------------------------------------------------------

export type StorePublicationRecord = {
  id: string;
  videoId: string;
  channel: string;
  state: string;
  accountId: string | null;
  mediaId: string | null;
  permalink: string | null;
  error: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

type StorePublicationRow = typeof storePublications.$inferSelect;

export function toStorePublicationRecord(row: StorePublicationRow): StorePublicationRecord {
  return {
    id: row.id,
    videoId: row.videoId,
    channel: row.channel,
    state: row.state,
    accountId: row.accountId,
    mediaId: row.mediaId,
    permalink: row.permalink,
    error: row.error,
    publishedAt:
      row.publishedAt instanceof Date ? row.publishedAt.toISOString() : row.publishedAt,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
  };
}

export async function listStorePublications(
  limit = 100
): Promise<{ tableExists: boolean; publications: StorePublicationRecord[] }> {
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(storePublications)
      .orderBy(desc(storePublications.createdAt))
      .limit(Math.min(200, Math.max(1, Math.floor(limit) || 100)));
    return { tableExists: true, publications: rows.map(toStorePublicationRecord) };
  } catch (error) {
    if (isMissingTableError(error)) return { tableExists: false, publications: [] };
    throw error;
  }
}

/** Publicações Instagram de hoje (SP) que contam para o teto. */
export async function countInstagramPublicationsToday(now = new Date()): Promise<number> {
  try {
    const db = getDb();
    const rows = await db
      .select({ id: storePublications.id })
      .from(storePublications)
      .where(
        and(
          eq(storePublications.channel, "instagram"),
          inArray(storePublications.state, ["published", "publishing"]),
          gte(storePublications.createdAt, startOfDaySaoPaulo(now))
        )
      );
    return rows.length;
  } catch (error) {
    if (isMissingTableError(error)) return 0;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Orquestração da publicação
// ---------------------------------------------------------------------------

export type PublishStoreVideoResult =
  | {
      ok: true;
      state: "published" | "publishing";
      publication: StorePublicationRecord;
      message: string;
    }
  | { ok: false; code: string; message: string };

const CONTAINER_POLL_INTERVAL_MS = 5_000;
const CONTAINER_POLL_TIMEOUT_MS = 240_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Publica (ou retoma) o Reel de um vídeo aprovado. Nunca lança por
 * falha de domínio/Graph: devolve código+mensagem para o painel e
 * registra a evidência. `fetchImpl`/`poll` injetáveis para teste.
 */
export async function publishStoreVideoToInstagram(input: {
  userId: string;
  videoId: string;
  fetchImpl?: GraphFetch;
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
}): Promise<PublishStoreVideoResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const db = getDb();

  // 1) Vídeo + elegibilidade.
  let video: typeof storeVideos.$inferSelect | undefined;
  try {
    const rows = await db
      .select()
      .from(storeVideos)
      .where(eq(storeVideos.id, input.videoId))
      .limit(1);
    video = rows[0];
  } catch (error) {
    if (isMissingTableError(error)) {
      return {
        ok: false,
        code: "TABLE_MISSING",
        message: "Publicação ainda não ativada (migration 0051 aguardando aplicação).",
      };
    }
    throw error;
  }
  if (!video) {
    return { ok: false, code: "VIDEO_NOT_FOUND", message: "Vídeo não encontrado na fila." };
  }
  const eligibility = evaluatePublishEligibility(video);
  if (!eligibility.ok) return eligibility;

  // 2) Já publicado? Não duplica. Em andamento? Retoma o container.
  let existing: StorePublicationRow | undefined;
  try {
    const rows = await db
      .select()
      .from(storePublications)
      .where(
        and(
          eq(storePublications.videoId, input.videoId),
          eq(storePublications.channel, "instagram")
        )
      )
      .limit(1);
    existing = rows[0];
  } catch (error) {
    if (isMissingTableError(error)) {
      return {
        ok: false,
        code: "TABLE_MISSING",
        message: "Publicação ainda não ativada (migration 0051 aguardando aplicação).",
      };
    }
    throw error;
  }
  if (existing?.state === "published") {
    return {
      ok: false,
      code: "ALREADY_PUBLISHED",
      message: "Este vídeo já foi publicado no Instagram — não publico de novo para não duplicar.",
    };
  }
  const resuming = existing?.state === "publishing" && !!existing.containerId;

  // 3) Mandato (teto/declarada) — retomada não conta de novo no teto
  //    porque a linha `publishing` já entrou na contagem do dia.
  const mandateListing = await getActiveBotMandate(input.userId);
  if (!mandateListing.tableExists) {
    return {
      ok: false,
      code: "TABLE_MISSING",
      message: "Mandatos ainda não ativados (migration 0051 aguardando aplicação).",
    };
  }
  const mandate: BotMandateRecord | null = mandateListing.mandate;
  const publishedToday = await countInstagramPublicationsToday();
  const mandateCheck = evaluateInstagramMandate({
    mandate,
    publishedToday: resuming ? Math.max(0, publishedToday - 1) : publishedToday,
  });
  if (!mandateCheck.ok) return mandateCheck;

  // 4) Token do cofre (único caminho de leitura do segredo).
  if (!(await hasBotCredential(input.userId, "instagram_publish"))) {
    return {
      ok: false,
      code: "CREDENTIAL_MISSING",
      message:
        "Token do Meta ainda não está no cofre. Siga o roteiro da F4, gere o token e cole na aba Cofre — nunca no chat.",
    };
  }
  const credential = await getBotCredentialSecretForUse(input.userId, "instagram_publish");
  if (!credential) {
    return {
      ok: false,
      code: "CREDENTIAL_MISSING",
      message: "Credencial de publicação não encontrada no cofre.",
    };
  }
  const igUserId =
    typeof credential.metadata.igUserId === "string" ? credential.metadata.igUserId : "";
  if (!/^\d{5,30}$/.test(igUserId)) {
    return {
      ok: false,
      code: "IG_USER_ID_MISSING",
      message:
        "A credencial do cofre está sem o ID da conta profissional. Salve de novo na aba Cofre informando o ID.",
    };
  }

  // 5) Write Gate com mandato (auditoria; guard revalida a linha).
  const bot = await getOrCreateStoreBotAgent(input.userId);
  const caption = buildInstagramCaption({
    caption: video.caption,
    productTitle: video.productTitle,
    affiliateLink: video.affiliateLink,
  });
  const gate = await guardWrite({
    userId: input.userId,
    provider: INSTAGRAM_PUBLISH_PROVIDER,
    capability: INSTAGRAM_PUBLISH_CAPABILITY_NAME,
    target: `instagram:${igUserId}`,
    summary: `Publicar Reel no Instagram: ${video.productTitle.slice(0, 120)}`,
    payload: {
      videoId: video.id,
      igUserId,
      accountUsername: mandate?.constraints.accountUsername ?? null,
      videoUrl: video.videoUrl,
      captionPreview: caption.slice(0, 280),
      mandateId: mandate?.id ?? null,
      botId: bot.id,
      decidedBy: "mandate",
      resuming,
    },
    botId: bot.id,
    mandateId: mandate?.id ?? null,
  });
  if (gate.kind === "refused") {
    return { ok: false, code: gate.code, message: gate.error };
  }
  if (gate.kind === "gate_pending") {
    return {
      ok: false,
      code: "GATE_PENDING",
      message:
        "Publicação aguardando aprovação no card do Write Gate. Aprove por lá e clique Publicar de novo.",
    };
  }

  // 6) Linha de publicação (cria ou reusa) + evento no feed.
  const now = new Date();
  let publicationRow: StorePublicationRow;
  if (existing) {
    const updated = await db
      .update(storePublications)
      .set({
        state: "publishing",
        accountId: igUserId,
        gateId: gate.gateId,
        mandateId: mandate?.id ?? null,
        error: null,
        updatedAt: now,
      })
      .where(eq(storePublications.id, existing.id))
      .returning();
    publicationRow = updated[0];
  } else {
    const inserted = await db
      .insert(storePublications)
      .values({
        videoId: video.id,
        channel: "instagram",
        state: "publishing",
        accountId: igUserId,
        gateId: gate.gateId,
        mandateId: mandate?.id ?? null,
      })
      .returning();
    publicationRow = inserted[0];
  }
  const runKey = `publish-${video.id}`;
  await emitStoreActivityEvent({
    runKey,
    slot: "instagram",
    kind: "instagram_publish_started",
    title: resuming
      ? `Retomando publicação no Instagram: ${video.productTitle.slice(0, 80)}`
      : `Publicando no Instagram: ${video.productTitle.slice(0, 80)}`,
    detail: { videoId: video.id, igUserId },
  });

  const fail = async (message: string): Promise<PublishStoreVideoResult> => {
    await db
      .update(storePublications)
      .set({ state: "failed", error: message.slice(0, 500), updatedAt: new Date() })
      .where(eq(storePublications.id, publicationRow.id));
    await gate.finalize({ ok: false, error: message.slice(0, 500) }).catch(() => {});
    await emitStoreActivityEvent({
      runKey,
      slot: "instagram",
      kind: "instagram_publish_failed",
      title: `Publicação no Instagram falhou: ${video.productTitle.slice(0, 80)}`,
      detail: { videoId: video.id, error: message.slice(0, 200) },
    });
    return {
      ok: false,
      code: "PUBLISH_FAILED",
      message: `Não consegui publicar: ${message} A fila segue normal; corrija e clique Publicar de novo.`,
    };
  };

  try {
    // 7) Container (novo ou retomado) + poll até FINISHED.
    let containerId = resuming ? (existing?.containerId as string) : null;
    if (!containerId) {
      containerId = await createReelContainer(fetchImpl, {
        igUserId,
        token: credential.secret,
        videoUrl: video.videoUrl as string,
        caption,
      });
      await db
        .update(storePublications)
        .set({ containerId, updatedAt: new Date() })
        .where(eq(storePublications.id, publicationRow.id));
    }
    const pollIntervalMs = input.pollIntervalMs ?? CONTAINER_POLL_INTERVAL_MS;
    const pollTimeoutMs = input.pollTimeoutMs ?? CONTAINER_POLL_TIMEOUT_MS;
    const deadline = Date.now() + pollTimeoutMs;
    let status = await getContainerStatus(fetchImpl, {
      containerId,
      token: credential.secret,
    });
    while (status === "IN_PROGRESS" && Date.now() < deadline) {
      await sleep(pollIntervalMs);
      status = await getContainerStatus(fetchImpl, {
        containerId,
        token: credential.secret,
      });
    }
    if (status === "IN_PROGRESS") {
      // Processamento longo: fica `publishing` com o container salvo.
      const rows = await db
        .select()
        .from(storePublications)
        .where(eq(storePublications.id, publicationRow.id))
        .limit(1);
      return {
        ok: true,
        state: "publishing",
        publication: toStorePublicationRecord(rows[0]),
        message:
          "Instagram ainda processando o vídeo. Clique Publicar de novo em alguns minutos para concluir — não duplica.",
      };
    }
    if (status !== "FINISHED" && status !== "PUBLISHED") {
      return fail(
        status === "EXPIRED"
          ? "container de mídia expirou no Instagram."
          : "Instagram recusou o processamento do vídeo (container com erro)."
      );
    }

    // 8) Publish + evidência.
    const mediaId =
      status === "PUBLISHED"
        ? (publicationRow.mediaId ?? containerId)
        : await publishContainer(fetchImpl, {
            igUserId,
            token: credential.secret,
            containerId,
          });
    const permalink = await getMediaPermalink(fetchImpl, {
      mediaId,
      token: credential.secret,
    });
    const publishedAt = new Date();
    const updated = await db
      .update(storePublications)
      .set({
        state: "published",
        mediaId,
        permalink,
        error: null,
        publishedAt,
        updatedAt: publishedAt,
      })
      .where(eq(storePublications.id, publicationRow.id))
      .returning();
    await gate
      .finalize({ ok: true, output: JSON.stringify({ mediaId, permalink }) })
      .catch(() => {});
    await emitStoreActivityEvent({
      runKey,
      slot: "instagram",
      kind: "instagram_publish_finished",
      title: `Reel publicado no Instagram: ${video.productTitle.slice(0, 80)}`,
      detail: { videoId: video.id, mediaId, permalink: permalink ?? "" },
    });
    return {
      ok: true,
      state: "published",
      publication: toStorePublicationRecord(updated[0]),
      message: permalink
        ? `Reel publicado: ${permalink}`
        : "Reel publicado no Instagram (permalink ainda não devolvido pela API).",
    };
  } catch (error) {
    const message =
      error instanceof InstagramGraphError
        ? error.graphCode === 190
          ? "token do Meta expirado ou inválido — gere um novo e cole no cofre (aba Cofre)."
          : error.message
        : error instanceof Error
          ? error.message
          : "erro desconhecido";
    return fail(message);
  }
}
