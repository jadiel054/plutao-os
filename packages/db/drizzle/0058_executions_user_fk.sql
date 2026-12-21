-- 0058: restore the missing executions.user_id -> users.id relationship.
-- The legacy 0001 migration already creates this FK on a fresh database, while
-- some existing production databases drifted and were missing it. Therefore
-- this migration must be safe both after 0001 and on an existing database.
-- Never silently accept a same-name constraint with a different definition.

DO $$
DECLARE
  existing_fk record;
  user_id_attnum smallint;
BEGIN
  SELECT attnum
    INTO user_id_attnum
    FROM pg_attribute
   WHERE attrelid = 'public.executions'::regclass
     AND attname = 'user_id'
     AND NOT attisdropped;

  IF user_id_attnum IS NULL THEN
    RAISE EXCEPTION '0058 cannot find public.executions.user_id';
  END IF;

  SELECT contype, confrelid, confdeltype, conkey
    INTO existing_fk
    FROM pg_constraint
   WHERE conrelid = 'public.executions'::regclass
     AND conname = 'executions_user_id_users_id_fk';

  IF NOT FOUND THEN
    ALTER TABLE public.executions
      ADD CONSTRAINT executions_user_id_users_id_fk
      FOREIGN KEY (user_id) REFERENCES public.users(id)
      ON DELETE CASCADE NOT VALID;
  ELSIF existing_fk.contype <> 'f'
     OR existing_fk.confrelid <> 'public.users'::regclass
     OR existing_fk.confdeltype <> 'c'
     OR existing_fk.conkey <> ARRAY[user_id_attnum]::smallint[] THEN
    RAISE EXCEPTION
      '0058 found executions_user_id_users_id_fk with an unexpected definition; refusing to continue';
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE public.executions
  VALIDATE CONSTRAINT executions_user_id_users_id_fk;
