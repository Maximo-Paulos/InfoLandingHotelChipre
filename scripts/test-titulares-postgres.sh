#!/usr/bin/env bash
set -euo pipefail
[[ "${PGHOST:-}" == 127.0.0.1 && "${PGDATABASE:-}" == chipre_inventory_hotfix_qa ]] || { echo 'Solo base sintética local'; exit 2; }
sql() { psql -X -v ON_ERROR_STOP=1 -At "$@"; }
export PGOPTIONS='-c role=chipre_qa_migrador'
sql -q -f supabase/migrations/20261227010000_busqueda_titular_anotado.sql
sql -q -f supabase/migrations/20261227020000_historial_titular_anotado.sql
unset PGOPTIONS
sql -q <<'SQL'
insert into private.usuarios(alias,rol,hash_clave) values('Recepción QA','recepcion',extensions.crypt('recepcion-test-123',extensions.gen_salt('bf')));
update private.checkin_config set activo=true,dias_recepcion=5 where id=1;
insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,huespedes_esperados,noches,canal_id)
values('888',100,'ARS',1,current_date,'QA',100,2,2,1);
insert into private.reservas_anotadas(cargado_por,titular,fecha_ingreso,noches,habitacion,canal_id,huespedes_esperados,precio_efectivo,estadia_id)
select 'QA','Niña Álvarez',current_date,2,'888',1,2,100,id from private.estadias where habitacion='888';
insert into private.reservas_anotadas(cargado_por,titular,fecha_ingreso,noches,habitacion,canal_id,huespedes_esperados,precio_efectivo)
values('QA','Futura Única',current_date+2,2,'889',1,1,100);
insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id,creado)
select 99111, '{"nombre":"Viejo","doc_numero":"SECRETO"}', '{}','888',id,now()-interval '30 days' from private.estadias where habitacion='888';
insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id,creado)
select 99112, '{"nombre":"Actual"}', '{}','888',id,now() from private.estadias where habitacion='888';
SQL
sql -q <<'SQL'
do $$ declare base jsonb; r jsonb; item jsonb; begin
 base:=public.recepcion_salidas('recepcion-test-123')::jsonb;
 r:=public.recepcion_listas_con_titular('recepcion-test-123','salidas')::jsonb;
 if jsonb_array_length(base->'salidas') <> jsonb_array_length(r->'salidas') or jsonb_array_length(base->'sin_fecha') <> jsonb_array_length(r->'sin_fecha') then raise exception 'cambió conteo salidas'; end if;
 select x into item from jsonb_array_elements(r->'salidas') x where x->>'habitacion'='888';
 if item is null or jsonb_array_length(item->'huespedes_fichas') <> 1 or item->'huespedes_fichas'->0->>'nombre' <> 'Actual' or item::text like '%SECRETO%' then raise exception 'alcance o datos recepción %', item; end if;
 if not (item->'titulares_anotados' ? 'Niña Álvarez') then raise exception 'falta titular'; end if;
 if (public.admin_buscar_titulares_anotados('recepcion-test-123','alvarez')->>'ok')::boolean then raise exception 'recepción accedió a búsqueda dueño'; end if;
 if json_array_length(public.admin_buscar_titulares_anotados('admin-test-123', E'  \t  ')->'reservas')<>0 then raise exception 'espacios vacíos'; end if;
 if json_array_length(public.admin_buscar_titulares_anotados('admin-test-123',NULL)->'reservas')<>0 then raise exception 'null'; end if;
 if json_array_length(public.admin_buscar_titulares_anotados('admin-test-123', E'  NINA\tALVAREZ  ')->'reservas')<>1 then raise exception 'normalización'; end if;
 if json_array_length(public.admin_buscar_titulares_anotados('admin-test-123','futura unica')->'reservas')<>1 then raise exception 'reserva vacía'; end if;
 if json_array_length(public.admin_reservas_historial('admin-test-123',p_buscar=>'nina alvarez')->'reservas')<>1 then raise exception 'historial'; end if;
end $$;
SQL
echo 'Titulares en PostgreSQL: OK'
