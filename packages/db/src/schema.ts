/**
 * @plutao/db — Drizzle schema
 *
 * Neon — DATABASE_URL (pooled) / DATABASE_URL_UNPOOLED (migrations)
 * Additive: 0001_executions, 0002_missions_idempotency_key, 0003_artifacts, 0004_connectors.
 * 0012: stripe; 0015: users.preferences jsonb; 0016: conversations & messages.
 * 0036: agents.kind (primary|bot) + campos de bot; conversations.bot_id.
 * 0037: bots-operadores — avatar_url, handle, autonomy_level, missions.bot_id,
 *       bot_workspace_files, bot_messages e bot_memories.
 * 0041: computador por bot — computer_sessions.bot_id + índices parciais
 *       únicos (sessão genérica vs sessão por usuário+bot).
 */

import {
  pgTable,
  text,
  timestamp,
  uuid,
  jsonb,
  integer,
  bigint,
  boolean,
  index,
  uniqueIndex,
  unique,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique("users_email_key"),
    name: text("name"),
    /** Foto de perfil (0056): URL do Google/GitHub ou upload no Blob. null = letra inicial. */
    avatarUrl: text("avatar_url"),
    /** Origem da foto: "google" | "github" | "upload". Upload nunca é sobrescrito pelo login social. */
    avatarSource: text("avatar_source"),
    passwordHash: text("password_hash"),
    plan: text("plan").notNull().default("free"),
    /** Concessão administrativa: webhooks Stripe atualizam IDs, nunca substituem o plano. */
    planLocked: boolean("plan_locked").notNull().default(false),
    preferredModel: text("preferred_model"),
  isGuest: boolean("is_guest").notNull().default(false),
  emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
  /** Stripe Customer ID (cus_...) — preenchido no primeiro checkout */
  stripeCustomerId: text("stripe_customer_id"),
  /** Stripe Subscription ID (sub_...) — ativo quando plan pago */
  stripeSubscriptionId: text("stripe_subscription_id"),
  /** Preferências de produto (voz TTS, etc.) — merge via API, nunca replace cego */
  preferences: jsonb("preferences").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("idx_users_stripe_customer_id").on(t.stripeCustomerId)]);

export const consentRecords = pgTable(
  "consent_records",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    scope: text("scope").notNull(),
    policyVersion: text("policy_version").notNull(),
    granted: boolean("granted").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("consent_records_scope_idx").on(t.scope),
    index("consent_records_user_scope_idx").on(t.userId, t.scope),
  ]
);

export const modelCatalog = pgTable(
  "model_catalog",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    author: text("author").notNull(),
    license: text("license"),
    approxSizeBytes: bigint("approx_size_bytes", { mode: "number" }).notNull(),
    pipelineTag: text("pipeline_tag"),
    tags: jsonb("tags").notNull().default([]),
    sourceUrl: text("source_url").notNull(),
    downloadUrl: text("download_url"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("model_catalog_pipeline_idx").on(t.pipelineTag)]
);

export const riskAcceptances = pgTable(
  "risk_acceptances",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    modelRef: text("model_ref").notNull(),
    reasonShown: text("reason_shown").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("risk_acceptances_user_id_idx").on(t.userId),
    index("risk_acceptances_model_ref_idx").on(t.modelRef),
  ]
);

export const magicLinkTokens = pgTable(
  "magic_link_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    token: text("token").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("magic_link_tokens_email_idx").on(t.email),
  ]
);

/**
 * Códigos de 6 dígitos enviados por e-mail (migration 0054): confirmar
 * e-mail no cadastro, entrar sem senha e recuperar conta. Só o hash do
 * código é persistido — nunca o código em texto puro.
 */
export const emailCodes = pgTable(
  "email_codes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    purpose: text("purpose").notNull(),
    codeHash: text("code_hash").notNull(),
    attempts: integer("attempts").notNull().default(0),
    requestIpHash: text("request_ip_hash"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("email_codes_email_purpose_idx").on(t.email, t.purpose),
    index("email_codes_created_idx").on(t.createdAt),
  ]
);

export const usageCounters = pgTable(
  "usage_counters",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    day: text("day").notNull(),
    messages: integer("messages").notNull().default(0),
    premiumMessages: integer("premium_messages").notNull().default(0),
  },
  (t) => [
    uniqueIndex("usage_counters_user_day_uidx").on(t.userId, t.day),
  ]
);

export const founderWaitlist = pgTable("founder_waitlist", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique("founder_waitlist_email_key"),
  position: integer("position").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const billingEvents = pgTable(
  "billing_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stripeEventId: text("stripe_event_id").notNull().unique("billing_events_stripe_event_id_key"),
    type: text("type").notNull(),
    payload: jsonb("payload").notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
  },
);

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    token: text("token").notNull().unique("sessions_token_key"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    userAgent: text("user_agent"),
    ip: text("ip"),
  },
  (t) => [index("sessions_user_id_idx").on(t.userId)]
);

export const passwordResetTokens = pgTable(
  "password_reset_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    token: text("token").notNull().unique("password_reset_tokens_token_key"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("password_reset_tokens_user_id_idx").on(t.userId)]
);

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("projects_user_id_idx").on(t.userId)]
);

/**
 * `agents` guarda duas coisas diferentes (migration 0036, aditiva):
 * - kind = "primary": perfil do agente principal (Nix) — no máximo um por usuário.
 * - kind = "bot": bots personalizados independentes, editáveis em /bots.
 *
 * Bots NÃO são personas do Nix: cada bot tem instruções, ferramentas
 * permitidas, conhecimento, modelo, memória e abertura próprios.
 * Linhas criadas antes da 0036 recebem `kind = 'primary'` pelo DEFAULT.
 */
export const agents = pgTable(
  "agents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    identity: text("identity"),
    personality: text("personality"),
    /** "primary" (Nix) | "bot" (bot personalizado). */
    kind: text("kind").notNull().default("primary"),
    description: text("description"),
    /** Emoji ou iniciais curtas exibidas no hub e no cabeçalho do Chat. */
    avatar: text("avatar"),
    /** Imagem persistida do avatar (URL do Blob) — 0037. null = usa `avatar`. */
    avatarUrl: text("avatar_url"),
    /** Endereço interno corporativo (domínio lógico plutao.internal) — 0037. */
    handle: text("handle"),
    /** "standard" | "supervised" | "autonomous" (declarativo; gates seguem valendo). */
    autonomyLevel: text("autonomy_level").notNull().default("standard"),
    instructions: text("instructions"),
    /** IDs de ferramentas permitidas (allowlist em lib/bots/constants.ts). */
    tools: jsonb("tools").notNull().default([]),
    /** Base de conhecimento do bot: [{ id, title, content }]. */
    knowledge: jsonb("knowledge").notNull().default([]),
    /** Modelo cloud preferido (id do catálogo) ou null = padrão da conta. */
    model: text("model"),
    memoryEnabled: boolean("memory_enabled").notNull().default(true),
    welcomeMessage: text("welcome_message"),
    isFavorite: boolean("is_favorite").notNull().default(false),
    isArchived: boolean("is_archived").notNull().default(false),
    /** "draft" | "active" | "archived" (arquivar também marca isArchived). */
    status: text("status").notNull().default("active"),
    /**
     * 0042 — Token MONOTÔNICO do ciclo de vida (fencing/CAS). Cada transição
     * concluída (arquivar/restaurar) incrementa no mesmo UPDATE do commit.
     * Alimenta: revert CAS (reversão não sobrescreve transição concorrente),
     * fencing do strict close (operação antiga nunca fecha sessão de geração
     * mais recente) e idempotência das transições.
     */
    lifecycleGeneration: integer("lifecycle_generation").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("agents_user_kind_idx").on(t.userId, t.kind),
    uniqueIndex("agents_user_handle_uidx").on(t.userId, t.handle),
  ]
);

