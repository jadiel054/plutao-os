-- 0059: reconcile production schema objects missing from the historical DDL.
-- All changes were tested on a disposable Neon branch before production.
-- Existing rows were checked for orphans; all four FK checks returned zero.
-- Idempotent: existing constraints are definition-checked, never overwritten.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.missions'::regclass
      AND conname = 'missions_bot_id_agents_id_fk'
      AND pg_get_constraintdef(oid) <> 'FOREIGN KEY (bot_id) REFERENCES agents(id) ON DELETE SET NULL'
  ) THEN
    RAISE EXCEPTION 'missions_bot_id_agents_id_fk exists with an unexpected definition';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.missions'::regclass
      AND conname = 'missions_bot_id_agents_id_fk'
  ) THEN
    ALTER TABLE public.missions
      ADD CONSTRAINT missions_bot_id_agents_id_fk
      FOREIGN KEY (bot_id) REFERENCES public.agents(id)
      ON DELETE SET NULL NOT VALID;
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE public.missions VALIDATE CONSTRAINT missions_bot_id_agents_id_fk;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.artifacts'::regclass
      AND conname = 'artifacts_user_id_users_id_fk'
      AND pg_get_constraintdef(oid) <> 'FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE'
  ) THEN
    RAISE EXCEPTION 'artifacts_user_id_users_id_fk exists with an unexpected definition';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.artifacts'::regclass
      AND conname = 'artifacts_user_id_users_id_fk'
  ) THEN
    ALTER TABLE public.artifacts
      ADD CONSTRAINT artifacts_user_id_users_id_fk
      FOREIGN KEY (user_id) REFERENCES public.users(id)
      ON DELETE CASCADE NOT VALID;
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE public.artifacts VALIDATE CONSTRAINT artifacts_user_id_users_id_fk;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.artifacts'::regclass
      AND conname = 'artifacts_mission_id_missions_id_fk'
      AND pg_get_constraintdef(oid) <> 'FOREIGN KEY (mission_id) REFERENCES missions(id) ON DELETE SET NULL'
  ) THEN
    RAISE EXCEPTION 'artifacts_mission_id_missions_id_fk exists with an unexpected definition';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.artifacts'::regclass
      AND conname = 'artifacts_mission_id_missions_id_fk'
  ) THEN
    ALTER TABLE public.artifacts
      ADD CONSTRAINT artifacts_mission_id_missions_id_fk
      FOREIGN KEY (mission_id) REFERENCES public.missions(id)
      ON DELETE SET NULL NOT VALID;
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE public.artifacts VALIDATE CONSTRAINT artifacts_mission_id_missions_id_fk;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.bot_messages'::regclass
      AND conname = 'bot_messages_processing_mission_id_missions_id_fk'
      AND pg_get_constraintdef(oid) <> 'FOREIGN KEY (processing_mission_id) REFERENCES missions(id) ON DELETE SET NULL'
  ) THEN
    RAISE EXCEPTION 'bot_messages_processing_mission_id_missions_id_fk exists with an unexpected definition';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.bot_messages'::regclass
      AND conname = 'bot_messages_processing_mission_id_missions_id_fk'
  ) THEN
    ALTER TABLE public.bot_messages
      ADD CONSTRAINT bot_messages_processing_mission_id_missions_id_fk
      FOREIGN KEY (processing_mission_id) REFERENCES public.missions(id)
      ON DELETE SET NULL NOT VALID;
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE public.bot_messages VALIDATE CONSTRAINT bot_messages_processing_mission_id_missions_id_fk;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS artifacts_user_id_idx
  ON public.artifacts USING btree (user_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS artifacts_mission_id_idx
  ON public.artifacts USING btree (mission_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS consent_records_user_scope_idx
  ON public.consent_records USING btree (user_id, scope);
--> statement-breakpoint
ALTER TABLE public.sessions ALTER COLUMN created_at SET DEFAULT now();
