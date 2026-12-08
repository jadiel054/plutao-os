/**
 * Filesystem Tool V2 - Compatível com Serverless
 * 
 * Usa Storage Abstraction Layer para suportar:
 * - Local filesystem (desenvolvimento)
 * - In-memory storage (Vercel/serverless)
 * - Custom backends
 * 
 * Todas as operações são isoladas por executionId
 */

import { sep } from "node:path";
import {
  storageList,
  storageRead,
  storageWrite,
  storageMkdir,
  storageStat,
} from "./storage";
import { SandboxSecurityError, SandboxErrorCode } from "./sandbox";
import { sandboxNamespace } from "./namespace";
import { persistMissionFile } from "@/lib/missions/missionArtifacts";
import type { ToolResult } from "./types";

// Limite de tamanho para leitura/escrita de arquivos (1MB para V1)
export const MAX_FILE_SIZE = 1024 * 1024; // 1MB

// Tipos de entrada para as operações do filesystem
export type FilesystemListInput = {
  path: string;
};

export type FilesystemReadInput = {
  path: string;
};

export type FilesystemWriteInput = {
  path: string;
  content: string;
};

export type FilesystemMkdirInput = {
  path: string;
};

export type FilesystemStatInput = {
  path: string;
};

// Tipos de saída
export type FilesystemEntry = {
  name: string;
  type: "file" | "directory";
};

export type FilesystemListOutput = {
  entries: FilesystemEntry[];
};

export type FilesystemReadOutput = {
  path: string;
  content: string;
  size: number;
};

export type FilesystemWriteOutput = {
  path: string;
  size: number;
  /**
   * Id da linha durável em `artifacts` quando o write foi persistido para
   * uma missão (mesmo papel do `artifactId` do export). Ausente sem missão
   * ou quando a persistência não se aplica.
   */
  artifactId?: string;
};

export type FilesystemMkdirOutput = {
  path: string;
  created: boolean;
};

export type FilesystemStatOutput = {
  path: string;
  exists: boolean;
  type: "file" | "directory" | "missing";
};

// Tipos de input genérico para o dispatcher
export type FilesystemToolInput = 
  | { action: "list"; payload: FilesystemListInput }
  | { action: "read"; payload: FilesystemReadInput }
  | { action: "write"; payload: FilesystemWriteInput }
  | { action: "mkdir"; payload: FilesystemMkdirInput }
  | { action: "stat"; payload: FilesystemStatInput };

/**
 * Validação de caminho para prevenir path traversal
 */
function validatePath(inputPath: string): string {
  if (typeof inputPath !== "string") {
    throw new SandboxSecurityError("INVALID_INPUT", "Caminho inválido");
  }

  // Normaliza o caminho (resolve .., ., etc)
  const normalizedPath = inputPath.replace(/\\/g, sep);

  // Permite "." e "" como caminho válido (raiz)
  if (normalizedPath === "." || normalizedPath === "") {
    return "";
  }

  // Rejeita caminhos absolutos diretos
  if (normalizedPath.startsWith(sep)) {
    throw new SandboxSecurityError(
      "PATH_OUTSIDE_SANDBOX",
      "Caminhos absolutos não são permitidos. Use caminhos relativos à raiz do sandbox: '.' ou '' lista a raiz."
    );
  }

  // Rejeita tentativas óbvias de traversal
  if (normalizedPath.includes(`..${sep}`) || normalizedPath === ".." || normalizedPath.startsWith(`..${sep}`)) {
    throw new SandboxSecurityError(
      "PATH_TRAVERSAL",
      "Tentativa de path traversal detectada — Caminhos com '..' não são permitidos. Use caminhos relativos dentro do sandbox."
    );
  }

  return normalizedPath;
}

/**
 * Lista o conteúdo de um diretório
 */
async function listDirectory(
  executionId: string,
  input: FilesystemListInput
): Promise<FilesystemListOutput> {
  const path = input?.path ?? "";
  const normalizedPath = validatePath(path);
  
  const result = await storageList(executionId, { path: normalizedPath });
  
  return { 
    entries: result.map(e => ({
      name: e.name,
      type: e.type,
    })),
  };
}

/**
 * Lê o conteúdo de um arquivo de texto
 */
async function readFileContent(
  executionId: string,
  input: FilesystemReadInput
): Promise<FilesystemReadOutput> {
  const targetPath = input?.path;
  if (typeof targetPath !== "string") {
    throw new SandboxSecurityError("INVALID_INPUT", "Caminho do arquivo é obrigatório");
  }

  const normalizedPath = validatePath(targetPath);

  const result = await storageRead(executionId, { path: normalizedPath });
  
  if (!result) {
    throw new SandboxSecurityError("FILE_NOT_FOUND", `Arquivo não encontrado: ${targetPath}`);
  }

  // Verifica limite de tamanho
  if (result.size > MAX_FILE_SIZE) {
    throw new SandboxSecurityError("FILE_TOO_LARGE", `Arquivo excede limite de ${MAX_FILE_SIZE} bytes`);
  }

  return {
    path: targetPath,
    content: typeof result.content === "string" ? result.content : result.content.toString("utf-8"),
    size: result.size,
  };
}

