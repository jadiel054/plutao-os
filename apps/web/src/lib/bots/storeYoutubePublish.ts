/**
 * Publicação no YouTube via API oficial (F5 do executor, servidor).
 *
 * Capability `youtube.publish_short`: OAuth do canal faceless do
 * Jadiel (refresh token + client secret no cofre do bot, client id em
 * metadata), upload resumable (`videos.insert`) do MP4 público da F3,
 * título/descrição com link de afiliado + #publi + marcação de IA
 * (`containsSyntheticMedia` e `hasPaidProductPlacement`, garantidos
 * em código), evidência em `store_publications` (channel='youtube')
 * e evento no feed do Computador.
 *
 * Regras do mandato (validadas aqui, antes do Write Gate), mesmo
 * desenho da F4: só vídeo APROVADO com link e MP4 público https; só
 * canal declarado no cadastro de afiliado do ML; teto diário
 * configurável (padrão 3/dia, America/Sao_Paulo). O `guardWrite`
 * revalida a linha do mandato e grava o gate de auditoria; fora do
 * mandato, recusa explicando.
 *
 * Retomada honesta: a URI da sessão resumable fica em `container_id`
 * antes do PUT dos bytes. Clicar Publicar de novo consulta a sessão:
 * concluída → registra o video id sem duplicar; incompleta → envia só
 * os bytes que faltam; expirada (404) → sessão nova.
 *
 * Quota real (docs do Google, dez/2026): bucket próprio de 100
 * `videos.insert`/dia por projeto; desde 02/11/2026 upload de projeto
 * não auditado não fica mais travado em privado. Agendamento opcional
 * via `publishAt` (vídeo nasce privado e o YouTube publica na hora).
 */
import { and, eq, gte, inArray } from "drizzle-orm";
import { storePublications, storeVideos } from "@plutao/db";
import { getDb } from "@/lib/db";
import { extractSqlState } from "@/lib/runtime/runtimeJobErrors";
import { guardWrite } from "@/lib/connectors/writeGateGuard";
import { getBotCredentialSecretForUse, hasBotCredential } from "./botVault";
import { getActiveBotMandate } from "./botMandate";
import {
  evaluateYoutubeMandate,
  YOUTUBE_PUBLISH_CAPABILITY,
  YOUTUBE_PUBLISH_CAPABILITY_NAME,
  YOUTUBE_PUBLISH_PROVIDER,
  type BotMandateRecord,
} from "./botMandateView";
import { getOrCreateStoreBotAgent } from "./storeChat";
import { emitStoreActivityEvent } from "./storeActivity";
import {
  AI_DISCLOSURE_LINE,
  evaluatePublishEligibility,
  startOfDaySaoPaulo,
  toStorePublicationRecord,
  type StorePublicationRecord,
} from "./storeInstagramPublish";

export const YOUTUBE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const YOUTUBE_UPLOAD_INIT_URL =
  "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status";
export const YOUTUBE_TITLE_MAX_CHARS = 100;
export const YOUTUBE_DESCRIPTION_MAX_CHARS = 5000;
/** Teto honesto do MP4 baixado para a memória do servidor (Short da F3 tem poucos MB). */
export const YOUTUBE_MAX_VIDEO_BYTES = 200 * 1024 * 1024;

function isMissingTableError(error: unknown): boolean {
  if (extractSqlState(error) === "42P01") return true;
  const text = error instanceof Error ? error.message : String(error ?? "");
  return /relation "?(store_publications|bot_mandates|bot_credentials|store_videos)"? does not exist/i.test(
    text
  );
}

// ---------------------------------------------------------------------------
// Lógica pura (testável sem banco/rede)
// ---------------------------------------------------------------------------

/**
 * Título do Short: título do produto limpo, com #Shorts garantido,
 * respeitando o teto de 100 caracteres do YouTube (corta o miolo do
 * produto, nunca a hashtag). Pura.
 */
