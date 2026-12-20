-- Per-room owner workflow for explicitly mapping existing check-ins during initial inventory setup.
-- Pilot and notification flags remain unchanged. Existing reservations/check-ins are reused, never duplicated.
begin;

create or replace function private.inventario_vinculacion_inicial_destino_valido(
  p_estadia_id bigint,p_habitacion_id bigint
) returns boolean language plpgsql stable security definer set search_path = '' as $$
declare
  e private.estadias; h private.habitaciones_fisicas;
  v_inicio date; v_fin date; v_fin_ocupacion date;
  v_inicio_ts timestamptz; v_fin_ts timestamptz; otra record;
  v_origen text; v_ambiguas int;
begin
  select * into e from private.estadias where id=p_estadia_id;
  select * into h from private.habitaciones_fisicas where id=p_habitacion_id;
  if not found or e.id is null or e.anulada_en is not null or e.salio_en is not null then return false; end if;
  if not exists(select 1 from private.checkins_activos c where c.estadia_id=e.id) then return false; end if;
  v_inicio:=private.estadia_llegada(e.id); v_fin:=private.estadia_salida(e.id);
  if v_inicio is null or v_fin is null or v_fin<=v_inicio then return false; end if;
  v_origen:=upper(private.habitacion_normal(e.habitacion));
  if h.estado_operativo not in ('por_verificar','lista')
    and not (h.estado_operativo='ocupada' and v_origen=h.habitacion_key) then return false; end if;
  -- An exact legacy room may be explicitly linked to itself during setup. It
  -- must never be moved to another room by this one-time workflow.
  if exists(select 1 from private.habitaciones_fisicas x where x.habitacion_key=v_origen)
    and v_origen<>h.habitacion_key then return false; end if;
  select count(*)::int into v_ambiguas from private.estadias x
    where x.id<>e.id and x.anulada_en is null and x.salio_en is null
      and upper(private.habitacion_normal(x.habitacion))=v_origen
      and exists(select 1 from private.checkins_activos c where c.estadia_id=x.id);
  if v_ambiguas>0 then return false; end if;
  v_fin_ocupacion:=greatest(v_fin,(now() at time zone 'America/Argentina/Buenos_Aires')::date+1);
  v_inicio_ts:=(v_inicio+time '14:00') at time zone 'America/Argentina/Buenos_Aires';
  v_fin_ts:=(v_fin_ocupacion+time '10:00') at time zone 'America/Argentina/Buenos_Aires';

  -- Match the write RPC's conservative rules: any other active stay assigned
  -- to this physical room excludes it from the chooser.
  if exists(select 1 from private.estadias x where x.id<>e.id and x.anulada_en is null
      and x.salio_en is null
      and upper(private.habitacion_normal(x.habitacion))=h.habitacion_key) then return false; end if;
  for otra in
    select x.salio_en,private.estadia_llegada(x.id) llegada
    from private.estadias x where x.id<>e.id and x.anulada_en is null and x.salio_en is not null
      and upper(private.habitacion_normal(x.habitacion))=h.habitacion_key order by x.id
  loop
    if otra.llegada is null then
      if otra.salio_en>v_inicio_ts then return false; end if;
    elsif (otra.llegada+time '14:00') at time zone 'America/Argentina/Buenos_Aires' < v_fin_ts
       and v_inicio_ts < otra.salio_en then return false;
    end if;
  end loop;
  if exists(select 1 from private.reservas_anotadas a where a.cancelada_en is null and a.estadia_id is null
      and upper(private.habitacion_normal(a.habitacion))=h.habitacion_key
      and (a.fecha_ingreso is null or a.noches is null or a.noches<1)) then return false; end if;
  if exists(select 1 from private.reservas_anotadas a where a.cancelada_en is null and a.estadia_id is null
      and upper(private.habitacion_normal(a.habitacion))=h.habitacion_key
      and (a.fecha_ingreso+time '14:00') at time zone 'America/Argentina/Buenos_Aires' < v_fin_ts
      and v_inicio_ts < (a.fecha_ingreso+a.noches+time '10:00') at time zone 'America/Argentina/Buenos_Aires') then return false; end if;
  if exists(select 1 from private.habitaciones_mantenimiento m where m.habitacion_id=h.id
      and m.resuelto_en is null and m.bloquea_oferta and m.inicia<v_fin_ts
      and coalesce(m.termina,'infinity'::timestamptz)>v_inicio_ts) then return false; end if;
  return true;