export const missions = pgTable(
  "missions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    objective: text("objective").notNull(),
    context: text("context"),
    constraints: text("constraints"),
    plan: jsonb("plan"),
    graphVersion: integer("graph_version"),
    missionGraph: jsonb("mission_graph"),
    definitionOfDone: text("definition_of_done"),
    currentState: text("current_state").notNull().default("CREATED"),
    completedSteps: jsonb("completed_steps").notNull().default([]),
    pendingSteps: jsonb("pending_steps").notNull().default([]),
    evidence: jsonb("evidence").notNull().default([]),
    errors: jsonb("errors").notNull().default([]),
    decisions: jsonb("decisions").notNull().default([]),
    idempotencyKey: text("idempotency_key"),
    creationSource: text("creation_source").notNull().default("cockpit"),
    /** Bot executor da missão (0037). null = missão do agente principal (Nix). */
    botId: uuid("bot_id").references(() => agents.id, {
      onDelete: "set null",
    }),
    /** Missão de origem de uma delegação (0040). null = missão raiz. */
    parentMissionId: uuid("parent_mission_id").references(
      (): AnyPgColumn => missions.id,
      { onDelete: "set null" }
    ),
    /** Responsabilidade definida pelo coordenador na delegação (0040). */
    delegationRole: text("delegation_role"),
    conversationId: uuid("conversation_id").references(() => conversations.id, {
      onDelete: "set null",
    }),
    isPinned: boolean("is_pinned").notNull().default(false),
    shareToken: text("share_token"),
    status: text("status").notNull().default("CREATED"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("missions_user_id_idx").on(t.userId),
    index("missions_project_id_idx").on(t.projectId),
    index("missions_status_idx").on(t.status),
    uniqueIndex("missions_user_idempotency_uidx").on(t.userId, t.idempotencyKey),
    index("missions_conversation_id_idx").on(t.conversationId),
    index("missions_bot_id_idx").on(t.botId),
    index("missions_parent_mission_idx").on(t.parentMissionId),
    index("missions_parent_user_idx").on(t.parentMissionId, t.userId),
    uniqueIndex("missions_share_token_uidx").on(t.shareToken),
  ]
);

export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    missionId: uuid("mission_id")
      .notNull()
      .references(() => missions.id, { onDelete: "cascade" }),
    parentTaskId: uuid("parent_task_id"),
    title: text("title").notNull(),
    description: text("description"),
    graphNodeId: text("graph_node_id"),
    status: text("status").notNull().default("CREATED"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    index("tasks_mission_id_idx").on(t.missionId),
    index("tasks_status_idx").on(t.status),
    uniqueIndex("tasks_mission_graph_node_uidx").on(t.missionId, t.graphNodeId),
  ]
);

export const executions = pgTable(
  "executions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    missionId: uuid("mission_id")
      .notNull()
      .references(() => missions.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    currentTaskId: uuid("current_task_id"),
    status: text("status").notNull().default("PENDING"),
    checkpoint: jsonb("checkpoint").notNull().default({}),
    checkpointAt: timestamp("checkpoint_at", { withTimezone: true }),
    idempotencyKey: text("idempotency_key").notNull(),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("executions_mission_id_idx").on(t.missionId),
    index("executions_user_id_idx").on(t.userId),
    index("executions_status_idx").on(t.status),
    uniqueIndex("executions_idempotency_key_uidx").on(t.idempotencyKey),
  ]
);

export const auditEvents = pgTable(
  "audit_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    type: text("type").notNull(),
    payload: jsonb("payload").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("audit_events_user_id_idx").on(t.userId), index("audit_events_type_idx").on(t.type)]
);

export const artifacts = pgTable(
  "artifacts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    missionId: uuid("mission_id").references(() => missions.id, {
      onDelete: "set null",
    }),
    name: text("name").notNull(),
    type: text("type").notNull().default("text/plain"),
    size: integer("size").notNull(),
    content: text("content").notNull(),
    metadata: jsonb("metadata").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("artifacts_user_id_idx").on(t.userId),
    index("artifacts_mission_id_idx").on(t.missionId),
  ]
);

export const connectors = pgTable(
  "connectors",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    status: text("status").notNull().default("disconnected"),
    serverUrl: text("server_url"),
    accountLogin: text("account_login"),
    accountLabel: text("account_label"),
    scopes: jsonb("scopes").notNull().default([]),
    capabilities: jsonb("capabilities").notNull().default([]),
    accessTokenEnc: text("access_token_enc"),
    refreshTokenEnc: text("refresh_token_enc"),
    tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
    oauthState: text("oauth_state"),
    lastError: text("last_error"),
    connectedAt: timestamp("connected_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("connectors_user_provider_uidx").on(t.userId, t.provider),
    index("connectors_status_idx").on(t.status),
  ]
);

export const guestSessions = pgTable(
  "guest_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    token: text("token").notNull().unique("guest_sessions_token_key"),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ip: text("ip"),
    userAgent: text("user_agent"),
    messageCount: integer("message_count").notNull().default(0),
    firstMessageAt: timestamp("first_message_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    convertedUserId: uuid("converted_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("guest_sessions_token_uidx").on(t.token),
    index("guest_sessions_user_id_idx").on(t.userId),
    index("guest_sessions_ip_idx").on(t.ip),
    index("guest_sessions_created_at_idx").on(t.createdAt),
    index("guest_sessions_converted_user_id_idx").on(t.convertedUserId),
  ]
);

export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull().default("Nova conversa"),
    isPinned: boolean("is_pinned").notNull().default(false),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    /**
     * Bot personalizado que conduz a conversa (migration 0036).
     * null = agente principal (Nix) — comportamento histórico preservado.
     */
    botId: uuid("bot_id").references(() => agents.id, { onDelete: "set null" }),
    shareToken: text("share_token").unique("conversations_share_token_key"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    index("conversations_user_updated_idx").on(t.userId, t.updatedAt.desc().nullsFirst()),
    index("conversations_bot_id_idx").on(t.botId),
    index("conversations_project_id_idx").on(t.projectId),
  ]
);

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    role: text("role").notNull(), // 'user' | 'assistant' | 'system' | 'tool'
    content: text("content").notNull(),
    metadata: jsonb("metadata"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [
    index("messages_conversation_created_idx").on(t.conversationId, t.createdAt),
    uniqueIndex("messages_local_client_msg_uidx")
      .on(t.conversationId, t.role, sql`(${t.metadata}->>'clientMessageId')`)
      .where(sql`(${t.metadata}->>'clientMessageId') IS NOT NULL`),
  ]
);