/**
 * Escreve conteúdo em um arquivo
 */
async function writeFileContent(
  executionId: string,
  input: FilesystemWriteInput
): Promise<FilesystemWriteOutput> {
  const targetPath = input?.path;
  if (typeof targetPath !== "string") {
    throw new SandboxSecurityError("INVALID_INPUT", "Caminho do arquivo é obrigatório");
  }

  const content = typeof input?.content === "string" ? input.content : String(input?.content ?? "");
  const normalizedPath = validatePath(targetPath);

  // Verifica limite de tamanho do conteúdo
  const contentSize = Buffer.byteLength(content, "utf-8");
  if (contentSize > MAX_FILE_SIZE) {
    throw new SandboxSecurityError("WRITE_TOO_LARGE", `Conteúdo excede limite de ${MAX_FILE_SIZE} bytes`);
  }

  const result = await storageWrite(executionId, { 
    path: normalizedPath,
    content,
  });

  return {
    path: targetPath,
    size: result.size,
  };
}

/**
 * Cria um diretório
 */
async function makeDirectory(
  executionId: string,
  input: FilesystemMkdirInput
): Promise<FilesystemMkdirOutput> {
  const targetPath = input?.path;
  if (typeof targetPath !== "string") {
    throw new SandboxSecurityError("INVALID_INPUT", "Caminho do diretório é obrigatório");
  }

  const normalizedPath = validatePath(targetPath);

  const result = await storageMkdir(executionId, { path: normalizedPath });

  return {
    path: targetPath,
    created: result.created,
  };
}

/**
 * Verifica status de um caminho
 */
async function statPath(
  executionId: string,
  input: FilesystemStatInput
): Promise<FilesystemStatOutput> {
  const targetPath = input?.path ?? "";
  const normalizedPath = validatePath(targetPath);

  const result = await storageStat(executionId, { path: normalizedPath });

  return {
    path: targetPath,
    exists: result.exists,
    type: result.type,
  };
}

/**
 * Executa uma operação do filesystem tool
 * 
 * NOTE: Esta função agora recebe executionId para isolamento por execução
 *
 * Quando `missionId` é informado, um write bem-sucedido é persistido de
 * forma durável em `artifacts` (Postgres) na mesma invocação que gerou os
 * bytes — sem isso o arquivo viveria só no storage em memória e sumiria na
 * próxima invocação serverless, e a seção "Artefatos gerados" do Cockpit
 * ficaria em (0) mesmo com a missão COMPLETED (produção, missão 1e95dfe3).
 * A falha de persistência reprova a tool (`ARTIFACT_PERSIST_FAILED`), o
 * mesmo contrato do export: o agente regenera o arquivo no retry, e o
 * dedupe por path+size evita duplicar a linha.
 */
