-- Owner-only, paginated inventory check-in search and explicit initial room linking.
-- This migration only creates/replaces RPCs; it does not update room, reservation, check-in or flag rows.
begin;

create or replace function private.inventario_tablero_checkin_elegibilidad(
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
  if exists(select 1 from private.inventario_vinculaciones_iniciales v where v.estadia_id=e.id) then
    return 'ya_vinculada';
  end if;

  select * into h from private.habitaciones_fisicas where id=p_habitacion_id;
  if not found then return 'habitacion_no_existe'; end if;
  if cfg.habilitado or cfg.reservas_revisadas then return 'inventario_cerrado'; end if;
  if cfg.vinculacion_inicial_cerrada and h.estado_operativo<>'por_verificar' then
    return 'inventario_cerrado';
  end if;
  if cfg.vinculacion_inicial_cerrada and h.estado_operativo<>'por_verificar' then return 'destino_estado'; end if;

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
      -- A planned end does not resolve a blocking maintenance record.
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
revoke all on function private.inventario_tablero_checkin_elegibilidad(bigint,bigint) from public,anon,authenticated;

create or replace function private.inventario_vinculacion_inicial_destino_valido(
  p_estadia_id bigint,p_habitacion_id bigint
) returns boolean language sql stable security definer set search_path = '' as $$
  select private.inventario_tablero_checkin_elegibilidad(p_estadia_id,p_habitacion_id) is null
$$;

create or replace function public.admin_inventario_tablero_historial_buscar(
  p_clave text,p_habitacion_id bigint,p_buscar text default '',p_offset integer default 0,p_limit integer default 25
) returns json language plpgsql security definer set search_path = '' as $$
declare
  auth text;
  actor jsonb;
  q text:=btrim(coalesce(p_buscar,''));
  v_total int:=0;
  v_rows json:='[]'::json;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce((actor->>'dueno')::boolean,false) is not true then
    return json_build_object('ok',false,'error','sin_permiso');
  end if;
  if p_offset is null or p_offset<0 or p_limit is null or p_limit<1 or p_limit>50 then
    return json_build_object('ok',false,'error','paginacion_invalida');
  end if;
  if not exists(select 1 from private.habitaciones_fisicas h where h.id=p_habitacion_id) then
    return json_build_object('ok',false,'error','habitacion_no_existe');
  end if;

  with filtered as (
    select c.id as checkin_id, c.estadia_id, c.habitacion as habitacion_operativa,
      coalesce((select hc.habitacion_nueva from private.checkin_habitacion_historica hc where hc.checkin_id=c.id order by hc.id desc limit 1),(select h.habitacion_nueva from private.reserva_habitacion_historica h where h.estadia_id=e.id and e.salio_en is not null order by h.id desc limit 1),c.habitacion) as habitacion_origen,
      c.quitado_en, e.numero::text as numero, e.salio_en, e.anulada_en,
      private.estadia_llegada(e.id) as llegada, private.estadia_salida(e.id) as salida_prevista
    from private.checkins c
    left join private.estadias e on e.id=c.estadia_id
    where nullif(btrim(coalesce((select hc.habitacion_nueva from private.checkin_habitacion_historica hc where hc.checkin_id=c.id order by hc.id desc limit 1),(select h.habitacion_nueva from private.reserva_habitacion_historica h where h.estadia_id=e.id and e.salio_en is not null order by h.id desc limit 1),c.habitacion)),'') is not null
      and (q='' or position(lower(q) in lower(concat_ws(' ',
        c.id::text,c.estadia_id::text,e.numero::text,c.habitacion,
        (select hc.habitacion_nueva from private.checkin_habitacion_historica hc where hc.checkin_id=c.id order by hc.id desc limit 1),
        (select h.habitacion_nueva from private.reserva_habitacion_historica h where h.estadia_id=e.id and e.salio_en is not null order by h.id desc limit 1))))>0)
  ), total as (select count(*)::int as n from filtered),
  page as (select * from filtered order by checkin_id limit p_limit offset p_offset)
  select total.n,coalesce((select json_agg(json_build_object(
    'checkin_id',p.checkin_id,'estadia_id',p.estadia_id,'numero',p.numero,
    'habitacion_origen',p.habitacion_origen,'habitacion_operativa',p.habitacion_operativa,'llegada',p.llegada,
    'salida_prevista',p.salida_prevista,'salio_en',p.salio_en,
    'motivo_no_vinculable',case when p.quitado_en is not null then 'checkin_quitado'
      else private.inventario_tablero_checkin_elegibilidad(p.estadia_id,p_habitacion_id) end,
    'puede_vincular',p.quitado_en is null
      and private.inventario_tablero_checkin_elegibilidad(p.estadia_id,p_habitacion_id) is null
  ) order by p.checkin_id) from page p),'[]'::json)
  into v_total,v_rows from total;
  return json_build_object('ok',true,'total',v_total,'offset',p_offset,'limit',p_limit,
    'has_more',p_offset+p_limit<v_total,'rows',v_rows);
end;
$$;
revoke all on function public.admin_inventario_tablero_historial_buscar(text,bigint,text,integer,integer) from public;
grant execute on function public.admin_inventario_tablero_historial_buscar(text,bigint,text,integer,integer) to anon,authenticated;

-- Replace the old text-based candidate guard. The picker still rechecks under lock,
-- but an explicit owner choice is allowed when there is no physical-link conflict.
create or replace function public.admin_inventario_vincular_estadia_inicial(
  p_clave text,p_solicitud uuid,p_estadia_id bigint,p_habitacion_destino text,p_motivo text
) returns json language plpgsql security definer set search_path = '' as $$
declare
  auth text;
  actor jsonb;
  cfg private.inventario_config;
  e private.estadias;
  h private.habitaciones_fisicas;
  alias text;
  destino text;
  motivo text:=btrim(coalesce(p_motivo,''));
  error_code text;
  prev private.inventario_vinculaciones_iniciales;
  n_checkins int;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce((actor->>'dueno')::boolean,false) is not true then
    return json_build_object('ok',false,'error','sin_permiso');
  end if;
  alias:=coalesce(nullif(actor->>'alias',''),'Dueño');
  destino:=private.habitacion_normal(p_habitacion_destino);
  if p_solicitud is null or p_estadia_id is null or destino is null
    or length(motivo) not between 5 and 300 or motivo ~ '[[:cntrl:]]' then
    return json_build_object('ok',false,'error','datos_invalidos');
  end if;
  select * into cfg from private.inventario_config where id=1 for update;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  begin
    lock table private.estadias,private.checkins,private.reservas_anotadas,
      private.estadia_extensiones,private.inventario_vinculaciones_iniciales,
      private.habitaciones_fisicas,private.habitaciones_limpiezas,
      private.habitaciones_mantenimiento in share row exclusive mode nowait;
  exception when lock_not_available then
    return json_build_object('ok',false,'error','inventario_reintentar_actividad');
  end;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('inventario-tablero-link:'||p_solicitud::text));
  select * into prev from private.inventario_vinculaciones_iniciales
    where solicitud=p_solicitud for update;
  if found then
    if prev.estadia_id=p_estadia_id
      and upper(private.habitacion_normal(prev.habitacion_nueva))=upper(destino)
      and prev.motivo=motivo then
      return json_build_object('ok',true,'idempotente',true,'estadia_id',prev.estadia_id,
        'habitacion_anterior',prev.habitacion_anterior,'habitacion',prev.habitacion_nueva);
    end if;
    return json_build_object('ok',false,'error','solicitud_reutilizada');
  end if;

  select * into e from private.estadias where id=p_estadia_id for update;
  if not found then return json_build_object('ok',false,'error','estadia_no_existe'); end if;
  select * into h from private.habitaciones_fisicas
    where habitacion_key=upper(destino) for update;
  if not found then return json_build_object('ok',false,'error','inventario_habitacion_desconocida'); end if;
  error_code:=private.inventario_tablero_checkin_elegibilidad(e.id,h.id);
  if error_code is not null then return json_build_object('ok',false,'error',error_code); end if;
  select count(*)::int into n_checkins from private.checkins_activos c where c.estadia_id=e.id;
  perform set_config('app.inventario_actor',alias,true);
  perform set_config('app.inventario_rol','admin',true);
  perform set_config('app.inventario_motivo',motivo,true);

  if e.habitacion is distinct from destino then
    update private.estadias set habitacion=destino,editado_en=now(),editado_por=alias where id=e.id;
    update private.checkins set habitacion=destino,editado_en=now(),editado_por=alias where estadia_id=e.id;
    update private.reservas_anotadas set habitacion=destino,editado_en=now(),editado_por=alias
      where estadia_id=e.id and cancelada_en is null;
  end if;
  insert into private.inventario_vinculaciones_iniciales
    (solicitud,estadia_id,habitacion_id,habitacion_anterior,habitacion_nueva,actor,motivo)
  values(p_solicitud,e.id,h.id,e.habitacion,destino,alias,left(motivo,300));
  insert into private.habitaciones_eventos(habitacion_id,tipo,actor,rol,ocurrido_en,motivo,anterior,nuevo)
  values(h.id,'reserva',alias,'admin',now(),left(motivo,300),
    jsonb_build_object('habitacion',e.habitacion),
    jsonb_build_object('habitacion',destino,'estadia_id',e.id,
      'checkins_preservados',n_checkins,'vinculacion_inicial',true));
  perform private.auditar('admin','inventario_vincular_estadia_inicial',e.id,
    jsonb_build_object('solicitud',p_solicitud,'habitacion_anterior',e.habitacion,
      'habitacion_nueva',destino,'checkins_preservados',n_checkins,'motivo',left(motivo,300)));
  return json_build_object('ok',true,'idempotente',false,'estadia_id',e.id,
    'habitacion_anterior',e.habitacion,'habitacion',destino,'checkins_preservados',n_checkins);