/** Fila durável do runtime: missions (kind mission_execution) e criação no Chat (kind chat_build, missionId/executionId null — migration 0035). */
export const runtimeJobs = pgTable(
  "runtime_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /**
     * Nullable a partir da migration 0035 (aplicação manual no Neon):
     * jobs kind="chat_build" (criação de sistemas no Chat) não têm missão
     * nem execution do Cockpit.
     */
    missionId: uuid("mission_id").references(() => missions.id, {
      onDelete: "cascade",
    }),
    executionId: uuid("execution_id")
      .references(() => executions.id, { onDelete: "cascade" })
      .unique("runtime_jobs_execution_id_key"),
    kind: text("kind").notNull().default("mission_execution"),
    status: text("status").notNull().default("PENDING"),
    payload: jsonb("payload").notNull().default({}),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockToken: text("lock_token"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    index("runtime_jobs_status_available_idx").on(t.status, t.availableAt),
    index("runtime_jobs_mission_id_idx").on(t.missionId),
    index("runtime_jobs_user_id_idx").on(t.userId),
    index("runtime_jobs_locked_at_idx").on(t.lockedAt),
    uniqueIndex("runtime_jobs_chat_build_active_uidx")
      .on(t.userId, sql`(${t.payload}->>'conversationId')`)
      .where(sql`kind = 'chat_build' AND status IN ('PENDING','RUNNING','WAITING_APPROVAL') AND (${t.payload}->>'conversationId') IS NOT NULL`),
  ]
);

/**
 * 0037 — Arquivos persistentes do workspace de um bot.
 *
 * Armazenamento é o próprio banco (durável), não filesystem efêmero. O conteúdo
 * é texto (até limites de `lib/bots/workspaceFiles.ts`); binários grandes ficam
 * em Blob e entram apenas como referência em `metadata`.
 */
export const botWorkspaceFiles = pgTable(
  "bot_workspace_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    botId: uuid("bot_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    /** Caminho relativo confinado (sem `..`, sem absoluto). */
    path: text("path").notNull(),
    content: text("content").notNull(),
    mime: text("mime").notNull().default("text/plain"),
    size: integer("size").notNull(),
    /** "user" | "bot" | "mission" — quem produziu o arquivo. */
    source: text("source").notNull().default("user"),
    missionId: uuid("mission_id"),
    metadata: jsonb("metadata").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("bot_workspace_files_bot_path_uidx").on(t.botId, t.path),
    index("bot_workspace_files_user_id_idx").on(t.userId),
  ]
);

/**
 * 0037 — Rede interna de comunicação (Nix ⇄ bots ⇄ bots).
 *
 * Toda mensagem tem remetente, destinatário, data, conteúdo e vínculo opcional
 * com missão/tarefa. `sender_id`/`recipient_id` null com kind "nix"/"user";
 * bots são referenciados por id. Ownership é sempre `user_id` (dono da rede).
 */
export const botMessages = pgTable(
  "bot_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** "nix" | "bot" | "user". */
    senderKind: text("sender_kind").notNull(),
    senderId: uuid("sender_id").references(() => agents.id, { onDelete: "set null" }),
    senderLabel: text("sender_label"),
    /** "nix" | "bot" | "user". */
    recipientKind: text("recipient_kind").notNull(),
    recipientId: uuid("recipient_id").references(() => agents.id, { onDelete: "set null" }),
    recipientLabel: text("recipient_label"),
    /** "message" | "delegation" | "status" | "report" | "approval_request" | "handoff". */
    kind: text("kind").notNull().default("message"),
    subject: text("subject"),
    body: text("body").notNull(),
    missionId: uuid("mission_id"),
    taskId: uuid("task_id"),
    metadata: jsonb("metadata").notNull().default({}),
    readAt: timestamp("read_at", { withTimezone: true }),
    /**
     * 0038 — ciclo de processamento do inbox. "pending" | "queued" |
     * "processed" | "failed" | "dropped" (ex.: limite de cadeia atingido).
     */
    status: text("status").notNull().default("pending"),
    /** Missão durável criada para processar esta mensagem (idempotente). */
    processingMissionId: uuid("processing_mission_id").references(() => missions.id, {
      onDelete: "set null",
    }),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("bot_messages_user_created_idx").on(t.userId, t.createdAt),
    index("bot_messages_recipient_created_idx").on(t.recipientId, t.createdAt),
    index("bot_messages_sender_created_idx").on(t.senderId, t.createdAt),
    index("bot_messages_mission_id_idx").on(t.missionId),
    index("bot_messages_processing_mission_idx").on(t.processingMissionId),
    index("bot_messages_inbox_idx").on(t.recipientKind, t.recipientId, t.status),
    /**
     * 0039 — Deduplicação forte do relatório: no máximo um relatório por
     * missão, garantido pelo banco (violação tratada como ALREADY_REPORTED).
     */
    uniqueIndex("bot_messages_report_mission_uidx")
      .on(t.missionId)
      .where(sql`"kind" = 'report' AND "mission_id" IS NOT NULL`),
  ]
);

/**
 * 0037 — Memória durável por bot (distinta do histórico de conversa).
 * Isolada por bot e por usuário; controlável pelo usuário (excluir/marcar).
 */
export const botMemories = pgTable(
  "bot_memories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    botId: uuid("bot_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    /** "confirmed" | "inferred". */
    kind: text("kind").notNull().default("confirmed"),
    /** "user" | "bot" | "mission". */
    source: text("source").notNull().default("user"),
    /** "active" | "superseded". */
    status: text("status").notNull().default("active"),
    missionId: uuid("mission_id"),
    metadata: jsonb("metadata").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("bot_memories_bot_created_idx").on(t.botId, t.createdAt),
    index("bot_memories_user_id_idx").on(t.userId),
  ]
);

/**
 * 0055 — Arquivos de contexto do bot (Fatia C).
 * Guarda SOMENTE o texto extraído no servidor (PDF/Markdown/Excel/CSV/texto)
 * + metadados; o binário original não é persistido. Ownership duplo
 * (user_id + bot_id) em toda leitura/remoção. Conteúdo é dado não confiável
 * do usuário: entra no prompt rotulado como contexto, nunca como instrução
 * de sistema.
 */
export const botFiles = pgTable(
  "bot_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    botId: uuid("bot_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    fileName: text("file_name").notNull(),
    /** "pdf" | "markdown" | "excel" | "csv" | "text" (detectado no servidor). */
    kind: text("kind").notNull(),
    mimeType: text("mime_type"),
    sizeBytes: integer("size_bytes").notNull().default(0),
    extractedText: text("extracted_text").notNull(),
    extractedChars: integer("extracted_chars").notNull().default(0),
    /** true quando o texto extraído foi cortado no teto de armazenamento. */
    truncated: boolean("truncated").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("bot_files_bot_created_idx").on(t.botId, t.createdAt),
    index("bot_files_user_id_idx").on(t.userId),
  ]
);