end;
$$;
revoke all on function private.inventario_vinculacion_inicial_destino_valido(bigint,bigint) from public,anon,authenticated;

create or replace function public.admin_inventario_vinculaciones_iniciales(p_clave text)
returns json language plpgsql security definer set search_path = '' as $$
declare auth text; actor jsonb; cfg private.inventario_config; vinculadas json;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce((actor->>'dueno')::boolean,false) is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  select * into cfg from private.inventario_config where id=1;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  select coalesce(json_agg(json_build_object(
      'estadia_id',e.id,
      'habitacion',e.habitacion,
      'habitacion_anterior',v.habitacion_anterior,
      'llegada',private.estadia_llegada(e.id),
      'llegada_real',e.llegada_real,
      'salida_prevista',private.estadia_salida(e.id),
      'salio_en',e.salio_en,
      'checkins',(select count(*)::int from private.checkins_activos c where c.estadia_id=e.id),
      'limpiada_en',(select max(l.limpiada_en) from private.habitaciones_limpiezas l
        join private.habitaciones_fisicas h on h.id=l.habitacion_id
        where l.estadia_id=e.id and h.habitacion_key=upper(private.habitacion_normal(e.habitacion))
          and e.salio_en is not null and l.salida_verificada_en=e.salio_en and l.limpiada_en>=e.salio_en),
      'vinculado_en',v.vinculado_en
    ) order by v.vinculado_en desc),'[]'::json) into vinculadas
    from private.inventario_vinculaciones_iniciales v
    join private.estadias e on e.id=v.estadia_id
    where e.anulada_en is null;
  if cfg.habilitado or cfg.reservas_revisadas or cfg.vinculacion_inicial_cerrada then
    return json_build_object('ok',true,'abierto',false,'cerrada',true,'vinculadas',vinculadas,'candidatas','[]'::json);
  end if;
  return json_build_object('ok',true,'abierto',true,'cerrada',false,
    'vinculadas',vinculadas,
    'candidatas',(
    select coalesce(json_agg(json_build_object(
      'estadia_id',e.id,
      'habitacion_origen',e.habitacion,
      'llegada',private.estadia_llegada(e.id),
      'llegada_real',e.llegada_real,
      'salida_prevista',private.estadia_salida(e.id),
      'checkins',(select count(*)::int from private.checkins_activos c where c.estadia_id=e.id),
      'origen_ambiguo',(select count(*) from private.estadias x where x.anulada_en is null and x.salio_en is null
        and upper(private.habitacion_normal(x.habitacion))=upper(private.habitacion_normal(e.habitacion))
        and exists(select 1 from private.checkins_activos c where c.estadia_id=x.id))>1,
      'fechas_verificables',private.estadia_llegada(e.id) is not null and private.estadia_salida(e.id)>private.estadia_llegada(e.id),
      'destinos',coalesce((select json_agg(json_build_object('id',h.id,'habitacion',h.habitacion,'estado',h.estado_operativo)
        order by (h.estado_operativo='lista') desc,h.habitacion_key)
        from private.habitaciones_fisicas h where private.inventario_vinculacion_inicial_destino_valido(e.id,h.id)),'[]'::json)
    ) order by e.id),'[]'::json)
    from private.estadias e
    where e.anulada_en is null and e.salio_en is null
      and exists(select 1 from private.checkins_activos c where c.estadia_id=e.id)
      and not exists(select 1 from private.inventario_vinculaciones_iniciales v
        where v.estadia_id=e.id)
  ));