end;
$$;
revoke all on function public.admin_inventario_vincular_estadia_inicial(text,uuid,bigint,text,text) from public;
grant execute on function public.admin_inventario_vincular_estadia_inicial(text,uuid,bigint,text,text) to anon,authenticated;


-- Validate the exact chosen check-in under the same transaction lock used by the
-- atomic setup save. Older clients keep their previous endpoint during rollout.
create or replace function public.admin_inventario_tablero_config_guardar_checkins(p_clave text,p_cambios jsonb)
returns json language plpgsql security definer set search_path='' as $$
declare auth text; actor jsonb; cfg private.inventario_config; item jsonb; cid bigint; eid bigint;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce((actor->>'dueno')::boolean,false) is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  if p_cambios is null or jsonb_typeof(p_cambios)<>'array' then return json_build_object('ok',false,'error','inventario_config_lista_invalida'); end if;
  select * into cfg from private.inventario_config where id=1 for update;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  begin
    lock table private.checkins in share row exclusive mode nowait;
  exception when lock_not_available then return json_build_object('ok',false,'error','inventario_reintentar_actividad'); end;
  for item in select value from jsonb_array_elements(p_cambios) loop
    if item->>'estado'='ocupada' then
      begin cid:=nullif(item->>'checkin_id','')::bigint; eid:=nullif(item->>'estadia_id','')::bigint;
      exception when others then return json_build_object('ok',false,'error','inventario_config_checkin_obligatorio'); end;
      if cid is null or eid is null or not exists(
        select 1 from private.checkins c where c.id=cid and c.estadia_id=eid and c.quitado_en is null
      ) then return json_build_object('ok',false,'error','inventario_config_checkin_no_disponible'); end if;
    end if;
  end loop;
  return public.admin_inventario_tablero_config_guardar(p_clave,p_cambios);
