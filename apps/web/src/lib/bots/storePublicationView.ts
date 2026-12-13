/**
 * Publicações da fila (F4) — tipos e parser client-safe para o painel.
 * A evidência (media id, permalink, horário) vem de
 * GET /api/bots/store/publications; nunca contém token.
 */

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

export type StorePublicationsPayload = {
  tableExists: boolean;
  publications: StorePublicationRecord[];
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parsePublication(value: unknown): StorePublicationRecord | null {
  const raw = asRecord(value);
  if (!raw || typeof raw.id !== "string" || typeof raw.videoId !== "string") return null;
  return {
    id: raw.id,
    videoId: raw.videoId,
    channel: typeof raw.channel === "string" ? raw.channel : "instagram",
    state: typeof raw.state === "string" ? raw.state : "publishing",
    accountId: typeof raw.accountId === "string" ? raw.accountId : null,
    mediaId: typeof raw.mediaId === "string" ? raw.mediaId : null,
    permalink: typeof raw.permalink === "string" ? raw.permalink : null,
    error: typeof raw.error === "string" ? raw.error : null,
    publishedAt: typeof raw.publishedAt === "string" ? raw.publishedAt : null,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : "",
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
  };
}

/** Parser defensivo do GET /api/bots/store/publications. Pura. */
export function parseStorePublicationsBody(body: unknown): StorePublicationsPayload {
  const raw = asRecord(body);
  if (!raw) return { tableExists: false, publications: [] };
  const publications = Array.isArray(raw.publications)
    ? raw.publications
        .map(parsePublication)
        .filter((entry): entry is StorePublicationRecord => entry !== null)
    : [];
  return { tableExists: raw.tableExists === true, publications };
}