/**
 * 0055 — Skills ligadas por bot (Fatia C).
 * O catálogo de skills mora no código (lib/bots/skills.ts, formato próprio
 * inspirado em Anthropic Skills: slug/nome/descrição/instruções), versionado
 * com o repo e sem intermediário. O banco guarda só o estado por bot:
 * qual slug está ligado/desligado para qual dono.
 */
export const botSkills = pgTable(
  "bot_skills",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    botId: uuid("bot_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    skillSlug: text("skill_slug").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("bot_skills_bot_slug_uidx").on(t.botId, t.skillSlug),
    index("bot_skills_user_id_idx").on(t.userId),
  ]
);

/**
 * Núcleo agêntico — registro de experiências operacionais
 * (obstáculos, métodos que funcionaram/falharam, conhecimento operacional).
 * Migration: 0032_agent_experiences (aplicação manual no Neon pelo mantenedor).
 */
export const agentExperiences = pgTable(
  "agent_experiences",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    subject: text("subject").notNull(),
    kind: text("kind").notNull(),
    method: text("method").notNull(),
    cause: text("cause"),
    obstacleKind: text("obstacle_kind"),
    failedMethod: text("failed_method"),
    alternatives: jsonb("alternatives").notNull().default([]),
    evidence: jsonb("evidence").notNull().default([]),
    limitations: jsonb("limitations").notNull().default([]),
    usefulFor: jsonb("useful_for").notNull().default([]),
    requirements: jsonb("requirements").notNull().default({}),
    missionId: uuid("mission_id"),
    conversationId: uuid("conversation_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("agent_experiences_user_subject_idx").on(t.userId, t.subject),
  ]
);


/**
 * Núcleo agêntico — snapshots do inventário de capacidades
 * (descoberta permanente; histórico versionado por usuário).
 * Migration: 0033_agentic_capability_snapshots (aplicação manual no Neon).
 */
export const agenticCapabilitySnapshots = pgTable(
  "agentic_capability_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    inventory: jsonb("inventory").notNull(),
    diffSummary: jsonb("diff_summary").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("agentic_capability_snapshots_user_created_idx").on(t.userId, t.createdAt),
  ]
);

/**
 * 0031 + 0041 — Control plane durável do Computador (sessões de navegador).
 *
 * A tabela é criada pela migration 0031 e consumida principalmente via SQL
 * cru em `apps/web/src/lib/computer/store.ts` (gate atômico por índice
 * parcial único + CAS de controle/canal). Aqui está a definição Drizzle de
 * referência (contrato com o banco; leituras de histórico/consultas).
 *
 * 0041 — Escritório Digital: `bot_id` identifica o bot dono da sessão.
 *   - Sessões de bot: no máximo UMA viva por (user_id, bot_id)
 *     (`computer_sessions_bot_live_uidx`, índice parcial único).
 *   - Sessões genéricas (bot_id NULL): no máximo UMA viva por instalação
 *     (`computer_sessions_single_generic_live_uidx`, política da 0031
 *     preservada e separada da equipe).
 */
export const computerSessions = pgTable(
  "computer_sessions",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id").notNull(),
    userId: text("user_id").notNull(),
    /** "creating" | "ready" | "reconnecting" vivos; "closed" | "expired" | "error". */
    status: text("status").notNull(),
    /** "agent" | "human". */
    controller: text("controller").notNull().default("agent"),
    controllerChangedAt: timestamp("controller_changed_at", { withTimezone: true }),
    humanActionUntil: timestamp("human_action_until", { withTimezone: true }),
    humanActionToken: text("human_action_token"),
    provider: text("provider").notNull(),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
    unitsUsed: integer("units_used").notNull().default(0),
    channelInstance: text("channel_instance"),
    channelExpiresAt: timestamp("channel_expires_at", { withTimezone: true }),
    billingMonth: text("billing_month").notNull(),
    error: text("error"),
    /** 0041 — bot dono da sessão (NULL = sessão genérica do navegador).
     *  ON DELETE SET NULL + trigger `computer_sessions_close_on_bot_unlink`:
     *  o desvínculo do bot FECHA qualquer sessão viva dele (expired, com
     *  motivo) antes de o NULL ser gravado — nenhum órfão vivo, nenhum
     *  conflito com o índice único genérico, histórico preservado. */
    botId: uuid("bot_id").references(() => agents.id, { onDelete: "set null" }),
    /** 0043 — geração do ciclo de vida que AUTORIZOU a reserva (NULL =
     *  sessão genérica ou pré-protocolo). Gravada NO MESMO statement do gate
     *  (`INSERT ... SELECT ... FROM agents ... FOR UPDATE`); a confirmação
     *  pós-createSession exige igualdade com `agents.lifecycle_generation`. */
    authorizedGeneration: integer("authorized_generation"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
  },
  (t) => [
    index("computer_sessions_user_conversation_idx").on(t.userId, t.conversationId),
    index("computer_sessions_lease_idx").on(t.leaseExpiresAt),
    index("computer_sessions_billing_month_idx").on(t.billingMonth),
    index("computer_sessions_bot_idx").on(t.botId, t.userId),
    /** Uma sessão viva genérica por instalação (política da 0031 preservada). */
    uniqueIndex("computer_sessions_single_generic_live_uidx")
      .on(sql`(1)`)
      .where(sql`"closed_at" IS NULL AND "bot_id" IS NULL`),
    /** Uma sessão viva por usuário+bot (bots distintos trabalham em paralelo). */
    uniqueIndex("computer_sessions_bot_live_uidx")
      .on(t.userId, t.botId)
      .where(sql`"closed_at" IS NULL AND "bot_id" IS NOT NULL`),
  ]
);

/**
 * Nix Autônomo — conhecimento estrutural do próprio repositório.
 * Migration: 0044_nix_self_knowledge (aplicação no Neon pelo mantenedor/ChatGPT).
 *
 * Uma linha por caminho escaneado, única por (user_id, repo, path).
 * `head_sha` permite refresh INCREMENTAL: HEAD inalterado ⇒ nada a refazer.
 * `risk_tier` alimenta a política de proteção proporcional (critical nunca
 * é auto-aprovado — ver lib/selfknowledge/riskPolicy).
 */
