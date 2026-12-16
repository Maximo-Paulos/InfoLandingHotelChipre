-- Apaga los pilotos nuevos de inventario, media jornada y recordatorios.
-- Preserva todas las filas, auditorías, colas e historial; no elimina objetos.
-- Uso obligatorio: psql -X -v ON_ERROR_STOP=1 -v expected_db='<nombre exacto>' -f scripts/rollback-disable-pilots.sql
\set ON_ERROR_STOP on
\if :{?expected_db}
\else
  \echo 'FALTA -v expected_db=<nombre exacto de la base destino>; no se hicieron cambios.'
  \quit 3
\endif

BEGIN;
SET LOCAL app.rollback_expected_database = :'expected_db';

DO $$
DECLARE
  v_expected text := current_setting('app.rollback_expected_database', true);
  v_job bigint;
BEGIN
  IF v_expected IS NULL OR v_expected = '' OR current_database() <> v_expected THEN
    RAISE EXCEPTION 'Destino inesperado: la base actual no coincide con expected_db; rollback detenido.';
  END IF;

  UPDATE private.inventario_config SET habilitado = false, actualizado_en = now(), actualizado_por = 'runbook-reversion'
    WHERE id = 1;
  UPDATE private.media_jornada_config SET habilitada = false, cambiado_en = now(), cambiado_por = 'runbook-reversion'
    WHERE id = 1;
  UPDATE private.salidas_recordatorios_config SET habilitado = false, cambiado_en = now(), cambiado_por = 'runbook-reversion'
    WHERE id = 1;

  -- Solo jobs creados por esta miniapp; nunca altera otros jobs de pg_cron.
  IF to_regnamespace('cron') IS NOT NULL THEN
    FOR v_job IN EXECUTE 'SELECT jobid FROM cron.job WHERE jobname = $1' USING 'hotel-chipre-salidas-recordatorios'
    LOOP
      EXECUTE 'SELECT cron.unschedule($1)' USING v_job;
    END LOOP;
  END IF;
END;
$$;

COMMIT;