export function buildYoutubeTitle(productTitle: string): string {
  const base = productTitle.replace(/\s+/g, " ").trim() || "Achado do dia";
  if (/#shorts\b/i.test(base)) return base.slice(0, YOUTUBE_TITLE_MAX_CHARS);
  const suffix = " #Shorts";
  const room = YOUTUBE_TITLE_MAX_CHARS - suffix.length;
  const trimmed = base.length > room ? `${base.slice(0, room - 1).trimEnd()}…` : base;
  return `${trimmed}${suffix}`;
}

/**
 * Descrição do Short: legenda da F1 (já traz #publi e preço datado) +
 * link de afiliado + marcação de IA + #Shorts, garantidos aqui mesmo
 * se a legenda gravada vier incompleta. Teto de 5000 caracteres
 * cortando o miolo, nunca o bloco final. Pura.
 */
export function buildYoutubeDescription(input: {
  caption: string | null;
  productTitle: string;
  affiliateLink: string;
}): string {
  const base = (input.caption?.trim() || input.productTitle.trim()).trim();
  const lines: string[] = [];
  if (!base.includes(input.affiliateLink)) {
    lines.push(`Link do produto: ${input.affiliateLink}`);
  }
  if (!/#publi\b/i.test(base)) lines.push("#publi");
  if (!/gerado com ajuda de IA|conteúdo (gerado|criado) com IA/i.test(base)) {
    lines.push(AI_DISCLOSURE_LINE);
  }
  if (!/#shorts\b/i.test(base)) lines.push("#Shorts");
  const suffix = lines.length ? `\n\n${lines.join("\n")}` : "";
  const room = YOUTUBE_DESCRIPTION_MAX_CHARS - suffix.length;
  const trimmedBase =
    base.length > room ? `${base.slice(0, Math.max(0, room - 1)).trimEnd()}…` : base;
  return `${trimmedBase}${suffix}`.slice(0, YOUTUBE_DESCRIPTION_MAX_CHARS);
}

export type YoutubeCredential = {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  channelHandle: string | null;
};

/**
 * Lê a credencial do cofre no formato da F5: segredo é JSON
 * `{ clientSecret, refreshToken }`, metadata traz `clientId` e o @ do
 * canal. Formato inesperado → null (o chamador explica, sem vazar
 * nada). Pura.
 */
export function parseYoutubeCredential(input: {
  secret: string;
  metadata: Record<string, unknown>;
}): YoutubeCredential | null {
  const clientId =
    typeof input.metadata.clientId === "string" ? input.metadata.clientId.trim() : "";
  if (!clientId) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.secret);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const clientSecret =
    typeof record.clientSecret === "string" ? record.clientSecret.trim() : "";
  const refreshToken =
    typeof record.refreshToken === "string" ? record.refreshToken.trim() : "";
  if (!clientSecret || !refreshToken) return null;
  const channelHandle =
    typeof input.metadata.channelHandle === "string" && input.metadata.channelHandle.trim()
      ? input.metadata.channelHandle.trim().replace(/^@/, "")
      : null;
  return { clientId, clientSecret, refreshToken, channelHandle };
}

/**
 * Valida o `publishAt` opcional: precisa ser instante futuro válido.
 * Devolve o ISO normalizado ou null quando ausente/inválido. Pura.
 */
export function parsePublishAt(value: unknown, now = new Date()): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime()) || date <= now) return null;
  return date.toISOString();
}

/** Permalink público do Short a partir do video id. Pura. */
export function youtubePermalink(videoId: string): string {
  return `https://www.youtube.com/shorts/${videoId}`;
}

// ---------------------------------------------------------------------------
// Cliente YouTube Data API v3 (fetch injetável para teste)
// ---------------------------------------------------------------------------

export type YoutubeFetch = typeof fetch;

export class YoutubeApiError extends Error {
  readonly status: number;
  readonly reason: string | null;
  constructor(message: string, status: number, reason: string | null = null) {
    super(message);
    this.name = "YoutubeApiError";
    this.status = status;
    this.reason = reason;
  }
}