export const repoKnowledge = pgTable(
  "repo_knowledge",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    repo: text("repo").notNull(),
    headSha: text("head_sha").notNull(),
    path: text("path").notNull(),
    /** "file" | "dir" | "symlink". */
    kind: text("kind").notNull(),
    module: text("module"),
    purpose: text("purpose"),
    /** normal | relevant | critical. */
    riskTier: text("risk_tier").notNull().default("normal"),
    relations: jsonb("relations").notNull().default([]),
    size: integer("size"),
    sourceCommitSha: text("source_commit_sha"),
    scannedAt: timestamp("scanned_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("repo_knowledge_user_repo_path_uidx").on(t.userId, t.repo, t.path),
    index("repo_knowledge_user_repo_idx").on(t.userId, t.repo),
    index("repo_knowledge_user_module_idx").on(t.userId, t.module),
    index("repo_knowledge_user_risk_idx").on(t.userId, t.riskTier),
  ]
);

/**
 * Nix Autônomo — journal persistido do ciclo de autoevolução (12 passos).
 * Migration: 0044_nix_self_knowledge. Cada linha é UM ciclo; `step` permite
 * retomada sem trabalho redundante e dedup de findings por hash.
 */
export const evolutionCycles = pgTable(
  "evolution_cycles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** running | succeeded | failed | superseded. */
    status: text("status").notNull().default("running"),
    /** Passo corrente do ciclo (1..12). */
    step: integer("step").notNull().default(1),
    /** cron | manual | supervision. */
    trigger: text("trigger").notNull().default("cron"),
    baseHeadSha: text("base_head_sha"),
    findings: jsonb("findings").notNull().default([]),
    decisions: jsonb("decisions").notNull().default([]),
    results: jsonb("results").notNull().default([]),
    report: text("report"),
    missionId: uuid("mission_id"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    index("evolution_cycles_user_status_idx").on(t.userId, t.status),
    index("evolution_cycles_user_started_idx").on(t.userId, t.startedAt),
  ]
);

/**
 * Nix Autônomo v2 — análise de CONTEÚDO por arquivo (não apenas nome/caminho).
 * Migration: 0045_nix_deep_knowledge. `blob_sha` permite re-análise
 * incremental por ARQUIVO; `status` permite cobertura progressiva com
 * checkpoints até o repositório inteiro.
 */
