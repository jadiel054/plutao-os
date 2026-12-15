/**
 * Preparo da foto de perfil no aparelho, antes do upload.
 *
 * Causa do bug reportado em 2026-12-15: foto de galeria de celular passa
 * fácil de 2 MB, o servidor recusava (413) e o único aviso era um toast —
 * na tela, "selecionei e não atualizou". Agora a imagem é reduzida no
 * próprio aparelho (máx. 512px, JPEG) antes de enviar: foto grande de
 * galeria entra, o upload fica leve para celular fraco e o servidor
 * continua validando magic bytes + teto (fail-closed, sem afrouxar).
 */

export const PROFILE_PHOTO_MAX_EDGE = 512;
export const PROFILE_PHOTO_JPEG_QUALITY = 0.85;
/** Acima disso, mesmo PNG/WebP válido é reduzido para caber com folga. */
export const PROFILE_PHOTO_DIRECT_MAX_BYTES = 512 * 1024;

/** Tamanho alvo mantendo proporção; nunca amplia imagem menor. */
export function targetPhotoSize(
  width: number,
  height: number,
  maxEdge: number = PROFILE_PHOTO_MAX_EDGE
): { width: number; height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { width: maxEdge, height: maxEdge };
  }
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** Precisa reduzir? Arquivo grande ou formato que o servidor não aceita. */
export function needsPhotoDownscale(file: { size: number; type: string }): boolean {
  if (file.size > PROFILE_PHOTO_DIRECT_MAX_BYTES) return true;
  return !["image/png", "image/jpeg", "image/webp"].includes(file.type);
}

/**
 * Reduz a imagem via canvas. Se qualquer etapa falhar (navegador antigo,
 * formato exótico), devolve o arquivo original — o servidor decide e o
 * erro aparece na tela, nunca some.
 */
export async function prepareProfilePhoto(file: File): Promise<File> {
  if (!needsPhotoDownscale(file)) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const { width, height } = targetPhotoSize(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close?.();
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", PROFILE_PHOTO_JPEG_QUALITY)
    );
    if (!blob || blob.size === 0) return file;
    return new File([blob], "foto-perfil.jpg", { type: "image/jpeg" });
  } catch {
    return file;
  }
}
