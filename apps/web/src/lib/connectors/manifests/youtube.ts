import type { ConnectorManifest } from "./types";

/**
 * YOUTUBE (Data API v3) — conector declarativo.
 *
 * A capability `publish_short` executa por serviço dedicado
 * (`lib/bots/storeYoutubePublish.ts`): OAuth do canal faceless do
 * Jadiel com refresh token + client secret guardados no cofre do bot,
 * upload resumable do MP4 público (F3), mandato escopado (teto diário,
 * canal declarado no ML, item aprovado) e Write Gate. O runner REST
 * genérico continua recusando escrita; o manifesto só declara a
 * capability para o registry/guard.
 *
 * Quota real (docs do Google, dez/2026): `videos.insert` tem bucket
 * próprio de 100 uploads/dia por projeto; desde 02/11/2026 uploads de
 * projeto não auditado não ficam mais travados em privado.
 */
export const youtubeManifest: ConnectorManifest = {
  provider: "youtube",
  displayName: "YouTube",
  description:
    "Canal próprio via YouTube Data API v3. Publicação de Shorts pelo Bot Loja com OAuth do canal, credenciais no cofre do bot e mandato escopado; sem runner genérico.",
  category: "social",
  featured: false,
  authMode: "oauth",
  baseUrl: "https://www.googleapis.com/youtube/v3",
  defaultServerUrl: "https://www.googleapis.com/youtube/v3",
  defaultScopes: ["https://www.googleapis.com/auth/youtube.upload"],
  headers: (token: string) => ({
    Authorization: `Bearer ${token}`,
    Accept: "application/json",
  }),
  capabilities: [
    {
      // F5 do executor: upload de Short no canal próprio. O request
      // aqui é só a declaração do primeiro passo (sessão resumable);
      // quem executa o ciclo completo (token → sessão → PUT do MP4 →
      // evidência) é o serviço dedicado com credencial do cofre do
      // bot + mandato — o runner REST genérico recusa escrita.
      name: "publish_short",
      description:
        "Publicar Short no YouTube (canal próprio) a partir de MP4 público, com #publi e marcação de IA",
      mode: "write",
      request: {
        method: "POST",
        path: "/upload/youtube/v3/videos",
        query: { uploadType: "resumable", part: "snippet,status" },
        body: {
          snippet: { title: "{title}", description: "{description}" },
          status: { privacyStatus: "public", containsSyntheticMedia: true },
        },
      },
      requiredArgs: ["title", "description", "video_url"],
      intentKeywords: ["publicar short", "postar no youtube", "publicar no youtube"],
    },
  ],
};
