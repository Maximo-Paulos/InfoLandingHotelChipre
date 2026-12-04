-- One daily invocation at 13:00 UTC = 10:00 America/Argentina/Buenos_Aires.
-- The business function counts only and deduplicates atomically by local date.
-- Refuse to overwrite a different job or create a second job targeting the helper.
DO $$
DECLARE
  v_count integer;
BEGIN
  IF EXISTS (
    SELECT 1 FROM cron.job
     WHERE jobname <> 'hotel-chipre-push-salidas-diarias'
       AND command ILIKE '%push_salidas_diarias_cron%'
  ) THEN
    RAISE EXCEPTION 'Another cron job already targets the daily push function';
  END IF;

  SELECT count(*) INTO v_count
    FROM cron.job
   WHERE jobname = 'hotel-chipre-push-salidas-diarias';

  IF v_count = 0 THEN
    PERFORM cron.schedule(
      'hotel-chipre-push-salidas-diarias',
      '0 13 * * *',
      'select private.push_salidas_diarias_cron();'
    );
  ELSIF v_count = 1 AND EXISTS (
    SELECT 1
      FROM cron.job
     WHERE jobname = 'hotel-chipre-push-salidas-diarias'
       AND schedule = '0 13 * * *'
       AND command = 'select private.push_salidas_diarias_cron();'
       AND active
       AND username = 'postgres'
       AND database = 'postgres'
  ) THEN
    NULL;
  ELSE
    RAISE EXCEPTION 'Existing daily push job differs; refusing to replace it';
  END IF;
END
$$;
