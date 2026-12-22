-- QA opcional en un Postgres 16 desechable con el esquema y las migraciones aplicados.
-- Ejecutar con: psql -v ON_ERROR_STOP=1 -d <DB_DE_PRUEBA> -f scripts/test-media-jornada-postgres16.sql
-- Todo se revierte al final; claves y datos son sintéticos.
begin;
insert into private.admin(id,hash) values(1,extensions.crypt('qa-owner-only-2026',extensions.gen_salt('bf')))
  on conflict(id) do update set hash=excluded.hash;
insert into private.usuarios(alias,rol,hash_clave,activo)
  values('QA Recepción','recepcion',extensions.crypt('qa-reception-only-2026',extensions.gen_salt('bf')),true)
  on conflict (lower(btrim(alias))) where activo do update set hash_clave=excluded.hash_clave;
update private.checkin_config set activo=true,usos_max=20 where id=1;
do $$
declare
  owner_key text:='qa-owner-only-2026';
  reception_key text:='qa-reception-only-2026';
  today_ar date:=(now() at time zone 'America/Argentina/Buenos_Aires')::date;
  arrival_yesterday timestamptz:=(((now() at time zone 'America/Argentina/Buenos_Aires')::date-1)+time '14:00') at time zone 'America/Argentina/Buenos_Aires';
  channel_id int; channel_os_id int; category_id int; stay_id bigint; os_stay_id bigint; half_id bigint; night_id bigint; os_half_id bigint;
  r json; original numeric; paid numeric; out_date date; out_time time;
