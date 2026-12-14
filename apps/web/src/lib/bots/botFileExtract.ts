/**
 * Extração de texto dos arquivos do bot — só servidor (Fatia C).
 *
 * Reusa as libs já no projeto (pdf-parse e exceljs via documentParser);
 * CSV/Markdown/texto usam os parsers leves de botFiles.ts. Nenhuma
 * dependência nova. Falha de extração é honesta: retorna erro nomeado,
 * nunca texto inventado nem arquivo salvo vazio.
 */
import { extractTextFromExcel, extractTextFromPdf } from "@/lib/documentParser";
import {
  BOT_FILE_LIMITS,
  botFileKindFromName,
  botFileSignatureOk,
  capExtractedText,
  decodeBotTextFile,
  extractTextFromCsv,
  sanitizeBotFileName,
  type BotFileKind,
} from "./botFiles";

export type BotFileExtraction =
  | {
      ok: true;
      fileName: string;
      kind: BotFileKind;
      sizeBytes: number;
      extractedText: string;
      truncated: boolean;
    }
  | { ok: false; code: "UNSUPPORTED" | "TOO_LARGE" | "EMPTY" | "SIGNATURE" | "NO_TEXT"; message: string };

export async function extractBotFile(input: {
  fileName: string;
  bytes: Uint8Array;
}): Promise<BotFileExtraction> {
  const fileName = sanitizeBotFileName(input.fileName);
  const kind = botFileKindFromName(fileName);
  if (!kind) {
    return {
      ok: false,
      code: "UNSUPPORTED",
      message: "Formato não aceito. Envie PDF, Markdown (.md), Excel (.xlsx), CSV ou texto (.txt).",
    };
  }
  if (input.bytes.length === 0) {
    return { ok: false, code: "EMPTY", message: "O arquivo está vazio." };
  }
  if (input.bytes.length > BOT_FILE_LIMITS.maxFileBytes) {
    return {
      ok: false,
      code: "TOO_LARGE",
      message: `Arquivo acima do limite de ${Math.round(BOT_FILE_LIMITS.maxFileBytes / (1024 * 1024))} MB.`,
    };
  }
  if (!botFileSignatureOk(kind, input.bytes)) {
    return {
      ok: false,
      code: "SIGNATURE",
      message:
        kind === "pdf"
          ? "Este arquivo não parece um PDF de verdade (assinatura inválida)."
          : "Este arquivo não parece um Excel .xlsx de verdade (assinatura inválida).",
    };
  }

  let raw = "";
  if (kind === "pdf") {
    raw = await extractTextFromPdf(Buffer.from(input.bytes));
  } else if (kind === "excel") {
    raw = await extractTextFromExcel(Buffer.from(input.bytes));
  } else {
    const decoded = decodeBotTextFile(input.bytes);
    if (decoded === null) {
      return {
        ok: false,
        code: "NO_TEXT",
        message: "Não consegui ler este arquivo como texto (parece binário ou está vazio).",
      };
    }
    raw = kind === "csv" ? extractTextFromCsv(decoded) : decoded;
  }

  if (!raw.trim()) {
    return {
      ok: false,
      code: "NO_TEXT",
      message:
        kind === "pdf"
          ? "Não consegui extrair texto deste PDF (pode ser PDF escaneado, só imagem). Nada foi salvo."
          : "Não consegui extrair texto deste arquivo. Nada foi salvo.",
    };
  }

  const capped = capExtractedText(raw);
  return {
    ok: true,
    fileName,
    kind,
    sizeBytes: input.bytes.length,
    extractedText: capped.text,
    truncated: capped.truncated,
  };
}
