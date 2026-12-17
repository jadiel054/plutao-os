/**
 * Compatibilidade: o conteúdo vive no núcleo único (`nixPrompt.ts`, P1).
 * Estes nomes continuam existindo para os importadores antigos, mas o texto
 * é o mesmo do prompt central — sem segunda cópia para divergir.
 */

import { NIX_AUTONOMY_RULES, NIX_TRUTH_RULES } from "./nixPrompt";

export const NIX_IDENTITY = "Você é Nix, o operador do Plutão OS, assistente pessoal do usuário.";

export const OPERATOR_GOLDEN_RULE = NIX_TRUTH_RULES;

export const AUTONOMY_PRINCIPLES = NIX_AUTONOMY_RULES;