begin
  if exists(select 1 from private.inventario_config where id=1 and habilitado)
     or exists(select 1 from private.media_jornada_config where id=1 and habilitada) then
    raise exception 'QA requiere ambos flags apagados inicialmente';
  end if;
  if (public.admin_media_jornada_config(reception_key,true)->>'ok')::boolean is true then
    raise exception 'Recepción pudo cambiar la configuración';
  end if;
  select id into channel_id from private.catalogo where tipo='canal' and nombre='Directo';
  select id into channel_os_id from private.catalogo where tipo='canal' and nombre='Obra social';
  select id into category_id from private.catalogo where tipo='categoria' and nombre='Doble';
  r:=public.recepcion_reserva_nueva(reception_key,'801',100000,'ARS',2,today_ar,100000,null,1,channel_id,category_id,1,arrival_yesterday);
  if coalesce((r->>'ok')::boolean,false) is not true then raise exception 'PG16: fixture base no creado: %',r->>'error'; end if;
  stay_id:=(r->>'id')::bigint;
  insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
    values(1,'{}'::jsonb,'{"aceptado":true}'::jsonb,'801',stay_id);
  r:=public.recepcion_media_jornada(reception_key,stay_id,'16:00',25000,'ARS','qa fixture');
  if r->>'error'<>'media_jornada_apagada' then raise exception 'PG16: el piloto no falló cerrado'; end if;
  r:=public.admin_media_jornada_config(owner_key,true);
  if coalesce((r->>'habilitada')::boolean,false) is not true then raise exception 'PG16: el dueño no pudo activar fixture'; end if;
  r:=public.recepcion_media_jornada(reception_key,stay_id,'16:00',25000,'ARS','qa fixture');
  if coalesce((r->>'ok')::boolean,false) is not true or r->>'salida_hora'<>'16:00:00' then raise exception 'PG16: media jornada falló: %',r->>'error'; end if;
  half_id:=(r->>'id')::bigint;
  begin
    perform public.recepcion_anotada_guardar(reception_key,null,'Entrada QA',today_ar,'801',1,category_id,channel_id,1,100000,null,null,0,null,null);
    raise exception 'PG16: el conflicto de una tercera reserva fue aceptado';
  exception when raise_exception then
    if sqlerrm<>'jornada_reserva_conflicto' then raise; end if;
  end;
  r:=public.recepcion_extension_cobrar(reception_key,half_id,10000,2,null,null);
  if coalesce((r->>'ok')::boolean,false) is not true then raise exception 'PG16: cobro de medio día falló: %',r->>'error'; end if;
  r:=public.recepcion_media_jornada_noche(reception_key,half_id,40000,'ARS','qa upgrade');
  if coalesce((r->>'ok')::boolean,false) is not true or (r->>'diferencia_pendiente')::numeric<>30000 then raise exception 'PG16: upgrade/diferencia falló: %',r; end if;
  select (r->'extension'->>'id')::bigint into night_id;
  select x.monto,private.extension_cobrado(x.id),private.estadia_salida(x.estadia_id),private.estadia_hora_salida(x.estadia_id)
    into original,paid,out_date,out_time from private.estadia_extensiones x where x.id=night_id;
  if original<>40000 or paid<>10000 or out_date<>today_ar+1 or out_time<>time '10:00' then raise exception 'PG16: importe/salida incorrectos: %, %, %, %',original,paid,out_date,out_time; end if;
  if (select monto<>100000 or pago_hotel<>100000 or noches<>1 from private.estadias where id=stay_id) then raise exception 'PG16: se tocó la reserva/cobro original'; end if;
  if (select count(*) from private.estadia_cobros where estadia_id=stay_id and extension_id is null)<>0 then raise exception 'PG16: se creó cobro original inesperado'; end if;
  if (select count(*) from private.estadia_cobros where estadia_id=stay_id)<>1 then
    raise exception 'Conversión duplicó el cobro previo';
  end if;
  r:=public.recepcion_extension_cobrar(reception_key,night_id,30000,2,null,null);
  if r->>'ok' is distinct from 'true' or (select count(*) from private.estadia_cobros where estadia_id=stay_id)<>2
    or (select sum(monto) from private.estadia_cobros where estadia_id=stay_id)<>40000 then
    raise exception 'Caja debe tener sólo $10.000 y $30.000';
  end if;
  if not private.media_jornada_upgrade_vigente(today_ar,today_ar+time '16:00')
    or not private.media_jornada_upgrade_vigente(today_ar,today_ar+1+time '09:59:59')
    or private.media_jornada_upgrade_vigente(today_ar,today_ar+1+time '10:00') then
    raise exception 'PG16: límite del upgrade no es hasta las 10:00 del día siguiente';
  end if;
  r:=public.recepcion_reserva_nueva(reception_key,'802',0,'ARS',2,today_ar,0,null,1,channel_os_id,category_id,1,arrival_yesterday);
  if coalesce((r->>'ok')::boolean,false) is not true then raise exception 'PG16: fixture obra social no creado: %',r->>'error'; end if;
  os_stay_id:=(r->>'id')::bigint;
  insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id)
    values(2,'{}'::jsonb,'{"aceptado":true}'::jsonb,'802',os_stay_id);
  r:=public.recepcion_media_jornada(reception_key,os_stay_id,'16:00',0,'ARS','qa obra social');
  if coalesce((r->>'ok')::boolean,false) is not true or r->>'cobertura'<>'factura_aparte' then raise exception 'PG16: media jornada de obra social incorrecta: %',r; end if;
  os_half_id:=(r->>'id')::bigint;
  r:=public.recepcion_media_jornada_noche(reception_key,os_half_id,null,'ARS','qa upgrade obra social');
  if coalesce((r->>'ok')::boolean,false) is not true then raise exception 'PG16: upgrade obra social falló: %',r->>'error'; end if;
  select (r->'extension'->>'id')::bigint into night_id;
  if (select cobertura<>'factura_aparte' or monto<>0 from private.estadia_extensiones where id=night_id)
    or (select count(*) from private.estadia_cobros where estadia_id=os_stay_id)<>0 then
    raise exception 'PG16: el upgrade de obra social creó un cobro o no es factura aparte';
  end if;
  r:=public.recepcion_reserva_nueva(reception_key,'803',100000,'ARS',2,today_ar,100000,null,1,channel_id,category_id,1,arrival_yesterday);
  if r->>'ok' is distinct from 'true' then raise exception 'No se creó la estadía de conflicto %',r; end if;
  stay_id:=(r->>'id')::bigint;
  insert into private.checkins(grupo,datos,consentimiento,habitacion,estadia_id) values(3,'{}','{}','803',stay_id);
  r:=public.recepcion_anotada_guardar(reception_key,null,'Entrada QA',today_ar,'803',1,category_id,channel_id,1,100000,null,null,0,null,null);
  if r->>'ok' is distinct from 'true' then raise exception 'La salida de las 10 no se cruza con entrada a las 14 %',r; end if;
  r:=public.recepcion_media_jornada(reception_key,stay_id,'16:00',25,'USD','conflicto');
  if r->>'error' is distinct from 'jornada_reserva_conflicto'
    or exists(select from private.estadia_extensiones where estadia_id=stay_id) then
    raise exception 'Una entrada anterior debe impedir extender a las 16 sin dejar una extensión: %',r;
  end if;
  raise notice 'QA PostgreSQL: OK (flag off, colisión, 16:00, upgrade hasta 10:00, pago diferenciado y obra social sin cobro)';
end $$;
rollback;
