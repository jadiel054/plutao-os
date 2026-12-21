-- Application-owned session cleanup trigger; included as custom SQL because
-- Drizzle schema declarations do not model PostgreSQL trigger functions.
CREATE OR REPLACE FUNCTION public.close_bot_session_on_unlink()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF OLD.bot_id IS NOT NULL AND NEW.bot_id IS NULL AND NEW.closed_at IS NULL THEN
    NEW.status := 'expired';
    NEW.closed_at := now();
    NEW.error := COALESCE(NEW.error, 'bot desvinculado/removido: sessão encerrada automaticamente');
  END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE TRIGGER computer_sessions_close_on_bot_unlink
BEFORE UPDATE OF bot_id ON public.computer_sessions
FOR EACH ROW
EXECUTE FUNCTION public.close_bot_session_on_unlink();
