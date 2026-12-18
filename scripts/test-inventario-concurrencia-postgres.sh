#!/usr/bin/env bash
# Only CI's disposable Postgres service. Reject any non-local connection.
set -euo pipefail
[[ "${PGHOST:-}" == 127.0.0.1 && "${PGDATABASE:-}" == chipre_inventory_qa ]] || { echo 'Solo Postgres efímero local chipre_inventory_qa'; exit 2; }
sql() { psql -X -v ON_ERROR_STOP=1 -At "$@"; }
expect() { if [[ "$1" != "$2" ]]; then printf 'FALLA: %s (resultado %s)\n' "$3" "$1"; exit 1; fi; printf 'OK: %s\n' "$3"; }
wait_activity() {
  local name="$1" predicate="$2" count
  for _ in {1..100}; do
    count="$(sql -c "select count(*) from pg_stat_activity where application_name='$name' and ($predicate)")"
    [[ "$count" == 1 ]] && return 0
    sleep .1
  done
  echo "FALLA: no se observó la actividad $name"; exit 1
}
sql -c 'create role anon nologin; create role authenticated nologin; create schema extensions; create extension pgcrypto with schema extensions; grant usage on schema extensions to anon, authenticated;'
for f in supabase/schema.sql supabase/checkin.sql supabase/estadias.sql; do sql -q -f "$f"; done
while read -r f; do sql -q -f "$f"; done < <(grep -oE "supabase/migrations/[0-9]+_[A-Za-z0-9_]+\.sql" scripts/backend-local.mjs)
sql -q <<'SQL'
insert into private.admin(id,hash) values(1,extensions.crypt('admin-test-123',extensions.gen_salt('bf')));
insert into private.habitaciones_fisicas(habitacion) values('QA-C1'),('QA-C2');
update private.inventario_config set inspeccion_inicial_desde=now()-interval '1 day',padron_confirmado=true,reservas_revisadas=true,cobertura_desde=current_date-2,cobertura_hasta_exclusiva=current_date+3 where id=1;
insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
values ('QA-C1',0,'ARS',1,current_date,'Fixture',0,1,1,1,current_date-1,now()-interval '1 day'), ('QA-C2',0,'ARS',1,current_date,'Fixture',0,1,1,1,current_date-1,now()-interval '1 day');
SQL
activate="public.admin_inventario_config_guardar('admin-test-123',true,true,true,current_date-2,current_date+3,true)"
# Writer holds an uncommitted checkout. Owner activation must refuse promptly.
PGAPPNAME=qa_checkout-first sql -q <<'SQL' &
begin;
update private.estadias set salio_en=now(),salio_por='Fixture' where habitacion='QA-C1';
select pg_sleep(8);
commit;
SQL
writer=$!
wait_activity qa_checkout-first "wait_event='PgSleep'"
expect "$(sql -c "select $activate->>'error'")" inventario_reintentar_actividad 'activación no cruza un checkout concurrente'
expect "$(sql -c 'select habilitado from private.inventario_config where id=1')" f 'permanece apagado después del rechazo'
wait "$writer"
expect "$(sql -c "select $activate->>'ok'")" true 'activación posterior al checkout'
expect "$(sql -c "select estado_operativo from private.habitaciones_fisicas where habitacion='QA-C1'")" falta_limpiar 'se deriva dirty, no ocupada obsoleta'
# Owner activation holds all evidence locks; subsequent checkout must wait and run
# with fresh enabled config. Re-enter the activation RPC for the second session.
PGAPPNAME=qa_activation-first sql -q <<SQL &
begin;
select $activate;
select pg_sleep(8);
commit;
SQL
owner=$!
wait_activity qa_activation-first "wait_event='PgSleep'"
PGAPPNAME=qa_checkout-second sql -q -c "update private.estadias set salio_en=now(),salio_por='Fixture' where habitacion='QA-C2'" &
writer=$!
wait_activity qa_checkout-second "wait_event_type='Lock'"
wait "$owner"
wait "$writer"
expect "$(sql -c "select estado_operativo from private.habitaciones_fisicas where habitacion='QA-C2'")" falta_limpiar 'el checkout que espera la activación actualiza a falta limpiar'
echo 'Concurrencia PostgreSQL: OK'
