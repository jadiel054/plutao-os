export type ModelProviderId = "xai" | "openai" | "gemini" | "local";

export type MultimodalContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export type ModelMessage = {
  role: "system" | "user" | "assistant";
  content: string | MultimodalContentPart[];
};

export type ModelToolProposal = {
  name: string;
  input: string;
};

/**
 * Identidade honesta de quem respondeu (Frente B): `provider`/`model`
 * são SEMPRE os da rota que de fato respondeu — nunca os da primária
 * configurada quando a contingência assumiu. `usedFallback` +
 * `primaryProvider`/`primaryModel` registram a troca, para o fallback
 * ser visível (toast/trace/evidência), não silencioso.
 */
export type ModelAnswerIdentity = {
  provider: string;
  model: string;
  usedFallback: boolean;
  primaryProvider: string;
  primaryModel: string;
};

export type ModelStepResult = {
  provider: ModelProviderId;
  model: string;
  /** true quando quem respondeu foi a contingência, não a primária. */
  usedFallback?: boolean;
  /** Rota primária tentada antes (presente quando há contingência). */
  primaryProvider?: string;
  primaryModel?: string;
  /** Free-text reasoning / reply from the model */
  content: string;
  /** If model proposed a tool call we recognized */
  toolProposal: ModelToolProposal | null;
  usage?: { promptTokens?: number; completionTokens?: number };
  latencyMs: number;
};

export type ModelConfig = {
  provider: ModelProviderId;
  apiKey: string;
  model: string;
  baseUrl: string;
};
