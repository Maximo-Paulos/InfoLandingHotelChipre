#!/usr/bin/env bash
# Disposable CI PostgreSQL only. Never point this at a hotel database.
set -euo pipefail
[[ "${PGHOST:-}" == 127.0.0.1 && "${PGDATABASE:-}" == chipre_inventory_hotfix_qa ]] || { echo 'Solo PostgreSQL efímero chipre_inventory_hotfix_qa'; exit 2; }
sql() { psql -X -v ON_ERROR_STOP=1 -At "$@"; }
expect() { if [[ "$1" != "$2" ]]; then printf 'FALLA: %s (resultado %s)\n' "$3" "$1"; exit 1; fi; printf 'OK: %s\n' "$3"; }
wait_activity() {
  local count
  for _ in {1..100}; do
    count="$(sql -c "select count(*) from pg_stat_activity where application_name='qa_hotfix_writer' and wait_event='PgSleep'")"
    [[ "$count" == 1 ]] && return 0
    sleep .1
  done
  echo 'FALLA: no se observó la escritura concurrente'; exit 1
}
sql -c 'create schema extensions; create extension pgcrypto with schema extensions; grant usage on schema extensions to anon, authenticated;'
# Con el mismo propietario sin SUPERUSER para el esquema anterior y la actualización.
sql -q <<'SQL'
create role chipre_qa_migrador nologin nosuperuser nobypassrls;
grant create on database chipre_inventory_hotfix_qa to chipre_qa_migrador;
grant usage,create on schema public to chipre_qa_migrador;
grant usage on schema extensions to chipre_qa_migrador;
SQL
export PGOPTIONS='-c role=chipre_qa_migrador'
expect "$(sql -c "select (current_user='chipre_qa_migrador' and not rolsuper and not rolbypassrls)::text from pg_roles where rolname=current_user")" true 'migrador sin SUPERUSER ni BYPASSRLS'
for f in supabase/schema.sql supabase/checkin.sql supabase/estadias.sql; do sql -q -f "$f"; done
while read -r f; do sql -q -f "$f"; done < <(grep -oE "supabase/migrations/[0-9]+_[A-Za-z0-9_]+\\.sql" scripts/backend-local.mjs)
# PostgreSQL local puede admitir opciones personalizadas que Supabase rechaza.
if grep -Eiq 'set[[:space:]]+app[.]|set_config[[:space:]]*[(]|current_setting[[:space:]]*[(]' supabase/migrations/20261226010000_correccion_reserva_dueno.sql; then
  echo 'FALLA: el editor no debe depender de parámetros de sesión'; exit 1
fi
# Apply the new migrations in the proposed release order.
for f in \
  supabase/migrations/20261223050000_reservas_correccion_historica.sql \
  supabase/migrations/20261223030000_inventario_tablero_historial_checkins.sql \
  supabase/migrations/20261223040000_reservas_edicion_solo_dueno.sql \
  supabase/migrations/20261223060000_inventario_corregir_vinculo_activo.sql \
  supabase/migrations/20261224010000_inventario_ocupaciones_fechadas.sql \
  supabase/migrations/20261226010000_correccion_reserva_dueno.sql; do
  sql -q -f "$f"
done
unset PGOPTIONS
sql -q <<'SQL'
insert into private.admin(id,hash) values(1,extensions.crypt('admin-test-123',extensions.gen_salt('bf')));
insert into private.habitaciones_fisicas(habitacion) values('5'),('11'),('104');
insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
values ('104',1000,'ARS',2,current_date,'Fixture',1000,1,2,1,(now() at time zone 'America/Argentina/Buenos_Aires')::date-1,now()-interval '1 day');
insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
select 99001,'{}'::jsonb,'{}'::jsonb,'104',id from private.estadias where habitacion='104';
SQL
eid="$(sql -c "select id from private.estadias where habitacion='104'")"
cid="$(sql -c "select id from private.checkins where estadia_id=$eid")"
link="public.admin_inventario_vincular_checkin_inicial('admin-test-123','9a999999-aaaa-4000-8000-000000000001',$cid,$eid,'5','Vínculo sintético')"
PGAPPNAME=qa_hotfix_writer sql -q <<SQL &
begin;
update private.checkins set editado_en=now() where id=$cid;
select pg_sleep(6);
commit;
SQL
writer=$!
wait_activity
expect "$(sql -c "select $link->>'error'")" inventario_reintentar_actividad 'el guardado no cruza una escritura de check-in en PostgreSQL'
wait "$writer"
expect "$(sql -c "select $link->>'ok'")" true 'el mismo check-in puede vincularse después de terminar la escritura'
expect "$(sql -c "select (habitacion='5' and salio_en is null and monto=1000)::text from private.estadias where id=$eid")" true 'vincular conserva reserva, salida y monto'
move="public.admin_inventario_vinculo_corregir('admin-test-123','9a999999-aaaa-4000-8000-000000000002',$eid,'5','5','11','Corrección sintética')"
# A concurrent checkout takes the stay lock; correction must reject and must not
# invent or reverse a checkout. The synthetic checkout is rolled back.
PGAPPNAME=qa_hotfix_writer sql -q <<SQL &
begin;
update private.estadias set salio_en=now(),salio_por='Fixture' where id=$eid;
select pg_sleep(6);
rollback;
SQL
writer=$!
wait_activity
expect "$(sql -c "select $move->>'error'")" inventario_reintentar_actividad 'la corrección no cruza un checkout concurrente'
wait "$writer"
expect "$(sql -c "select $move->>'ok'")" true 'la corrección explícita del vínculo activo funciona'
expect "$(sql -c "select $move->>'idempotente'")" true 'repetir la solicitud no duplica el movimiento'
expect "$(sql -c "select (habitacion='11' and salio_en is null and monto=1000)::text from private.estadias where id=$eid")" true 'corregir conserva salida y monto sin checkout'
expect "$(sql -c "select count(*) from private.habitaciones_limpiezas where estadia_id=$eid")" 0 'no se inventó una limpieza'
echo 'Hotfix PostgreSQL: OK'