end;
$$;
revoke all on function public.admin_inventario_vinculaciones_iniciales(text) from public;
grant execute on function public.admin_inventario_vinculaciones_iniciales(text) to anon,authenticated;

create or replace function public.admin_inventario_vincular_estadia_inicial(
  p_clave text,p_solicitud uuid,p_estadia_id bigint,p_habitacion_destino text,p_motivo text
) returns json language plpgsql security definer set search_path = '' as $$
declare
  auth text; actor jsonb; cfg private.inventario_config; e private.estadias; h private.habitaciones_fisicas;
  old_key text; destino text; alias text; motivo text; inicio date; fin date; fin_ocupacion date;
  inicio_ts timestamptz; fin_ts timestamptz; otra record; prev private.inventario_vinculaciones_iniciales;
  n_checkins int; n_activas_origen int;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce((actor->>'dueno')::boolean,false) is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  motivo:=btrim(coalesce(p_motivo,''));
  if p_solicitud is null or p_estadia_id is null or length(motivo) not between 5 and 300 or motivo ~ '[[:cntrl:]]' then
    return json_build_object('ok',false,'error','datos_invalidos');
  end if;
  destino:=private.habitacion_normal(p_habitacion_destino);
  if destino is null or not private.habitacion_ok(destino) then return json_build_object('ok',false,'error','habitacion_invalida'); end if;
  alias:=coalesce(nullif(actor->>'alias',''),'Dueño');

  select * into cfg from private.inventario_config where id=1 for update;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  if cfg.habilitado or cfg.reservas_revisadas then return json_build_object('ok',false,'error','inventario_vinculacion_inicial_cerrada'); end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('inventario-vinculacion-inicial:'||p_solicitud::text));
  select * into prev from private.inventario_vinculaciones_iniciales where solicitud=p_solicitud;
  if found then
    if prev.estadia_id=p_estadia_id and upper(private.habitacion_normal(prev.habitacion_nueva))=upper(destino) and prev.motivo=motivo then
      return json_build_object('ok',true,'idempotente',true,'estadia_id',prev.estadia_id,
        'habitacion_anterior',prev.habitacion_anterior,'habitacion',prev.habitacion_nueva);
    end if;
    return json_build_object('ok',false,'error','solicitud_reutilizada');
  end if;

  -- A one-time owner reconciliation must not race a check-in, checkout,
  -- extension, room edit, incoming booking, cleaning, or maintenance write.
  begin
    lock table private.estadias,private.checkins,private.reservas_anotadas,
      private.estadia_extensiones,private.habitaciones_limpiezas,
      private.habitaciones_mantenimiento,private.habitaciones_fisicas
      in share row exclusive mode nowait;
  exception when lock_not_available then
    return json_build_object('ok',false,'error','inventario_reintentar_actividad');
  end;

  select * into e from private.estadias where id=p_estadia_id for update;
  if not found or e.anulada_en is not null then return json_build_object('ok',false,'error','estadia_cerrada'); end if;
  if e.salio_en is not null then return json_build_object('ok',false,'error','estadia_cerrada'); end if;
  select count(*)::int into n_checkins from private.checkins_activos c where c.estadia_id=e.id;
  if n_checkins=0 then return json_build_object('ok',false,'error','inventario_inicial_sin_checkin'); end if;
  old_key:=upper(private.habitacion_normal(e.habitacion));
  if exists(select 1 from private.inventario_vinculaciones_iniciales x where x.estadia_id=e.id) then
    return json_build_object('ok',false,'error','inventario_inicial_ya_vinculada');
  end if;
  if exists(select 1 from private.habitaciones_fisicas x where x.habitacion_key=old_key)
    and old_key<>upper(destino) then
    return json_build_object('ok',false,'error','inventario_inicial_ya_vinculada');
  end if;
  select count(*)::int into n_activas_origen from private.estadias x
    where x.id<>e.id and x.anulada_en is null and x.salio_en is null
      and upper(private.habitacion_normal(x.habitacion))=old_key
      and exists(select 1 from private.checkins_activos c where c.estadia_id=x.id);
  if n_activas_origen>0 then return json_build_object('ok',false,'error','inventario_inicial_origen_ambiguo'); end if;

  select * into h from private.habitaciones_fisicas where habitacion_key=upper(destino) for update;
  if not found then return json_build_object('ok',false,'error','inventario_habitacion_desconocida'); end if;
  if h.estado_operativo='fuera_servicio' then return json_build_object('ok',false,'error','inventario_fuera_servicio'); end if;
  if h.estado_operativo='falta_limpiar' then return json_build_object('ok',false,'error','inventario_limpieza_pendiente'); end if;
  if h.estado_operativo='ocupada' and old_key<>upper(destino) then return json_build_object('ok',false,'error','inventario_habitacion_ocupada'); end if;
  if h.estado_operativo not in ('por_verificar','lista','ocupada') then return json_build_object('ok',false,'error','inventario_estado_no_disponible'); end if;

  inicio:=private.estadia_llegada(e.id); fin:=private.estadia_salida(e.id);
  if inicio is null or fin is null or fin<=inicio then return json_build_object('ok',false,'error','inventario_fecha_desconocida'); end if;
  -- The guest has no registered checkout, so the occupancy interval includes
  -- today even when a stale planned departure is in the past. This is not a
  -- checkout inference: it only prevents assigning a room over the live stay.
  fin_ocupacion:=greatest(fin,(now() at time zone 'America/Argentina/Buenos_Aires')::date+1);
  inicio_ts:=(inicio+time '14:00') at time zone 'America/Argentina/Buenos_Aires';
  fin_ts:=(fin_ocupacion+time '10:00') at time zone 'America/Argentina/Buenos_Aires';

  if exists(select 1 from private.estadias x where x.id<>e.id and x.anulada_en is null
      and upper(private.habitacion_normal(x.habitacion))=upper(destino) and x.salio_en is null) then
    return json_build_object('ok',false,'error','inventario_habitacion_ocupada');
  end if;
  for otra in
    select x.id,x.salio_en,private.estadia_llegada(x.id) llegada,private.estadia_salida(x.id) salida
    from private.estadias x where x.id<>e.id and x.anulada_en is null and x.salio_en is not null
      and upper(private.habitacion_normal(x.habitacion))=upper(destino) order by x.id
  loop
    if otra.llegada is null then
      if otra.salio_en>inicio_ts then return json_build_object('ok',false,'error','inventario_fecha_desconocida'); end if;
    else
      if (otra.llegada+time '14:00') at time zone 'America/Argentina/Buenos_Aires' < fin_ts
        and inicio_ts < otra.salio_en then
        return json_build_object('ok',false,'error','inventario_reserva_conflicto');
      end if;
    end if;
  end loop;
  if exists(select 1 from private.reservas_anotadas a where a.cancelada_en is null and a.estadia_id is null
      and upper(private.habitacion_normal(a.habitacion))=upper(destino)
      and (a.fecha_ingreso is null or a.noches is null or a.noches<1)) then
    return json_build_object('ok',false,'error','inventario_fecha_desconocida');
  end if;
  if exists(select 1 from private.reservas_anotadas a where a.cancelada_en is null and a.estadia_id is null
      and upper(private.habitacion_normal(a.habitacion))=upper(destino)
      and (a.fecha_ingreso+time '14:00') at time zone 'America/Argentina/Buenos_Aires' < fin_ts
      and inicio_ts < (a.fecha_ingreso+a.noches+time '10:00') at time zone 'America/Argentina/Buenos_Aires') then
    return json_build_object('ok',false,'error','inventario_reserva_conflicto');
  end if;
  if exists(select 1 from private.habitaciones_mantenimiento m where m.habitacion_id=h.id
      and m.resuelto_en is null and m.bloquea_oferta and m.inicia<fin_ts
      and coalesce(m.termina,'infinity'::timestamptz)>inicio_ts) then
    return json_build_object('ok',false,'error','inventario_mantenimiento');
  end if;

  perform private.habitacion_bloquear(upper(destino));
  perform set_config('app.inventario_actor',alias,true);
  perform set_config('app.inventario_rol','admin',true);
  perform set_config('app.inventario_motivo',left(motivo,300),true);
  -- Keep the same reservation/check-in identities and payment data. Only the
  -- room reference is synchronized; no new stay or check-in is inserted.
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
    jsonb_build_object('habitacion',destino,'estadia_id',e.id,'checkins_preservados',n_checkins,'vinculacion_inicial',true));
  perform private.auditar('admin','inventario_vincular_estadia_inicial',e.id,
    jsonb_build_object('solicitud',p_solicitud,'habitacion_anterior',e.habitacion,
      'habitacion_nueva',destino,'checkins_preservados',n_checkins,'motivo',left(motivo,300)));
  return json_build_object('ok',true,'idempotente',false,'estadia_id',e.id,
    'habitacion_anterior',e.habitacion,'habitacion',destino,'checkins_preservados',n_checkins);
