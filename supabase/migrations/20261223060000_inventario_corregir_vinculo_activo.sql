-- Explicit correction of a mistaken active physical link, while the pilot is off.
-- DDL only: no hotel rows or flags are changed by installing this migration.
begin;
create or replace function private.inventario_tablero_correccion_elegibilidad(
  p_estadia_id bigint,p_habitacion_id bigint
) returns text language plpgsql stable security definer set search_path = '' as $$
declare
  cfg private.inventario_config;
  e private.estadias;
  h private.habitaciones_fisicas;
  n_checkins int;
  inicio date;
  fin date;
  fin_ocupacion date;
  inicio_ts timestamptz;
  fin_ts timestamptz;
begin
  if p_estadia_id is null then return 'sin_estadia'; end if;
  select * into cfg from private.inventario_config where id=1;
  if not found then return 'config_no_disponible'; end if;
  select * into e from private.estadias where id=p_estadia_id;
  if not found then return 'estadia_no_existe'; end if;
  if e.anulada_en is not null then return 'estadia_anulada'; end if;
  if e.salio_en is not null then return 'salida_real'; end if;
  select count(*)::int into n_checkins from private.checkins_activos c where c.estadia_id=e.id;
  if n_checkins=0 then return 'sin_checkin_activo'; end if;

  select * into h from private.habitaciones_fisicas where id=p_habitacion_id;
  if not found then return 'habitacion_no_existe'; end if;
  if cfg.habilitado then return 'inventario_activo'; end if;
  if h.estado_operativo not in ('por_verificar','lista') then return 'destino_estado'; end if;

  -- Only an explicit, active physical link is proof that the target room is occupied.
  -- Legacy room text on another check-in is not treated as a physical link.
  if exists(
    select 1 from private.inventario_vinculaciones_iniciales v
    join private.estadias x on x.id=v.estadia_id
    where v.habitacion_id=h.id and x.id<>e.id
      and x.anulada_en is null and x.salio_en is null
  ) then return 'destino_vinculado_activo'; end if;
  if exists(
    select 1 from private.habitaciones_mantenimiento m
    where m.habitacion_id=h.id and m.resuelto_en is null and m.bloquea_oferta

  ) then return 'mantenimiento'; end if;

  inicio:=private.estadia_llegada(e.id);
  fin:=private.estadia_salida(e.id);
  if inicio is null or fin is null or fin<=inicio then return 'fechas_no_verificables'; end if;
  fin_ocupacion:=greatest(fin,(now() at time zone 'America/Argentina/Buenos_Aires')::date+1);
  inicio_ts:=(inicio+time '14:00') at time zone 'America/Argentina/Buenos_Aires';
  fin_ts:=(fin_ocupacion+time '10:00') at time zone 'America/Argentina/Buenos_Aires';

  -- A real checkout on a previously linked stay is physical evidence; stale room text is not.
  if exists(
    select 1 from private.inventario_vinculaciones_iniciales v
    join private.estadias x on x.id=v.estadia_id
    where v.habitacion_id=h.id and x.id<>e.id and x.anulada_en is null
      and x.salio_en is not null and x.salio_en>inicio_ts
  ) then return 'conflicto_salida_real'; end if;
  if exists(
    select 1 from private.reservas_anotadas a
    where a.cancelada_en is null and a.estadia_id is null
      and upper(private.habitacion_normal(a.habitacion))=h.habitacion_key
      and (a.fecha_ingreso is null or a.noches is null or a.noches<1)
  ) then return 'fechas_destino_no_verificables'; end if;
  if exists(
    select 1 from private.reservas_anotadas a
    where a.cancelada_en is null and a.estadia_id is null
      and upper(private.habitacion_normal(a.habitacion))=h.habitacion_key
      and (a.fecha_ingreso+time '14:00') at time zone 'America/Argentina/Buenos_Aires' < fin_ts
      and inicio_ts < (a.fecha_ingreso+a.noches+time '10:00') at time zone 'America/Argentina/Buenos_Aires'
  ) then return 'conflicto_reserva_destino'; end if;
  return null;
end;
$$;
revoke all on function private.inventario_tablero_correccion_elegibilidad(bigint,bigint) from public,anon,authenticated;

