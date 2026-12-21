-- Owner-only, paginated inventory check-in search and explicit historical room correction.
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
      and (m.termina is null or m.termina>now())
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
  if p_offset is null or p_offset<0 or p_offset>1000000 or p_limit is null or p_limit<1 or p_limit>50 then
    return json_build_object('ok',false,'error','paginacion_invalida');
  end if;
  if not exists(select 1 from private.habitaciones_fisicas h where h.id=p_habitacion_id) then
    return json_build_object('ok',false,'error','habitacion_no_existe');
  end if;

  with stay_rows as (
    select
      e.id as estadia_id,
      e.numero::text as numero,
      coalesce(nullif(btrim(e.habitacion),''),min(nullif(btrim(c.habitacion),''))) as habitacion_origen,
      e.salio_en,
      e.anulada_en,
      private.estadia_llegada(e.id) as llegada,
      private.estadia_salida(e.id) as salida_prevista,
      array_agg(c.id order by c.id) as checkin_ids,
      count(c.id)::int as checkins_total,
      count(c.id) filter(where c.quitado_en is null)::int as checkins_activos
    from private.estadias e
    join private.checkins c on c.estadia_id=e.id
    group by e.id,e.numero,e.habitacion,e.salio_en,e.anulada_en
  ), orphan_rows as (
    select
      null::bigint as estadia_id,
      null::text as numero,
      nullif(btrim(c.habitacion),'') as habitacion_origen,
      null::timestamptz as salio_en,
      null::timestamptz as anulada_en,
      null::date as llegada,
      null::date as salida_prevista,
      array[c.id]::bigint[] as checkin_ids,
      1::int as checkins_total,
      case when c.quitado_en is null then 1 else 0 end::int as checkins_activos
    from private.checkins c
    where c.estadia_id is null and nullif(btrim(c.habitacion),'') is not null
  ), all_rows as (
    select * from stay_rows
    union all
    select * from orphan_rows
  ), filtered as (
    select *
    from all_rows r
    where r.habitacion_origen is not null and btrim(r.habitacion_origen)<>''
      and (q='' or position(lower(q) in lower(concat_ws(' ',
        r.estadia_id::text,r.numero,r.habitacion_origen,array_to_string(r.checkin_ids,' ')
      )))>0)
  ), total as (
    select count(*)::int as n from filtered
  ), page as (
    select r.*,
      (select count(*)::int from private.inventario_vinculaciones_iniciales v where v.estadia_id=r.estadia_id) as vinculos,
      (select h.habitacion from private.inventario_vinculaciones_iniciales v
       join private.habitaciones_fisicas h on h.id=v.habitacion_id
       where v.estadia_id=r.estadia_id order by v.vinculado_en desc limit 1) as habitacion_vinculada
    from filtered r
    order by r.estadia_id nulls last,r.checkin_ids[1]
    limit p_limit offset p_offset
  )
  select total.n,
    coalesce((select json_agg(json_build_object(
      'estadia_id',page.estadia_id,'numero',page.numero,
      'habitacion_origen',page.habitacion_origen,'checkin_ids',page.checkin_ids,
      'checkins_total',page.checkins_total,'checkins_activos',page.checkins_activos,
      'llegada',page.llegada,'salida_prevista',page.salida_prevista,'salio_en',page.salio_en,
      'anulada',page.anulada_en is not null,
      'vinculada',page.vinculos>0,'habitacion_vinculada',page.habitacion_vinculada,
      'puede_vincular',page.estadia_id is not null
        and private.inventario_tablero_checkin_elegibilidad(page.estadia_id,p_habitacion_id) is null,
      'motivo_no_vinculable',case when page.estadia_id is null then 'sin_estadia'
        else private.inventario_tablero_checkin_elegibilidad(page.estadia_id,p_habitacion_id) end
    ) order by page.estadia_id nulls last,page.checkin_ids[1]) from page),'[]'::json)
  into v_total,v_rows
  from total;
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

create or replace function public.admin_inventario_tablero_historico_habitacion_corregir(
  p_clave text,p_estadia_id bigint,p_habitacion text,p_motivo text
) returns json language plpgsql security definer set search_path = '' as $$
declare
  auth text;
  actor jsonb;
  e private.estadias;
  alias text;
  destino text:=private.habitacion_normal(p_habitacion);
  motivo text:=btrim(coalesce(p_motivo,''));
  n_checkins int;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce((actor->>'dueno')::boolean,false) is not true then
    return json_build_object('ok',false,'error','sin_permiso');
  end if;
  if p_estadia_id is null or destino is null or not private.habitacion_ok(destino)
    or length(motivo) not between 5 and 300 or motivo ~ '[[:cntrl:]]' then
    return json_build_object('ok',false,'error','datos_invalidos');
  end if;
  select * into e from private.estadias where id=p_estadia_id for update;
  if not found then return json_build_object('ok',false,'error','estadia_no_existe'); end if;
  if e.anulada_en is not null then return json_build_object('ok',false,'error','estadia_anulada'); end if;
  if e.salio_en is null then return json_build_object('ok',false,'error','salida_real_requerida'); end if;
  select count(*)::int into n_checkins from private.checkins c where c.estadia_id=e.id;
  if n_checkins=0 then return json_build_object('ok',false,'error','sin_checkin'); end if;
  if e.habitacion is not distinct from destino then
    return json_build_object('ok',true,'sin_cambios',true,'salida_real_preservada',true);
  end if;
  perform set_config('app.inventario_actor',coalesce(nullif(actor->>'alias',''),'Dueño'),true);
  perform set_config('app.inventario_rol','admin',true);
  perform set_config('app.inventario_motivo',motivo,true);
  alias:=coalesce(nullif(actor->>'alias',''),'Dueño');
  update private.estadias set habitacion=destino,editado_en=now(),editado_por=alias where id=e.id;
  update private.checkins set habitacion=destino,editado_en=now(),editado_por=alias where estadia_id=e.id;
  update private.reservas_anotadas set habitacion=destino,editado_en=now(),editado_por=alias
    where estadia_id=e.id and cancelada_en is null;
  perform private.auditar('admin','inventario_historico_habitacion_corregir',e.id,
    jsonb_build_object('actor',alias,'habitacion_anterior',e.habitacion,
      'habitacion_nueva',destino,'salio_en_preservado',e.salio_en,
      'motivo',left(motivo,300)));
  return json_build_object('ok',true,'habitacion_anterior',e.habitacion,
    'habitacion',destino,'salida_real_preservada',true,'checkins_preservados',n_checkins);
end;
$$;
revoke all on function public.admin_inventario_tablero_historico_habitacion_corregir(text,bigint,text,text) from public;
grant execute on function public.admin_inventario_tablero_historico_habitacion_corregir(text,bigint,text,text) to anon,authenticated;

commit;