export const repoAnalysis = pgTable(
  "repo_analysis",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    repo: text("repo").notNull(),
    headSha: text("head_sha").notNull(),
    path: text("path").notNull(),
    blobSha: text("blob_sha"),
    /** pending | analyzed | failed. */
    status: text("status").notNull().default("pending"),
    /** content | flow. */
    analysisKind: text("analysis_kind").notNull().default("content"),
    summary: text("summary"),
    /** Extraído do conteúdo: exports, rotas, tabelas, tools, providers, fluxos. */
    facts: jsonb("facts").notNull().default({}),
    relations: jsonb("relations").notNull().default([]),
    bytes: integer("bytes"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    analyzedAt: timestamp("analyzed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("repo_analysis_user_repo_path_uidx").on(t.userId, t.repo, t.path),
    index("repo_analysis_user_repo_status_idx").on(t.userId, t.repo, t.status),
    index("repo_analysis_user_repo_head_idx").on(t.userId, t.repo, t.headSha),
  ]
);

/**
 * Nix Autônomo v2 — cursor/checkpoint do scan profundo por (user, repo).
 * Migration: 0045_nix_deep_knowledge. Garante retomada após interrupção e
 * re-análise incremental quando o HEAD muda.
 */
export const repoScanState = pgTable(
  "repo_scan_state",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    repo: text("repo").notNull(),
    lastHeadSha: text("last_head_sha"),
    cursorPath: text("cursor_path"),
    coverageTotal: integer("coverage_total").notNull().default(0),
    coverageAnalyzed: integer("coverage_analyzed").notNull().default(0),
    coveragePartial: integer("coverage_partial").notNull().default(0),
    coverageUnsupported: integer("coverage_unsupported").notNull().default(0),
    coverageSkipped: integer("coverage_skipped").notNull().default(0),
    coverageFailed: integer("coverage_failed").notNull().default(0),
    lastFullScanAt: timestamp("last_full_scan_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("repo_scan_state_user_repo_uidx").on(t.userId, t.repo)]
);

/**
 * Nix Autônomo v2 — memória de pesquisa externa com dedup por pergunta,
 * fontes com EVIDÊNCIA de acesso (bytes/hash), alternativas avaliadas e
 * vínculo com a sessão anterior (detecção de mudanças).
 * Migration: 0045_nix_deep_knowledge.
 */
export const researchSessions = pgTable(
  "research_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    questionHash: text("question_hash").notNull(),
    question: text("question").notNull(),
    topic: text("topic").notNull(),
    /** running | succeeded | failed. */
    status: text("status").notNull().default("running"),
    sources: jsonb("sources").notNull().default([]),
    findings: jsonb("findings").notNull().default([]),
    alternatives: jsonb("alternatives").notNull().default([]),
    conclusions: text("conclusions"),
    previousSessionId: uuid("previous_session_id"),
    changedSinceLast: boolean("changed_since_last"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    index("research_sessions_user_qhash_idx").on(t.userId, t.questionHash, t.createdAt),
    index("research_sessions_user_topic_idx").on(t.userId, t.topic, t.createdAt),
  ]
);

/**
 * Nix Autônomo v2 — cursor de distribuição JUSTA do cron por usuário
 * (rotação por last_run_at: sem starvation, sem ciclos duplicados).
 * Migration: 0045_nix_deep_knowledge.
 */
export const cronCursors = pgTable("cron_cursors", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .unique("cron_cursors_user_id_key")
    .references(() => users.id, { onDelete: "cascade" }),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }),
  lastCycleId: uuid("last_cycle_id"),
  runs: integer("runs").notNull().default(0),
  /** Lease de execução atômica: enquanto lease_until > now(), outro worker não pode adquirir. */
  leaseUntil: timestamp("lease_until", { withTimezone: true }),
  leaseOwner: text("lease_owner"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Nix Autônomo v2 — auditoria das decisões de supervisão (causa, tentativa,
 * bot alvo, justificativa). Base para backoff e dedup de re-delegação.
 * Migration: 0045_nix_deep_knowledge.
 */
export const supervisionActions = pgTable(
  "supervision_actions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    missionId: uuid("mission_id").notNull(),
    attempt: integer("attempt").notNull().default(1),
    decision: text("decision").notNull(),
    cause: text("cause"),
    errorSummary: text("error_summary"),
    targetBotId: uuid("target_bot_id"),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("supervision_actions_user_mission_idx").on(t.userId, t.missionId, t.createdAt),
  ]
);

/**
 * M2 (caminho gratuito) — estado durável da sessão de navegador.
 * Migration: 0046_browser_session_states.
 *
 * O `storageState` do Playwright (cookies + localStorage) de um escopo, CIFRADO
 * (AES-256-GCM; ver `apps/web/src/lib/computer/browserSessionState.ts`). O
 * `scope` é a chave lógica do dono do estado — `store` (Bot Loja) na primeira
 * fatia; `bot:<uuid>` quando sessões de bot usarem o mesmo mecanismo. A linha
 * NUNCA é servida por rota de usuário: só código do servidor no worker lê e
 * escreve. Sem a tabela, o executor segue funcionando (coleta pública) e
 * apenas registra que a persistência falhou.
 */
export const browserSessionStates = pgTable("browser_session_states", {
  scope: text("scope").primaryKey(),
  storageStateEncrypted: text("storage_state_encrypted").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * M2 (caminho gratuito) — estado durável da sessão de terminal.
 * Migration: 0047_terminal_sessions.
 *
 * O estado do terminal de um escopo (cwd relativo à sandbox + env da sessão
 * + histórico dos últimos comandos), CIFRADO (AES-256-GCM; ver
 * `apps/web/src/lib/computer/terminalSessionState.ts`). O `scope` é a chave
 * lógica do dono do estado — `store` (Bot Loja) na segunda fatia;
 * `bot:<uuid>` / `mission:<uuid>` quando sessões de bot/missão usarem o
 * mesmo mecanismo. A linha NUNCA é servida por rota de usuário: só a tool
 * `process`, no worker, lê e escreve. Sem a tabela, a tool segue
 * funcionando (cada comando com cwd explícito) e apenas registra que a
 * persistência falhou.
 */
export const terminalSessions = pgTable("terminal_sessions", {
  scope: text("scope").primaryKey(),
  stateEncrypted: text("state_encrypted").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Bot Loja — histórico das rodadas para o painel (/bots/loja).
 * Migration: 0048_store_runs.
 *
 * Uma linha por rodada de `POST /api/bots/store/run` (agendada ou manual),
 * incluindo rodadas que falharam (`ok = false` + `error`): é o que o painel
 * mostra para acompanhar tudo sem abrir o artefato do GitHub Actions.
 * Conteúdo público (listings + roteiros + diagnósticos resumidos) — nenhum
 * segredo; `browserSession` guarda só booleanos/códigos de erro.
 *
 * Sem `user_id`: a rota da rodada é autenticada por CRON_SECRET, mesmo
 * isolamento de `browser_session_states` (0046). A leitura do painel exige
 * login. Sem a tabela, a rodada roda normal (persistência best-effort) e o
 * painel mostra "ainda não ativado".
 */
export const storeRuns = pgTable(
  "store_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slot: text("slot").notNull(),
    ok: boolean("ok").notNull(),
    error: text("error"),
    collected: integer("collected").notNull().default(0),
    ranked: jsonb("ranked").notNull().default([]),
    scripts: jsonb("scripts").notNull().default([]),
    scriptFailures: jsonb("script_failures").notNull().default([]),
    dropped: jsonb("dropped").notNull().default([]),
    tokensUsed: jsonb("tokens_used").notNull().default({}),
    callsMade: integer("calls_made").notNull().default(0),
    fellBack: boolean("fell_back").notNull().default(false),
    budgetExhausted: boolean("budget_exhausted").notNull().default(false),
    note: text("note"),
    diagnostics: jsonb("diagnostics").notNull().default([]),
    browserSession: jsonb("browser_session"),
    /**
     * Status operável por produto (painel): mapa chaveado por URL do
     * produto (ou título) → { chosen, affiliateLink, videoPosted,
     * scriptUsed }. Ver migration 0048 para a justificativa do jsonb.
     */
    itemStatus: jsonb("item_status").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("store_runs_created_at_idx").on(table.createdAt.desc().nullsFirst())]
);

/**
 * Bot Loja — pedidos de rodada manual feitos no painel (/bots/loja).
 * Migration: 0048_store_runs.
 *
 * Com token de disparo configurado no app, o pedido vira workflow_dispatch
 * imediato no browser-worker (`status = dispatched`); sem token, fica
 * `pending` e o worker consome na próxima execução, rodando o slot pedido
 * logo após a rodada agendada (`status = consumed` + `consumed_at`).
 */
export const storeRunRequests = pgTable(
  "store_run_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slot: text("slot").notNull(),
    status: text("status").notNull().default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
  },
  (table) => [index("store_run_requests_status_idx").on(table.status, table.createdAt)]
);

/**
 * Bot Loja — feed de atividade "ao vivo" da rodada (F2 do executor).
 * Migration: 0049_store_activity_events.
 *
 * Um evento por passo visível da rodada (início, coleta por nicho,
 * ranking, roteiro, screenshot da página pública de busca, fim/falha/
 * skip), agrupado por `run_key` (UUID gerado no início da rodada na rota
 * `POST /api/bots/store/run`). É o que o espaço do bot mostra enquanto a
 * rodada roda — sem navegador interativo: feed + screenshots periódicos.
 *
 * `screenshot` guarda JPEG em base64 (nullable; teto de 400 mil caracteres
 * aplicado na escrita em `storeActivity.ts` — acima disso a imagem é
 * descartada e `detail.screenshotDropped = true`). Só página pública de
 * busca, nenhum segredo/cookie/credencial. Retenção: últimas 12
 * `run_key`s (poda best-effort na escrita).
 *
 * Sem `user_id`, mesmo isolamento de `store_runs` (0048): a escrita vem
 * da rota autenticada por CRON_SECRET e a leitura do painel exige login.
 * Sem a tabela, a rodada roda normal (emissão best-effort) e o feed
 * mostra "ainda não ativado".
 */
export const storeActivityEvents = pgTable(
  "store_activity_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runKey: text("run_key").notNull(),
    slot: text("slot").notNull(),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    detail: jsonb("detail").notNull().default({}),
    screenshot: text("screenshot"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("store_activity_events_created_at_idx").on(table.createdAt.desc().nullsFirst()),
    index("store_activity_events_run_key_created_at_idx").on(table.runKey, table.createdAt),
  ]
);

/**
 * Bot Loja — vídeos gerados da fila de execução (F3 do executor).
 * Migration: 0050_store_videos.
 *
 * Um registro por produto aprovado com link de afiliado (fila da F1)
 * para o qual o Jadiel pediu vídeo no painel. O render roda no runner
 * do GitHub Actions (ffmpeg + TTS offline, motor template no formato
 * visual "provador" — modelo gerada animada é encaixe futuro atrás da
 * mesma interface, sem API generativa gratuita contínua viável hoje) e
 * o MP4 mora em URL pública (GitHub Releases do repo público); aqui
 * fica só o registro: produto, preço/data, voz, estado e evidência
 * (tempo de render, duração, tamanho). Nunca guardar MP4 no Neon.
 *
 * Estados: pending → rendering → generated → approved | rejected;
 * failed guarda o erro e pode ser pedido de novo (volta a pending).
 * Snapshot dos campos do produto na criação: o vídeo corresponde ao
 * anúncio/preço daquele momento, mesmo se a rodada seguinte mudar.
 * Sem a tabela, o painel mostra "ainda não ativado" e nada quebra.
 */
export const storeVideos = pgTable(
  "store_videos",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => storeRuns.id, { onDelete: "cascade" }),
    /** Chave do item na rodada (URL do produto ou título; ver F1). */
    itemKey: text("item_key").notNull(),
    slot: text("slot").notNull(),
    productTitle: text("product_title").notNull(),
    productUrl: text("product_url"),
    imageUrl: text("image_url"),
    affiliateLink: text("affiliate_link").notNull(),
    /** Etiqueta da rodada usada no gerador de links do ML. */
    tag: text("tag").notNull().default(""),
    sellerName: text("seller_name"),
    /** Preço em centavos no momento do pedido (preço datado no vídeo). */
    priceCents: integer("price_cents").notNull(),
    previousPriceCents: integer("previous_price_cents"),
    discountPercent: integer("discount_percent"),
    installments: jsonb("installments"),
    script: text("script").notNull().default(""),
    caption: text("caption"),
    /** pending | rendering | generated | approved | rejected | failed */
    state: text("state").notNull().default("pending"),
    /** Motor de geração (ex.: "template-ffmpeg"; futuro: provador generativo). */
    engine: text("engine"),
    /** Voz usada no TTS (ex.: "kokoro:pf_dora", "none"). */
    voice: text("voice"),
    /** URL pública do MP4 (GitHub Releases); null até gerar. */
    videoUrl: text("video_url"),
    renderMs: integer("render_ms"),
    durationSec: integer("duration_sec"),
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("store_videos_run_item_uidx").on(table.runId, table.itemKey),
    index("store_videos_state_created_at_idx").on(table.state, table.createdAt),
    index("store_videos_created_at_idx").on(table.createdAt.desc().nullsFirst()),
  ]
);

/**
 * Cofre de credenciais do bot (F4 do executor).
 * Migration: 0051_bot_vault_mandates_publications.
 *
 * Formato final (sem retrabalho): uma linha por credencial guardada pelo
 * Jadiel para um bot — site/rótulo, usuário MASCARADO (a listagem nunca
 * mostra o usuário inteiro nem o segredo), segredo cifrado AES-256-GCM
 * (`lib/connectors/crypto.ts`, mesma chave de ambiente dos tokens de
 * conectores — nenhum segredo de ambiente novo) e último uso. O valor
 * NUNCA volta ao cliente depois de salvo, nunca entra em log nem no
 * contexto do modelo; o runtime decifra só no servidor, no momento do
 * uso (`lib/bots/botVault.ts`).
 *
 * `purpose` identifica o uso programático (ex.: "instagram_publish" é a
 * primeira credencial real — token do Meta; "generic" para o resto).
 * No máximo UMA credencial ativa por (usuário, bot, purpose) fora do
 * genérico: salvar de novo substitui (rotação de token sem duplicar).
 * `metadata` guarda dados não-secretos do uso (ex.: igUserId/username).
 *
 * Modelo de confiança honesto: a chave de cifra fica em segredo de
 * ambiente; protege contra vazamento só do banco e exposição casual,
 * não contra comprometimento total do servidor. Sem a tabela, a aba
 * Cofre mostra "ainda não ativado" e nada quebra.
 */
export const botCredentials = pgTable(
  "bot_credentials",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    botId: uuid("bot_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    /** Site/serviço da credencial (ex.: "instagram.com"). */
    site: text("site").notNull(),
    /** Rótulo humano (ex.: "Token Meta — publicação Instagram"). */
    label: text("label").notNull(),
    /** Usuário mascarado para exibição (ex.: "j***l"); nunca o inteiro. */
    usernameMasked: text("username_masked"),
    /** Uso programático: "instagram_publish" | "generic" | futuros. */
    purpose: text("purpose").notNull().default("generic"),
    /** Segredo cifrado AES-256-GCM (iv:tag:ciphertext em base64url). */
    secretEncrypted: text("secret_encrypted").notNull(),
    /** Dados NÃO-secretos do uso (ex.: { igUserId, username }). */
    metadata: jsonb("metadata").notNull().default({}),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("bot_credentials_user_bot_idx").on(table.userId, table.botId),
    index("bot_credentials_bot_id_idx").on(table.botId),
    uniqueIndex("bot_credentials_user_bot_purpose_uidx")
      .on(table.userId, table.botId, table.purpose)
      .where(sql`"purpose" <> 'generic'`),
  ]
);

/**
 * Mandato por bot (F4 do executor; desenho em
 * autonomia-travas-estudo-2026-12-12.md).
 * Migration: 0051_bot_vault_mandates_publications.
 *
 * Autorização prévia, escopada e com limites, concedida pelo Jadiel a um
 * bot para UMA capability canônica (ex.: "meta.instagram_publish_reel").
 * `constraints` jsonb: { maxPerDay, targets, declaredAccount, ... } —
 * a validação de domínio (teto do dia, conta declarada, item aprovado)
 * acontece no serviço da capability; o `guardWrite` revalida a linha
 * (existe, é do usuário/bot, capability casa, não revogada/expirada)
 * antes de auto-aprovar o gate. Fora do mandato → card humano ou recusa
 * explicada, nunca execução silenciosa.
 *
 * No máximo um mandato ATIVO por (usuário, bot, capability): conceder de
 * novo atualiza os limites; revogar marca `revoked_at` (histórico fica).
 */
export const botMandates = pgTable(
  "bot_mandates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    botId: uuid("bot_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    /** Capability canônica `provider.capability`. */
    capability: text("capability").notNull(),
    /** Limites do mandato (maxPerDay, targets, declaredAccount, ...). */
    constraints: jsonb("constraints").notNull().default({}),
    /** Quem concedeu (ex.: "jadiel" via painel). */
    grantedBy: text("granted_by").notNull().default("jadiel"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("bot_mandates_user_bot_idx").on(table.userId, table.botId),
    index("bot_mandates_bot_id_idx").on(table.botId),
    uniqueIndex("bot_mandates_user_bot_capability_active_uidx")
      .on(table.userId, table.botId, table.capability)
      .where(sql`"revoked_at" IS NULL`),
  ]
);

/**
 * Publicações de vídeos da fila (F4 Instagram; F5 YouTube reusa).
 * Migration: 0051_bot_vault_mandates_publications.
 *
 * Uma linha por (vídeo, canal): estado do ciclo
 * publishing → published | failed, evidência (media id, permalink,
 * horário, gate que autorizou) e erro honesto quando falha. O
 * `container_id` do Instagram fica gravado para retomar a publicação
 * se o processamento do container passar do tempo da requisição —
 * clicar Publicar de novo continua de onde parou, sem duplicar post.
 * Nunca guarda token nem segredo.
 */
export const storePublications = pgTable(
  "store_publications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    videoId: uuid("video_id")
      .notNull()
      .references(() => storeVideos.id, { onDelete: "cascade" }),
    /** "instagram" | "youtube" (F5). */
    channel: text("channel").notNull(),
    /** publishing | published | failed */
    state: text("state").notNull().default("publishing"),
    /** Conta alvo (ex.: ig user id) — alvo do mandato, não segredo. */
    accountId: text("account_id"),
    /** Container de mídia do Instagram aguardando processamento. */
    containerId: text("container_id"),
    mediaId: text("media_id"),
    permalink: text("permalink"),
    /** Write gate que autorizou esta publicação (auditoria). */
    gateId: uuid("gate_id"),
    /** Mandato que cobriu a publicação, quando foi o caso. */
    mandateId: uuid("mandate_id"),
    error: text("error"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("store_publications_video_channel_uidx").on(table.videoId, table.channel),
    index("store_publications_channel_state_idx").on(table.channel, table.state),
    index("store_publications_published_at_idx").on(table.publishedAt.desc().nullsFirst()),
  ]
);

/**
 * Livro de conversão do Bot Loja (F6 do executor).
 * Migration: 0052_store_conversion_entries.
 *
 * O ML não tem API/webhook de afiliado: cliques/pedidos/comissão por
 * etiqueta só existem no painel Afiliados e Criadores → Métricas. Uma
 * linha = um lançamento manual do Jadiel (1x/semana, minutos): etiqueta
 * da rodada, canal onde o link foi divulgado, período lido no painel e
 * os 4 números. Lançar de novo a mesma (etiqueta, canal, período)
 * corrige a linha (upsert) — erro de digitação não vira dado duplicado.
 *
 * É deste livro que o ranking aprende (bônus para produto/faixa que
 * vendeu, `daysWithoutSale` real) e que a revisão de mandato tira
 * evidência. Sem lançamento, nada muda: ausência de registro NUNCA é
 * tratada como venda zero.
 *
 * Sem `user_id`, mesmo isolamento de `store_runs` (0048): operador
 * único, leitura/escrita do painel exigem login. Sem a tabela, a aba
 * Conversão mostra "ainda não ativado" e as rodadas seguem normais.
 */
export const storeConversionEntries = pgTable(
  "store_conversion_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Etiqueta do gerador de links do ML (ex.: "plutao-20261213-ranking"). */
    tag: text("tag").notNull(),
    /** Onde o link foi divulgado: "instagram" | "youtube" | "geral". */
    channel: text("channel").notNull().default("geral"),
    /** Início do período lido no painel do ML (YYYY-MM-DD, America/Sao_Paulo). */
    periodStart: text("period_start").notNull(),
    /** Fim do período lido no painel do ML (YYYY-MM-DD, inclusive). */
    periodEnd: text("period_end").notNull(),
    clicks: integer("clicks").notNull().default(0),
    orders: integer("orders").notNull().default(0),
    /** Comissão do período em centavos (nunca float para dinheiro). */
    commissionCents: integer("commission_cents").notNull().default(0),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("store_conversion_entries_tag_channel_period_uidx").on(
      table.tag,
      table.channel,
      table.periodStart,
      table.periodEnd
    ),
    index("store_conversion_entries_tag_idx").on(table.tag),
    index("store_conversion_entries_period_end_idx").on(table.periodEnd.desc().nullsFirst()),
  ]
);