async function readError(response: Response): Promise<YoutubeApiError> {
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  const error = (data.error ?? {}) as Record<string, unknown>;
  const errors = Array.isArray(error.errors) ? (error.errors as Record<string, unknown>[]) : [];
  const reason =
    typeof errors[0]?.reason === "string"
      ? (errors[0].reason as string)
      : typeof error.status === "string"
        ? (error.status as string)
        : null;
  const message =
    typeof error.message === "string" && error.message
      ? error.message
      : typeof data.error_description === "string" && data.error_description
        ? (data.error_description as string)
        : `YouTube API respondeu ${response.status}.`;
  return new YoutubeApiError(message, response.status, reason);
}

/** Troca o refresh token por access token (só no servidor, no uso). */
export async function refreshYoutubeAccessToken(
  fetchImpl: YoutubeFetch,
  credential: YoutubeCredential
): Promise<string> {
  const response = await fetchImpl(YOUTUBE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: credential.clientId,
      client_secret: credential.clientSecret,
      refresh_token: credential.refreshToken,
      grant_type: "refresh_token",
    }).toString(),
  });
  if (!response.ok) throw await readError(response);
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (typeof data.access_token !== "string" || !data.access_token) {
    throw new YoutubeApiError("Google não devolveu access token.", response.status);
  }
  return data.access_token;
}

export type YoutubeVideoMetadata = {
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  publishAt: string | null;
};

/** Corpo do videos.insert com as marcações obrigatórias garantidas. Pura. */
export function buildYoutubeInsertBody(metadata: YoutubeVideoMetadata): Record<string, unknown> {
  return {
    snippet: {
      title: metadata.title,
      description: metadata.description,
      tags: metadata.tags,
      categoryId: metadata.categoryId,
      defaultLanguage: "pt-BR",
    },
    status: {
      // Com publishAt o vídeo nasce privado e o YouTube publica na hora.
      privacyStatus: metadata.publishAt ? "private" : "public",
      ...(metadata.publishAt ? { publishAt: metadata.publishAt } : {}),
      selfDeclaredMadeForKids: false,
      containsSyntheticMedia: true,
      hasPaidProductPlacement: true,
    },
  };
}

/** Abre a sessão resumable; devolve a URI da sessão (header Location). */
export async function initYoutubeUploadSession(
  fetchImpl: YoutubeFetch,
  input: { accessToken: string; metadata: YoutubeVideoMetadata; sizeBytes: number }
): Promise<string> {
  const response = await fetchImpl(YOUTUBE_UPLOAD_INIT_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.accessToken}`,
      "Content-Type": "application/json",
      "X-Upload-Content-Type": "video/mp4",
      "X-Upload-Content-Length": String(input.sizeBytes),
    },
    body: JSON.stringify(buildYoutubeInsertBody(input.metadata)),
  });
  if (!response.ok) throw await readError(response);
  const location = response.headers.get("location");
  if (!location) {
    throw new YoutubeApiError("YouTube não devolveu a sessão de upload.", response.status);
  }
  return location;
}

export type YoutubeUploadOutcome =
  | { state: "complete"; videoId: string }
  | { state: "incomplete"; receivedBytes: number }
  | { state: "session_expired" };

function parseRangeReceived(rangeHeader: string | null): number {
  // "bytes=0-12345" → 12346 bytes recebidos.
  const match = rangeHeader?.match(/bytes=0-(\d+)/);
  return match ? Number(match[1]) + 1 : 0;
}

async function outcomeFromResponse(response: Response): Promise<YoutubeUploadOutcome> {
  if (response.status === 200 || response.status === 201) {
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (typeof data.id === "string" && data.id) {
      return { state: "complete", videoId: data.id };
    }
    throw new YoutubeApiError("YouTube concluiu o upload sem devolver o id.", response.status);
  }
  if (response.status === 308) {
    return { state: "incomplete", receivedBytes: parseRangeReceived(response.headers.get("range")) };
  }
  if (response.status === 404) return { state: "session_expired" };
  throw await readError(response);
}

/** Consulta o estado de uma sessão resumable existente (retomada). */
export async function queryYoutubeUploadSession(
  fetchImpl: YoutubeFetch,
  input: { accessToken: string; sessionUri: string; sizeBytes: number }
): Promise<YoutubeUploadOutcome> {
  const response = await fetchImpl(input.sessionUri, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${input.accessToken}`,
      "Content-Range": `bytes */${input.sizeBytes}`,
    },
  });
  return outcomeFromResponse(response);
}