export async function runFilesystem(
  input: string,
  executionId?: string,
  userId?: string,
  missionId?: string
): Promise<ToolResult> {
  const start = Date.now();

  try {
    // H8 — namespace SEMPRE por usuário+execução.
    // Antes: `executionId || "default"` compartilhava o mesmo namespace entre
    // TODOS os usuários sem execução associada (vazamento entre tenants).
    // Fica DENTRO do try para que um ID malformado vire SandboxSecurityError
    // tratado (código INVALID_INPUT) e não uma exceção crua para o chamador.
    const effectiveExecutionId = sandboxNamespace(userId, executionId);

    // Parse do input JSON
    let parsedInput: FilesystemToolInput;
    try {
      parsedInput = JSON.parse(input) as FilesystemToolInput;
    } catch {
      return {
        ok: false,
        tool: "filesystem",
        input,
        error: "INVALID_INPUT",
        durationMs: Date.now() - start,
      };
    }

    // Validação básica
    if (!parsedInput || !parsedInput.action) {
      return {
        ok: false,
        tool: "filesystem",
        input,
        error: "INVALID_INPUT",
        durationMs: Date.now() - start,
      };
    }

    const action = parsedInput.action;
    const payload = (
      parsedInput.payload && typeof parsedInput.payload === "object"
        ? parsedInput.payload
        : parsedInput
    ) as Record<string, unknown>;

    switch (action) {
      case "list": {
        const result = await listDirectory(effectiveExecutionId, payload as unknown as FilesystemListInput);
        return {
          ok: true,
          tool: "filesystem",
          input,
          output: JSON.stringify(result),
          durationMs: Date.now() - start,
        };
      }

      case "read": {
        const result = await readFileContent(effectiveExecutionId, payload as FilesystemReadInput);
        return {
          ok: true,
          tool: "filesystem",
          input,
          output: JSON.stringify(result),
          durationMs: Date.now() - start,
        };
      }

      case "write": {
        const result = await writeFileContent(effectiveExecutionId, payload as FilesystemWriteInput);
        let artifactId: string | undefined;
        if (missionId && userId) {
          const written = payload as FilesystemWriteInput;
          const text = typeof written.content === "string" ? written.content : String(written.content ?? "");
          let persisted: string | null = null;
          try {
            persisted = await persistMissionFile({
              userId,
              missionId,
              name: result.path.split("/").pop() || result.path,
              path: result.path,
              content: Buffer.from(text, "utf-8"),
            });
          } catch (err) {
            console.error(
              "[runFilesystem] persistência do artefato falhou",
              err instanceof Error ? err.message : String(err)
            );
          }
          if (!persisted) {
            return {
              ok: false,
              tool: "filesystem",
              input,
              error: "ARTIFACT_PERSIST_FAILED",
              durationMs: Date.now() - start,
            };
          }
          artifactId = persisted;
        }
        return {
          ok: true,
          tool: "filesystem",
          input,
          output: JSON.stringify({ ...result, ...(artifactId ? { artifactId } : {}) }),
          durationMs: Date.now() - start,
        };
      }

      case "mkdir": {
        const result = await makeDirectory(effectiveExecutionId, payload as FilesystemMkdirInput);
        return {
          ok: true,
          tool: "filesystem",
          input,
          output: JSON.stringify(result),
          durationMs: Date.now() - start,
        };
      }

      case "stat": {
        const result = await statPath(effectiveExecutionId, payload as FilesystemStatInput);
        return {
          ok: true,
          tool: "filesystem",
          input,
          output: JSON.stringify(result),
          durationMs: Date.now() - start,
        };
      }

      default:
        return {
          ok: false,
          tool: "filesystem",
          input,
          error: "UNSUPPORTED_OPERATION",
          durationMs: Date.now() - start,
        };
    }
  } catch (error) {
    // Trata erros da sandbox
    if (error instanceof SandboxSecurityError) {
      return {
        ok: false,
        tool: "filesystem",
        input,
        error: error.code,
        message: error.message,
        durationMs: Date.now() - start,
      };
    }

    // Erro desconhecido — nunca rotular como PERMISSION_DENIED: esse código só
    // existe aqui e já mascarou um diretório inexistente como "permissão
    // negada" (produção: retry da missão "Página de Teste Café" morreu em 6s
    // ao listar `exports` num namespace novo). Devolve o código real quando
    // conhecido; o resto vira STORAGE_ERROR, sem vazar detalhe interno.
    const unknownCode =
      error instanceof Error && error.message === "NOT_A_DIRECTORY"
        ? "NOT_A_DIRECTORY"
        : "STORAGE_ERROR";
    return {
      ok: false,
      tool: "filesystem",
      input,
      error: unknownCode,
      durationMs: Date.now() - start,
    };
  }
}

// Funções de conveniência para chamadas diretas (para testes)
export async function filesystemList(path: string, executionId?: string, userId?: string): Promise<FilesystemListOutput> {
  const result = await runFilesystem(JSON.stringify({ action: "list", payload: { path } }), executionId, userId);
  if (!result.ok) {
    throw new SandboxSecurityError(result.error as SandboxErrorCode, result.error);
  }
  return JSON.parse(result.output) as FilesystemListOutput;
}

export async function filesystemRead(path: string, executionId?: string, userId?: string): Promise<FilesystemReadOutput> {
  const result = await runFilesystem(JSON.stringify({ action: "read", payload: { path } }), executionId, userId);
  if (!result.ok) {
    throw new SandboxSecurityError(result.error as SandboxErrorCode, result.error);
  }
  return JSON.parse(result.output) as FilesystemReadOutput;
}

export async function filesystemWrite(path: string, content: string, executionId?: string, userId?: string, missionId?: string): Promise<FilesystemWriteOutput> {
  const result = await runFilesystem(JSON.stringify({ action: "write", payload: { path, content } }), executionId, userId, missionId);
  if (!result.ok) {
    throw new SandboxSecurityError(result.error as SandboxErrorCode, result.error);
  }
  return JSON.parse(result.output) as FilesystemWriteOutput;
}

export async function filesystemMkdir(path: string, executionId?: string, userId?: string): Promise<FilesystemMkdirOutput> {
  const result = await runFilesystem(JSON.stringify({ action: "mkdir", payload: { path } }), executionId, userId);
  if (!result.ok) {
    throw new SandboxSecurityError(result.error as SandboxErrorCode, result.error);
  }
  return JSON.parse(result.output) as FilesystemMkdirOutput;
}

export async function filesystemStat(path: string, executionId?: string, userId?: string): Promise<FilesystemStatOutput> {
  const result = await runFilesystem(JSON.stringify({ action: "stat", payload: { path } }), executionId, userId);
  if (!result.ok) {
    throw new SandboxSecurityError(result.error as SandboxErrorCode, result.error);
  }
  return JSON.parse(result.output) as FilesystemStatOutput;
}

// Exporta tipos para compatibilidade
export type { SandboxSecurityError, SandboxErrorCode } from "./sandbox";