/**
 * Servidores MCP personalizados (fatia 6 da frente de UX/F7).
 * Migration: 0053_custom_mcp_servers.
 *
 * Antes desta tabela, o botão "Registrar Servidor MCP Personalizado"
 * só mostrava um toast e limpava o formulário — o "Tabsus"
 * (mcp.csx.app) que o Jadiel registrou em 2026-12-12 não estava salvo
 * em lugar nenhum e não havia cliente MCP no repo. Agora o registro é
 * real: nome, URL https validada contra SSRF (egress guard), transporte
 * detectado, estado do último teste e as ferramentas reais listadas.
 *
 * Servidor MCP é código de terceiro: a credencial opcional fica
 * cifrada AES-256-GCM (mesmo padrão do cofre/conectores) e nunca volta
 * ao cliente; ferramenta de escrita só executa com Write Gate humano
 * (denylist de auto-aprovação); descrição de ferramenta é conteúdo não
 * confiável. Sem a tabela, a seção mostra "ainda não ativado" e nada
 * quebra.
 */
export const customMcpServers = pgTable(
  "custom_mcp_servers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Nome dado pelo usuário (ex.: "Tabsus"). */
    name: text("name").notNull(),
    /** URL https pública do endpoint MCP (validada, sem credencial). */
    url: text("url").notNull(),
    /** "streamable_http" | "sse" | "unknown" (detectado no teste). */
    transport: text("transport").notNull().default("unknown"),
    /** Credencial opcional cifrada (Bearer); nunca volta ao cliente. */
    secretEncrypted: text("secret_encrypted"),
    /**
     * OAuth de cliente MCP (fatia 6, extensão): descoberta PRM/AS,
     * registro dinâmico ou CIMD ou client_id manual, PKCE + state,
     * tokens cifrados AES-256-GCM. Nenhum token volta ao cliente.
     */
    oauthIssuer: text("oauth_issuer"),
    oauthAuthorizationEndpoint: text("oauth_authorization_endpoint"),
    oauthTokenEndpoint: text("oauth_token_endpoint"),
    oauthRevocationEndpoint: text("oauth_revocation_endpoint"),
    oauthRegistrationEndpoint: text("oauth_registration_endpoint"),
    oauthResource: text("oauth_resource"),
    oauthScope: text("oauth_scope"),
    oauthClientId: text("oauth_client_id"),
    oauthClientSecretEncrypted: text("oauth_client_secret_encrypted"),
    oauthTokenAuthMethod: text("oauth_token_auth_method"),
    oauthAccessTokenEncrypted: text("oauth_access_token_encrypted"),
    oauthRefreshTokenEncrypted: text("oauth_refresh_token_encrypted"),
    oauthTokenExpiresAt: timestamp("oauth_token_expires_at", { withTimezone: true }),
    /** Hash SHA-256 do state pendente (o state cru nunca é gravado). */
    oauthPendingStateHash: text("oauth_pending_state_hash"),
    oauthCodeVerifierEncrypted: text("oauth_code_verifier_encrypted"),
    oauthPendingExpiresAt: timestamp("oauth_pending_expires_at", { withTimezone: true }),
    /** "untested" | "connected" | "error". */
    state: text("state").notNull().default("untested"),
    /** Ferramentas reais do último teste: [{name, description, readOnly}]. */
    tools: jsonb("tools").notNull().default([]),
    /** Erro honesto do último teste/chamada (sem segredo). */
    lastError: text("last_error"),
    lastTestedAt: timestamp("last_tested_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("custom_mcp_servers_user_idx").on(table.userId),
    uniqueIndex("custom_mcp_servers_user_url_uidx").on(table.userId, table.url),
  ]
);

/**
 * Recovery codes for account MFA.
 * Present in the verified Neon production schema; included here so fresh
 * databases and schema snapshots do not silently omit the existing table.
 */
export const backupCodes = pgTable(
  "backup_codes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("backup_codes_user_id_idx").on(table.userId)]
);

/**
 * Encrypted TOTP secrets for account MFA.
 * The database stores ciphertext only; plaintext secret handling stays in
 * the authentication service and must never be exposed by schema tooling.
 */
export const totpSecrets = pgTable(
  "totp_secrets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    secretEnc: text("secret_enc").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  },
  (table) => [
    unique("totp_secrets_user_id_key").on(table.userId),
    index("totp_secrets_user_id_idx").on(table.userId),
  ]
);