end;
$$;
revoke all on function public.admin_inventario_vincular_estadia_inicial(text,uuid,bigint,text,text) from public;
grant execute on function public.admin_inventario_vincular_estadia_inicial(text,uuid,bigint,text,text) to anon,authenticated;

create or replace function public.admin_inventario_vinculacion_inicial_cerrar(p_clave text)
returns json language plpgsql security definer set search_path = '' as $$
declare auth text; actor jsonb; cfg private.inventario_config; v_alias text; v_pendientes int;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce((actor->>'dueno')::boolean,false) is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  v_alias:=coalesce(nullif(actor->>'alias',''),'Dueño');
  select * into cfg from private.inventario_config where id=1 for update;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  if cfg.vinculacion_inicial_cerrada or cfg.reservas_revisadas then
    return json_build_object('ok',true,'cerrada',true,'idempotente',true,'piloto_apagado',not cfg.habilitado);
  end if;
  if cfg.habilitado then return json_build_object('ok',false,'error','inventario_activo'); end if;
  begin
    lock table private.estadias,private.checkins,private.reservas_anotadas,
      private.estadia_extensiones,private.habitaciones_limpiezas,
      private.habitaciones_mantenimiento,private.habitaciones_fisicas
      in share row exclusive mode nowait;
  exception when lock_not_available then
    return json_build_object('ok',false,'error','inventario_reintentar_actividad');
  end;
  select count(*)::int into v_pendientes
  from private.estadias e
  where e.anulada_en is null and e.salio_en is null
    and exists(select 1 from private.checkins_activos c where c.estadia_id=e.id)
    and not exists(select 1 from private.inventario_vinculaciones_iniciales v
      where v.estadia_id=e.id);
  if v_pendientes>0 then
    return json_build_object('ok',false,'error','inventario_vinculaciones_pendientes','pendientes',v_pendientes);
  end if;
  update private.inventario_config set vinculacion_inicial_cerrada=true,
    actualizado_en=now(),actualizado_por=v_alias where id=1;
  perform private.auditar('admin','inventario_vinculacion_inicial_cerrar',null,
    jsonb_build_object('alias',v_alias,'rol','admin','pendientes',0,'piloto_apagado',true));
  return json_build_object('ok',true,'cerrada',true,'idempotente',false,'piloto_apagado',true);
end;
$$;
revoke all on function public.admin_inventario_vinculacion_inicial_cerrar(text) from public;
grant execute on function public.admin_inventario_vinculacion_inicial_cerrar(text) to anon,authenticated;

comment on function public.admin_inventario_vinculaciones_iniciales(text) is
  'Owner-only initial check-in mapping candidates and audit-only mapped summaries. Returns no guest data; pilot remains unchanged.';
comment on function public.admin_inventario_vincular_estadia_inicial(text,uuid,bigint,text,text) is
  'Owner-only initial inventory mapping. Allows a same-room explicit audit link or maps an unknown legacy room; preserves stay, check-in, guest and payment identity.';

commit;
