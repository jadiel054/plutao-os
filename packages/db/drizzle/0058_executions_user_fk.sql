-- 0058: restore the missing executions.user_id -> users.id relationship.
-- The existing 44 rows were checked for orphans before this was applied in production.
-- NOT VALID keeps the ADD step brief; VALIDATE then verifies all existing rows.
ALTER TABLE public.executions
  ADD CONSTRAINT executions_user_id_users_id_fk
  FOREIGN KEY (user_id) REFERENCES public.users(id)
  ON DELETE CASCADE NOT VALID;
--> statement-breakpoint
ALTER TABLE public.executions
  VALIDATE CONSTRAINT executions_user_id_users_id_fk;