create or replace function public.admin_inventario_vinculo_corregir(
  p_clave text,p_solicitud uuid,p_estadia_id bigint,p_habitacion_origen text,p_habitacion_destino text,p_motivo text
) returns json language plpgsql security definer set search_path='' as $$
declare
  auth text; actor jsonb; cfg private.inventario_config; e private.estadias;
  v private.inventario_vinculaciones_iniciales; origen private.habitaciones_fisicas;
  destino private.habitaciones_fisicas; n int; error_code text; anterior text;
  alias text; motivo text:=btrim(coalesce(p_motivo,'')); previo record;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce(actor->>'rol','')<>'admin' then return json_build_object('ok',false,'error','sin_permiso'); end if;
  if p_solicitud is null or p_estadia_id is null or p_habitacion_origen is null or p_habitacion_destino is null
    or length(motivo) not between 5 and 300
    or motivo ~ '[[:cntrl:]]' or not private.habitacion_ok(p_habitacion_origen)
    or not private.habitacion_ok(p_habitacion_destino) then
    return json_build_object('ok',false,'error','datos_invalidos');
  end if;
  select * into cfg from private.inventario_config where id=1 for update;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  if cfg.habilitado then return json_build_object('ok',false,'error','inventario_movimiento_requiere_operacion_owner'); end if;
  begin
    lock table private.estadias,private.checkins,private.reservas_anotadas,
      private.estadia_extensiones,private.inventario_vinculaciones_iniciales,
      private.habitaciones_fisicas,private.habitaciones_limpiezas,private.habitaciones_mantenimiento,
      private.habitaciones_eventos in share row exclusive mode nowait;
  exception when lock_not_available then return json_build_object('ok',false,'error','inventario_reintentar_actividad'); end;
  select nuevo into previo from private.habitaciones_eventos
    where tipo='reserva' and nuevo->>'correccion_solicitud'=p_solicitud::text limit 1;
  if found then
    if previo.nuevo->>'estadia_id'=p_estadia_id::text
      and previo.nuevo->>'origen'=private.habitacion_normal(p_habitacion_origen)
      and previo.nuevo->>'destino'=private.habitacion_normal(p_habitacion_destino)
      and previo.nuevo->>'motivo'=motivo then
      return json_build_object('ok',true,'idempotente',true,'habitacion',previo.nuevo->>'destino');
    end if;
    return json_build_object('ok',false,'error','solicitud_reutilizada');
  end if;
  select * into e from private.estadias where id=p_estadia_id for update;
  if not found or e.anulada_en is not null or e.salio_en is not null then return json_build_object('ok',false,'error','estadia_cerrada'); end if;
  select count(*)::int into n from private.inventario_vinculaciones_iniciales where estadia_id=e.id;
  if n<>1 then return json_build_object('ok',false,'error','inventario_vinculo_activo_revisar'); end if;
  select * into v from private.inventario_vinculaciones_iniciales where estadia_id=e.id for update;
  select * into origen from private.habitaciones_fisicas where id=v.habitacion_id for update;
  if not found or upper(private.habitacion_normal(e.habitacion)) is distinct from origen.habitacion_key
    or upper(private.habitacion_normal(p_habitacion_origen)) is distinct from origen.habitacion_key then
    return json_build_object('ok',false,'error','inventario_config_cambio_concurrente');
  end if;
  select * into destino from private.habitaciones_fisicas
    where habitacion_key=upper(private.habitacion_normal(p_habitacion_destino)) for update;
  if not found then return json_build_object('ok',false,'error','inventario_habitacion_desconocida'); end if;
  if destino.id=origen.id then return json_build_object('ok',false,'error','datos_invalidos'); end if;
  error_code:=private.inventario_tablero_correccion_elegibilidad(e.id,destino.id);
  if error_code is not null then return json_build_object('ok',false,'error',error_code); end if;
  anterior:=e.habitacion; alias:=coalesce(nullif(actor->>'alias',''),'Dueño');
  perform set_config('app.inventario_actor',alias,true);
  perform set_config('app.inventario_rol','admin',true);
  perform set_config('app.inventario_motivo',motivo,true);
  update private.estadias set habitacion=destino.habitacion,editado_en=now(),editado_por=alias where id=e.id;
  update private.checkins set habitacion=destino.habitacion,editado_en=now(),editado_por=alias where estadia_id=e.id;
  update private.reservas_anotadas set habitacion=destino.habitacion,editado_en=now(),editado_por=alias
    where estadia_id=e.id and cancelada_en is null;
  update private.inventario_vinculaciones_iniciales set habitacion_id=destino.id,habitacion_nueva=destino.habitacion where id=v.id;
  insert into private.habitaciones_eventos(habitacion_id,tipo,actor,rol,motivo,anterior,nuevo)
    values(origen.id,'reserva',alias,'admin',motivo,
      jsonb_build_object('estadia_id',e.id,'habitacion',anterior),
      jsonb_build_object('correccion_solicitud',p_solicitud,'estadia_id',e.id,'origen',origen.habitacion,
        'destino',destino.habitacion,'motivo',motivo,'sin_checkout',true));
  perform private.auditar('admin','inventario_vinculo_corregir',null,
    jsonb_build_object('solicitud',p_solicitud,'estadia',e.id,'habitacion_anterior',anterior,
      'habitacion_nueva',destino.habitacion,'por',alias,'motivo',motivo,'sin_checkout',true));
  return json_build_object('ok',true,'idempotente',false,'habitacion',destino.habitacion);
end;
$$;
revoke all on function public.admin_inventario_vinculo_corregir(text,uuid,bigint,text,text,text) from public;
grant execute on function public.admin_inventario_vinculo_corregir(text,uuid,bigint,text,text,text) to anon,authenticated;
commit;