/** Envia bytes (do offset indicado) para a sessão resumable. */
export async function uploadYoutubeBytes(
  fetchImpl: YoutubeFetch,
  input: {
    accessToken: string;
    sessionUri: string;
    bytes: Uint8Array;
    offset?: number;
  }
): Promise<YoutubeUploadOutcome> {
  const offset = input.offset ?? 0;
  const chunk = offset > 0 ? input.bytes.subarray(offset) : input.bytes;
  const response = await fetchImpl(input.sessionUri, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${input.accessToken}`,
      "Content-Type": "video/mp4",
      "Content-Range": `bytes ${offset}-${input.bytes.length - 1}/${input.bytes.length}`,
    },
    body: chunk as BodyInit,
  });
  return outcomeFromResponse(response);
}

/** Baixa o MP4 público (GitHub Releases) com teto de tamanho honesto. */
export async function downloadPublicMp4(
  fetchImpl: YoutubeFetch,
  videoUrl: string
): Promise<Uint8Array> {
  const response = await fetchImpl(videoUrl);
  if (!response.ok) {
    throw new YoutubeApiError(
      `Não consegui baixar o MP4 público (HTTP ${response.status}).`,
      response.status
    );
  }
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > YOUTUBE_MAX_VIDEO_BYTES) {
    throw new YoutubeApiError("MP4 grande demais para publicar por aqui.", 413);
  }
  const buffer = new Uint8Array(await response.arrayBuffer());
  if (buffer.length === 0) {
    throw new YoutubeApiError("MP4 público veio vazio.", 502);
  }
  if (buffer.length > YOUTUBE_MAX_VIDEO_BYTES) {
    throw new YoutubeApiError("MP4 grande demais para publicar por aqui.", 413);
  }
  return buffer;
}

// ---------------------------------------------------------------------------
// Contagem do teto
// ---------------------------------------------------------------------------

/** Publicações YouTube de hoje (SP) que contam para o teto. */
export async function countYoutubePublicationsToday(now = new Date()): Promise<number> {
  try {
    const db = getDb();
    const rows = await db
      .select({ id: storePublications.id })
      .from(storePublications)
      .where(
        and(
          eq(storePublications.channel, "youtube"),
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

export type PublishYoutubeResult =
  | {
      ok: true;
      state: "published" | "publishing";
      publication: StorePublicationRecord;
      message: string;
    }
  | { ok: false; code: string; message: string };

type StorePublicationRow = typeof storePublications.$inferSelect;

/**
 * Publica (ou retoma) o Short de um vídeo aprovado. Nunca lança por
 * falha de domínio/API: devolve código+mensagem para o painel e
 * registra a evidência. `fetchImpl` injetável para teste.
 */
export async function publishStoreVideoToYoutube(input: {
  userId: string;
  videoId: string;
  publishAt?: string | null;
  fetchImpl?: YoutubeFetch;
}): Promise<PublishYoutubeResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const db = getDb();
  const publishAt = parsePublishAt(input.publishAt ?? null);
  if (input.publishAt && !publishAt) {
    return {
      ok: false,
      code: "PUBLISH_AT_INVALID",
      message: "Horário de agendamento inválido — precisa ser um instante futuro.",
    };
  }

  // 1) Vídeo + elegibilidade (mesma regra da F4).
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

  // 2) Já publicado? Não duplica. Em andamento? Retoma a sessão.
  let existing: StorePublicationRow | undefined;
  try {
    const rows = await db
      .select()
      .from(storePublications)
      .where(
        and(
          eq(storePublications.videoId, input.videoId),
          eq(storePublications.channel, "youtube")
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
      message: "Este vídeo já foi publicado no YouTube — não publico de novo para não duplicar.",
    };
  }
  const resuming = existing?.state === "publishing" && !!existing.containerId;

  // 3) Mandato (teto/declarado) — retomada não conta de novo no teto.
  const mandateListing = await getActiveBotMandate(input.userId, YOUTUBE_PUBLISH_CAPABILITY);
  if (!mandateListing.tableExists) {
    return {
      ok: false,
      code: "TABLE_MISSING",
      message: "Mandatos ainda não ativados (migration 0051 aguardando aplicação).",
    };
  }
  const mandate: BotMandateRecord | null = mandateListing.mandate;
  const publishedToday = await countYoutubePublicationsToday();
  const mandateCheck = evaluateYoutubeMandate({
    mandate,
    publishedToday: resuming ? Math.max(0, publishedToday - 1) : publishedToday,
  });
  if (!mandateCheck.ok) return mandateCheck;

  // 4) Credencial OAuth do cofre (único caminho de leitura do segredo).
  if (!(await hasBotCredential(input.userId, "youtube_publish"))) {
    return {
      ok: false,
      code: "CREDENTIAL_MISSING",
      message:
        "Credencial do YouTube ainda não está no cofre. Siga o roteiro da F5, autorize o canal uma vez e cole Client ID, Client Secret e refresh token na aba Cofre — nunca no chat.",
    };
  }
  const stored = await getBotCredentialSecretForUse(input.userId, "youtube_publish");
  const credential = stored ? parseYoutubeCredential(stored) : null;
  if (!credential) {
    return {
      ok: false,
      code: "CREDENTIAL_INVALID",
      message:
        "A credencial do YouTube no cofre está incompleta (Client ID, Client Secret e refresh token). Salve de novo na aba Cofre seguindo o roteiro da F5.",
    };
  }
  const channelLabel =
    mandate?.constraints.accountUsername ?? credential.channelHandle ?? "canal do YouTube";

  // 5) Write Gate com mandato (auditoria; guard revalida a linha).
  const bot = await getOrCreateStoreBotAgent(input.userId);
  const title = buildYoutubeTitle(video.productTitle);
  const description = buildYoutubeDescription({
    caption: video.caption,
    productTitle: video.productTitle,
    affiliateLink: video.affiliateLink,
  });
  const gate = await guardWrite({
    userId: input.userId,
    provider: YOUTUBE_PUBLISH_PROVIDER,
    capability: YOUTUBE_PUBLISH_CAPABILITY_NAME,
    target: `youtube:${channelLabel}`,
    summary: `Publicar Short no YouTube: ${video.productTitle.slice(0, 120)}`,
    payload: {
      videoId: video.id,
      channelHandle: credential.channelHandle,
      accountUsername: mandate?.constraints.accountUsername ?? null,
      videoUrl: video.videoUrl,
      title,
      descriptionPreview: description.slice(0, 280),
      publishAt,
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
        accountId: channelLabel,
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
        channel: "youtube",
        state: "publishing",
        accountId: channelLabel,
        gateId: gate.gateId,
        mandateId: mandate?.id ?? null,
      })
      .returning();
    publicationRow = inserted[0];
  }
  const runKey = `publish-youtube-${video.id}`;
  await emitStoreActivityEvent({
    runKey,
    slot: "youtube",
    kind: "youtube_publish_started",
    title: resuming
      ? `Retomando publicação no YouTube: ${video.productTitle.slice(0, 80)}`
      : `Publicando no YouTube: ${video.productTitle.slice(0, 80)}`,
    detail: { videoId: video.id, channel: channelLabel },
  });

  const fail = async (message: string): Promise<PublishYoutubeResult> => {
    await db
      .update(storePublications)
      .set({ state: "failed", error: message.slice(0, 500), updatedAt: new Date() })
      .where(eq(storePublications.id, publicationRow.id));
    await gate.finalize({ ok: false, error: message.slice(0, 500) }).catch(() => {});
    await emitStoreActivityEvent({
      runKey,
      slot: "youtube",
      kind: "youtube_publish_failed",
      title: `Publicação no YouTube falhou: ${video.productTitle.slice(0, 80)}`,
      detail: { videoId: video.id, error: message.slice(0, 200) },
    });
    return {
      ok: false,
      code: "PUBLISH_FAILED",
      message: `Não consegui publicar: ${message} A fila segue normal; corrija e clique Publicar de novo.`,
    };
  };

  const complete = async (youtubeVideoId: string): Promise<PublishYoutubeResult> => {
    const permalink = youtubePermalink(youtubeVideoId);
    const publishedAt = new Date();
    const updated = await db
      .update(storePublications)
      .set({
        state: "published",
        mediaId: youtubeVideoId,
        permalink,
        error: null,
        publishedAt,
        updatedAt: publishedAt,
      })
      .where(eq(storePublications.id, publicationRow.id))
      .returning();
    await gate
      .finalize({ ok: true, output: JSON.stringify({ videoId: youtubeVideoId, permalink }) })
      .catch(() => {});
    await emitStoreActivityEvent({
      runKey,
      slot: "youtube",
      kind: "youtube_publish_finished",
      title: publishAt
        ? `Short agendado no YouTube: ${video.productTitle.slice(0, 80)}`
        : `Short publicado no YouTube: ${video.productTitle.slice(0, 80)}`,
      detail: { videoId: video.id, youtubeVideoId, permalink },
    });
    return {
      ok: true,
      state: "published",
      publication: toStorePublicationRecord(updated[0]),
      message: publishAt
        ? `Short enviado e agendado para ${new Date(publishAt).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}: ${permalink}`
        : `Short publicado: ${permalink}`,
    };
  };

  try {
    // 7) Access token + MP4 público.
    const accessToken = await refreshYoutubeAccessToken(fetchImpl, credential);
    const bytes = await downloadPublicMp4(fetchImpl, video.videoUrl as string);

    // 8) Sessão resumable: retoma a existente ou abre uma nova.
    let sessionUri = resuming ? (existing?.containerId as string) : null;
    let offset = 0;
    if (sessionUri) {
      const status = await queryYoutubeUploadSession(fetchImpl, {
        accessToken,
        sessionUri,
        sizeBytes: bytes.length,
      });
      if (status.state === "complete") return complete(status.videoId);
      if (status.state === "session_expired") {
        sessionUri = null;
      } else {
        offset = status.receivedBytes;
      }
    }
    if (!sessionUri) {
      sessionUri = await initYoutubeUploadSession(fetchImpl, {
        accessToken,
        metadata: {
          title,
          description,
          tags: ["Shorts", "achadinhos", "mercado livre"],
          // 22 = People & Blogs; categoria genérica e honesta p/ achado.
          categoryId: "22",
          publishAt,
        },
        sizeBytes: bytes.length,
      });
      offset = 0;
      await db
        .update(storePublications)
        .set({ containerId: sessionUri, updatedAt: new Date() })
        .where(eq(storePublications.id, publicationRow.id));
    }

    // 9) PUT dos bytes (ou do restante, na retomada).
    const outcome = await uploadYoutubeBytes(fetchImpl, {
      accessToken,
      sessionUri,
      bytes,
      offset,
    });
    if (outcome.state === "complete") return complete(outcome.videoId);
    if (outcome.state === "session_expired") {
      return fail("sessão de upload expirou no YouTube. Clique Publicar de novo para abrir outra.");
    }
    // Incompleto: fica `publishing` com a sessão salva para retomar.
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
        "Upload ainda incompleto no YouTube. Clique Publicar de novo para continuar de onde parou — não duplica.",
    };
  } catch (error) {
    const message =
      error instanceof YoutubeApiError
        ? error.reason === "quotaExceeded" || error.reason === "uploadLimitExceeded"
          ? "quota diária de uploads do projeto Google atingida — amanhã libera de novo."
          : error.status === 401 || error.reason === "invalid_grant"
            ? "autorização do YouTube expirada ou revogada — autorize o canal de novo e cole o refresh token no cofre (aba Cofre)."
            : error.message
        : error instanceof Error
          ? error.message
          : "erro desconhecido";
    return fail(message);
  }
}
