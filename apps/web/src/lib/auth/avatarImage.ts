/**
 * Validação de imagem de avatar (perfil do usuário) — fail-closed.
 * Tipo pela assinatura (magic bytes), nunca só pelo Content-Type declarado.
 */

export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

const ALLOWED_MIME = new Set(["image/png", "image/jpeg", "image/webp"]);

export function detectImageMime(bytes: Uint8Array): string | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x44 && bytes[3] === 0x45 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

export type AvatarValidation =
  | { ok: true; mime: string }
  | { ok: false; status: number; error: string; message: string };

export function validateAvatarBytes(bytes: Uint8Array): AvatarValidation {
  if (bytes.length <= 0 || bytes.length > MAX_AVATAR_BYTES) {
    return {
      ok: false,
      status: 413,
      error: "AVATAR_TOO_LARGE",
      message: "Imagem deve ter até 2 MB.",
    };
  }
  const mime = detectImageMime(bytes);
  if (!mime || !ALLOWED_MIME.has(mime)) {
    return {
      ok: false,
      status: 415,
      error: "AVATAR_INVALID_TYPE",
      message: "Use PNG, JPEG ou WebP.",
    };
  }
  return { ok: true, mime };
}

/** URL de foto vinda do provedor social: só https, tamanho são. */
export function sanitizeSocialAvatarUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const url = value.trim();
  if (!url || url.length > 2048) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}