end;
$$;
revoke all on function public.admin_inventario_tablero_config_guardar_checkins(text,jsonb) from public;
grant execute on function public.admin_inventario_tablero_config_guardar_checkins(text,jsonb) to anon,authenticated;

create or replace function public.admin_inventario_vincular_checkin_inicial(
  p_clave text,p_solicitud uuid,p_checkin_id bigint,p_estadia_id bigint,p_habitacion_destino text,p_motivo text
) returns json language plpgsql security definer set search_path='' as $$
declare auth text; actor jsonb; cfg private.inventario_config;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce((actor->>'dueno')::boolean,false) is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  select * into cfg from private.inventario_config where id=1 for update;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  begin
    lock table private.checkins in share row exclusive mode nowait;
  exception when lock_not_available then return json_build_object('ok',false,'error','inventario_reintentar_actividad'); end;
  if not exists(select 1 from private.checkins c where c.id=p_checkin_id
      and c.estadia_id=p_estadia_id and c.quitado_en is null) then
    return json_build_object('ok',false,'error','inventario_config_checkin_no_disponible');
  end if;
  return public.admin_inventario_vincular_estadia_inicial(p_clave,p_solicitud,p_estadia_id,p_habitacion_destino,p_motivo);
end;
$$;
revoke all on function public.admin_inventario_vincular_checkin_inicial(text,uuid,bigint,bigint,text,text) from public;
grant execute on function public.admin_inventario_vincular_checkin_inicial(text,uuid,bigint,bigint,text,text) to anon,authenticated;

commit;