sql -c "insert into private.habitaciones_fisicas(habitacion) values ('61')"
dated_room="$(sql -c "select id from private.habitaciones_fisicas where habitacion='61'")"
dated_date="(now() at time zone 'America/Argentina/Buenos_Aires')::date"
daterpc="public.admin_inventario_ocupacion_guardar('admin-test-123',$dated_room,'crear',null,null,$dated_date,$dated_date+1,null,'Ocupación sintética')"
PGAPPNAME=qa_hotfix_writer sql -q <<SQL &
begin;
update private.checkins set editado_en=now() where id=$cid;
select pg_sleep(6);
rollback;
SQL
writer=$!
wait_activity
expect "$(sql -c "select $daterpc->>'error'")" inventario_reintentar_actividad 'ocupación fechada detecta escritura concurrente'
wait "$writer"
expect "$(sql -c "select $daterpc->>'ok'")" true 'ocupación de una noche guardada'
expect "$(sql -c "select $daterpc->>'error'")" inventario_ocupacion_conflicto 'una segunda alta no duplica la noche'
expect "$(sql -c 'select habilitado::text from private.inventario_config where id=1')" false 'el piloto permanece apagado'

expect "$(sql -c "select private.inventario_ocupacion_estado($dated_date,$dated_date+1,($dated_date+1+time '09:59') at time zone 'America/Argentina/Buenos_Aires')")" ocupada 'a las 09:59 sigue ocupada'
expect "$(sql -c "select private.inventario_ocupacion_estado($dated_date,$dated_date+1,($dated_date+1+time '10:00') at time zone 'America/Argentina/Buenos_Aires')")" falta_limpiar 'a las 10:00 requiere limpieza'
sql -q <<'SQL'
do $fixture$
declare
  dia date:=(now() at time zone 'America/Argentina/Buenos_Aires')::date;
  r record;
begin
  select o.id, o.version into r from private.inventario_ocupaciones_fechadas o
    join private.habitaciones_fisicas h on h.id=o.habitacion_id and h.habitacion='61';
  begin
    insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
      values ('61',1000,'ARS',2,dia,'Fixture',1000,1,1,1,dia,now());
    raise exception using message='El ingreso cruzó una ocupación manual';
  exception when raise_exception then
    if sqlerrm<>'inventario_ocupada_por_fechas' then raise; end if;
  end;
  if (public.admin_inventario_ocupacion_guardar('admin-test-123',(select id from private.habitaciones_fisicas where habitacion='61'),
    'terminar',r.id,r.version,null,null,null,'Fin anticipado de fixture')->>'ok') is distinct from 'true' then
    raise exception 'No se registró el fin anticipado';
  end if;
  if exists(select 1 from private.estadias where habitacion='61') then
    raise exception 'El fin temporal creó una estadía';
  end if;
  begin
    insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
      values ('61',1000,'ARS',2,dia,'Fixture',1000,1,1,1,dia,now());
    raise exception using message='El ingreso pasó sin limpieza';
  exception when raise_exception then
    if sqlerrm<>'inventario_ocupacion_limpieza_pendiente' then raise; end if;
  end;
  if (public.admin_inventario_ocupacion_guardar('admin-test-123',(select id from private.habitaciones_fisicas where habitacion='61'),
    'limpiar',r.id,r.version+1,null,null,null,'Limpieza de fixture')->>'ok') is distinct from 'true' then
    raise exception 'No se registró la limpieza explícita';
  end if;
  insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,noche_operativa,llegada_real)
    values ('61',1000,'ARS',2,dia,'Fixture',1000,1,1,1,dia,now());
end;
$fixture$;
SQL
echo 'OK: ingreso bloqueado durante el período y después del fin anticipado hasta limpiar'

# La RPC entra como anon y autentica al Dueño de prueba. La siguiente escritura
# en la misma transacción ya no tiene autorización, aunque sea la misma fila.
sql -q <<'SQL'
begin;
insert into private.habitaciones_fisicas(habitacion) values ('9'),('112');
insert into private.inventario_ocupaciones_fechadas(habitacion_id,desde,hasta)
  select id,current_date-2,current_date+3 from private.habitaciones_fisicas where habitacion='112';
insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id,categoria_id,noche_operativa)
  values ('9',1000,'ARS',2,current_date,'Fixture',1000,1,1,1,6,current_date) returning id as prueba_id \gset
set local role anon;
select public.admin_estadia_editar('admin-test-123',:prueba_id,'112',1200,'ARS',2,current_date,1200,null,2,1,6,1);
reset role;
set local role chipre_qa_migrador;
do $test$
begin
  if not exists (select 1 from private.estadias where habitacion='112' and monto=1200 and noches=2)
    or exists (select 1 from private.correccion_dueno_en_curso) then
    raise exception 'No se completó la edición o quedó una autorización activa';
  end if;
  begin
    update private.estadias set noches=3,editado_en=now() where habitacion='112';
    raise exception 'Se reutilizó una autorización de edición';
  exception when raise_exception then
    if sqlerrm<>'inventario_ocupada_por_fechas' then raise; end if;
  end;
end;
$test$;
rollback;
SQL
echo 'OK: edición aislada por reserva y llamada, sin privilegios de superusuario'
