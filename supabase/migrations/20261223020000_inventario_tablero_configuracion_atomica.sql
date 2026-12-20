-- Separates the owner's initial room-by-room setup from the daily room board.
-- No reservation, check-in, guest, payment or inventory flag is changed by this migration.
begin;

create or replace function public.admin_inventario_tablero_datos(p_clave text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  auth text;
  actor jsonb;
  cfg private.inventario_config;
begin
  auth := private.comprobar_clave(p_clave);
  if auth <> 'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor := private.actor(p_clave);
  if coalesce((actor->>'dueno')::boolean,false) is not true then
    return json_build_object('ok',false,'error','sin_permiso');
  end if;
  select * into cfg from private.inventario_config where id=1;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;

  return json_build_object(
    'ok',true,
    'abierto',not cfg.habilitado and not cfg.reservas_revisadas and not cfg.vinculacion_inicial_cerrada,
    'piloto_apagado',not cfg.habilitado,
    'habitaciones',(select coalesce(json_agg(json_build_object(
      'id',h.id,'habitacion',h.habitacion,'estado',h.estado_operativo,
      'estado_desde',h.estado_desde,'estado_por',h.estado_por,'actualizado',h.actualizado
    ) order by h.habitacion_key),'[]'::json) from private.habitaciones_fisicas h),
    'vinculadas',(select coalesce(json_agg(json_build_object(
      'estadia_id',e.id,'habitacion',e.habitacion,'habitacion_anterior',v.habitacion_anterior,
      'llegada',private.estadia_llegada(e.id),'llegada_real',e.llegada_real,
      'salida_prevista',private.estadia_salida(e.id),'salio_en',e.salio_en,
      'checkins',(select count(*)::int from private.checkins_activos c where c.estadia_id=e.id),
      'limpiada_en',(select max(l.limpiada_en) from private.habitaciones_limpiezas l
        join private.habitaciones_fisicas h on h.id=l.habitacion_id
        where l.estadia_id=e.id and h.habitacion_key=upper(private.habitacion_normal(e.habitacion))
          and e.salio_en is not null and l.salida_verificada_en=e.salio_en and l.limpiada_en>=e.salio_en),
      'vinculado_en',v.vinculado_en
    ) order by v.vinculado_en desc),'[]'::json)
      from private.inventario_vinculaciones_iniciales v
      join private.estadias e on e.id=v.estadia_id
      where e.anulada_en is null),
    -- Candidates are private, owner-only metadata: reservation id, source room and dates only.
    -- Once initial setup is closed, only Por verificar rooms are returned as individual targets.
    'candidatas',(select coalesce(json_agg(json_build_object(
      'estadia_id',e.id,'habitacion_origen',e.habitacion,
      'llegada',private.estadia_llegada(e.id),'llegada_real',e.llegada_real,
      'salida_prevista',private.estadia_salida(e.id),
      'checkins',(select count(*)::int from private.checkins_activos c where c.estadia_id=e.id),
      'origen_ambiguo',(select count(*) from private.estadias x
        where x.anulada_en is null and x.salio_en is null
          and upper(private.habitacion_normal(x.habitacion))=upper(private.habitacion_normal(e.habitacion))
          and exists(select 1 from private.checkins_activos c where c.estadia_id=x.id))>1,
      'fechas_verificables',private.estadia_llegada(e.id) is not null
        and private.estadia_salida(e.id)>private.estadia_llegada(e.id),
      'destinos',coalesce((select json_agg(json_build_object(
        'id',h.id,'habitacion',h.habitacion,'estado',h.estado_operativo
      ) order by (h.estado_operativo='lista') desc,h.habitacion_key)
        from private.habitaciones_fisicas h
        where (not cfg.vinculacion_inicial_cerrada or h.estado_operativo='por_verificar')
          and private.inventario_vinculacion_inicial_destino_valido(e.id,h.id)),'[]'::json)
    ) order by e.id),'[]'::json)
      from private.estadias e
      where e.anulada_en is null and e.salio_en is null
        and exists(select 1 from private.checkins_activos c where c.estadia_id=e.id)
        and not exists(select 1 from private.inventario_vinculaciones_iniciales v where v.estadia_id=e.id))
  );
end;
$$;
revoke all on function public.admin_inventario_tablero_datos(text) from public;
grant execute on function public.admin_inventario_tablero_datos(text) to anon,authenticated;

-- Keep a same-number legacy row from becoming a physical link. Only a real
-- inventory mapping plus an active check-in prevents a manual room-state change.
create or replace function public.admin_inventario_tablero_estado_guardar(
  p_clave text,p_habitacion_id bigint,p_estado text,p_motivo text
) returns json language plpgsql security definer set search_path = '' as $$
declare
  auth text; actor jsonb; v_alias text; h private.habitaciones_fisicas;
  ultima private.estadias; v_limpieza boolean;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce((actor->>'dueno')::boolean,false) is not true then
    return json_build_object('ok',false,'error','sin_permiso');
  end if;
  v_alias:=coalesce(nullif(actor->>'alias',''),'Dueño');
  if p_estado is null or p_estado not in ('lista','falta_limpiar','fuera_servicio') then
    return json_build_object('ok',false,'error',case when p_estado='ocupada'
      then 'inventario_ocupada_requiere_checkin' else 'estado_invalido' end);
  end if;
  if p_motivo is null or length(btrim(p_motivo)) not between 5 and 300 or p_motivo ~ '[[:cntrl:]]' then
    return json_build_object('ok',false,'error','motivo_obligatorio');
  end if;
  select * into h from private.habitaciones_fisicas where id=p_habitacion_id;
  if not found then return json_build_object('ok',false,'error','habitacion_no_existe'); end if;
  perform private.habitacion_bloquear(h.habitacion_key);
  begin
    lock table private.estadias,private.checkins,private.inventario_vinculaciones_iniciales,
      private.habitaciones_fisicas,private.habitaciones_limpiezas,private.habitaciones_mantenimiento
      in share row exclusive mode nowait;
  exception when lock_not_available then
    return json_build_object('ok',false,'error','inventario_reintentar_actividad');
  end;
  select * into h from private.habitaciones_fisicas where id=p_habitacion_id for update;
  if not found then return json_build_object('ok',false,'error','habitacion_no_existe'); end if;

  if exists(select 1
      from private.inventario_vinculaciones_iniciales v
      join private.estadias e on e.id=v.estadia_id
      where e.anulada_en is null and e.salio_en is null
        and upper(private.habitacion_normal(e.habitacion))=h.habitacion_key
        and exists(select 1 from private.checkins_activos c where c.estadia_id=e.id)) then
    return json_build_object('ok',false,'error','inventario_checkin_real_requiere_salida');
  end if;
  if p_estado<>'fuera_servicio' and exists(select 1 from private.habitaciones_mantenimiento m
      where m.habitacion_id=h.id and m.resuelto_en is null and m.bloquea_oferta) then
    return json_build_object('ok',false,'error','inventario_mantenimiento_abierto');
  end if;

  perform set_config('app.inventario_actor',v_alias,true);
  perform set_config('app.inventario_rol','admin',true);
  perform set_config('app.inventario_motivo',btrim(p_motivo),true);
  if p_estado='lista' then
    select e.* into ultima
    from private.inventario_vinculaciones_iniciales v
    join private.estadias e on e.id=v.estadia_id
    where e.anulada_en is null and e.salio_en is not null
      and upper(private.habitacion_normal(e.habitacion))=h.habitacion_key
    order by e.salio_en desc,e.id desc limit 1;
    if found then
      select exists(select 1 from private.habitaciones_limpiezas l
        where l.estadia_id=ultima.id and l.habitacion_id=h.id
          and l.salida_verificada_en=ultima.salio_en and l.limpiada_en>=ultima.salio_en)
        into v_limpieza;
      if not v_limpieza then
        insert into private.habitaciones_limpiezas
          (habitacion_id,estadia_id,salida_verificada_en,limpiada_en,limpiada_por,nota)
        values(h.id,ultima.id,ultima.salio_en,greatest(now(),ultima.salio_en),v_alias,btrim(p_motivo));
        return json_build_object('ok',true,'id',h.id,'estado','lista','limpieza_registrada',true,
          'estadia_id',ultima.id,'salida_verificada_en',ultima.salio_en);
      end if;
    end if;
  end if;
  update private.habitaciones_fisicas set estado_operativo=p_estado,
    estado_origen=case when p_estado='fuera_servicio' then 'bloqueo_dueno' else null end,
    estado_desde=now(),estado_por=v_alias,actualizado=now(),actualizado_por=v_alias
    where id=h.id;
  perform private.auditar('admin','inventario_tablero_estado_guardar',null,
    jsonb_build_object('habitacion_id',h.id,'habitacion',h.habitacion,
      'anterior',h.estado_operativo,'nuevo',p_estado,'motivo',btrim(p_motivo),'por',v_alias));
  return json_build_object('ok',true,'id',h.id,'estado',p_estado,'limpieza_registrada',false);
end;
$$;
revoke all on function public.admin_inventario_tablero_estado_guardar(text,bigint,text,text) from public;
grant execute on function public.admin_inventario_tablero_estado_guardar(text,bigint,text,text) to anon,authenticated;

-- Once the global setup is closed, a newly added Por verificar room can still
-- receive one explicit owner-confirmed link. Existing rooms and links remain
-- closed; the global setup is never reopened and no status is inferred.
create or replace function private.inventario_vinculacion_inicial_guardar_abierta()
returns trigger language plpgsql security definer set search_path = '' as $$
declare cfg private.inventario_config; v_estado text;
begin
  select * into cfg from private.inventario_config where id=1;
  if not found or cfg.habilitado or cfg.reservas_revisadas then
    raise exception using errcode='P0001',message='inventario_vinculacion_inicial_cerrada';
  end if;
  if cfg.vinculacion_inicial_cerrada then
    select h.estado_operativo into v_estado from private.habitaciones_fisicas h
      where h.id=new.habitacion_id for update;
    if not found or v_estado<>'por_verificar'
      or exists(select 1 from private.inventario_vinculaciones_iniciales v
        where v.habitacion_id=new.habitacion_id) then
      raise exception using errcode='P0001',message='inventario_vinculacion_inicial_cerrada';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.inventario_vinculacion_inicial_guardar_abierta() from public,anon,authenticated;

-- The previous RPC remains the single implementation for all link validation
-- and auditing. This wrapper makes the closed setup permit only a new/unset room.
alter function public.admin_inventario_vincular_estadia_inicial(text,uuid,bigint,text,text)
  rename to admin_inventario_vincular_estadia_inicial_legacy;
revoke all on function public.admin_inventario_vincular_estadia_inicial_legacy(text,uuid,bigint,text,text)
  from public,anon,authenticated;
create or replace function public.admin_inventario_vincular_estadia_inicial(
  p_clave text,p_solicitud uuid,p_estadia_id bigint,p_habitacion_destino text,p_motivo text
) returns json language plpgsql security definer set search_path = '' as $$
declare
  auth text; actor jsonb; cfg private.inventario_config; h private.habitaciones_fisicas;
  prev private.inventario_vinculaciones_iniciales; destino text; motivo text;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce((actor->>'dueno')::boolean,false) is not true then
    return json_build_object('ok',false,'error','sin_permiso');
  end if;
  destino:=private.habitacion_normal(p_habitacion_destino);
  motivo:=btrim(coalesce(p_motivo,''));
  select * into cfg from private.inventario_config where id=1;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  if cfg.habilitado or cfg.reservas_revisadas then
    return json_build_object('ok',false,'error','inventario_vinculacion_inicial_cerrada');
  end if;
  if p_solicitud is not null then
    select * into prev from private.inventario_vinculaciones_iniciales where solicitud=p_solicitud;
    if found and prev.estadia_id=p_estadia_id
      and upper(private.habitacion_normal(prev.habitacion_nueva))=upper(destino)
      and prev.motivo=motivo then
      return public.admin_inventario_vincular_estadia_inicial_legacy(
        p_clave,p_solicitud,p_estadia_id,p_habitacion_destino,p_motivo);
    end if;
  end if;
  if cfg.vinculacion_inicial_cerrada then
    select * into h from private.habitaciones_fisicas where habitacion_key=upper(destino);
    if not found then return json_build_object('ok',false,'error','inventario_habitacion_desconocida'); end if;
    if h.estado_operativo<>'por_verificar' then
      return json_build_object('ok',false,'error','inventario_vinculacion_inicial_cerrada');
    end if;
  end if;
  return public.admin_inventario_vincular_estadia_inicial_legacy(
    p_clave,p_solicitud,p_estadia_id,p_habitacion_destino,p_motivo);
end;
$$;
revoke all on function public.admin_inventario_vincular_estadia_inicial(text,uuid,bigint,text,text) from public;
grant execute on function public.admin_inventario_vincular_estadia_inicial(text,uuid,bigint,text,text) to anon,authenticated;

-- Apply all chosen room states and links in one transaction, then close setup.
-- Unchanged and Por verificar rooms are not rewritten or inferred as Libre.
create or replace function public.admin_inventario_tablero_config_guardar(
  p_clave text,p_cambios jsonb
) returns json language plpgsql security definer set search_path = '' as $$
declare
  auth text; actor jsonb; v_alias text; cfg private.inventario_config;
  item jsonb; room private.habitaciones_fisicas; stay_id bigint; room_id bigint;
  state text; reason text; revision timestamptz; solicitud uuid; r json;
  v_detail text; v_changed integer:=0; v_linked integer:=0;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce((actor->>'dueno')::boolean,false) is not true then
    return json_build_object('ok',false,'error','sin_permiso');
  end if;
  v_alias:=coalesce(nullif(actor->>'alias',''),'Dueño');
  if p_cambios is null or jsonb_typeof(p_cambios)<>'array' or jsonb_array_length(p_cambios)>100 then
    return json_build_object('ok',false,'error','inventario_config_lista_invalida');
  end if;
  select * into cfg from private.inventario_config where id=1 for update;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  if cfg.habilitado or cfg.reservas_revisadas then
    return json_build_object('ok',false,'error','inventario_configuracion_cerrada');
  end if;
  if cfg.vinculacion_inicial_cerrada then
    return json_build_object('ok',false,'error','inventario_configuracion_cerrada');
  end if;
  begin
    lock table private.estadias,private.checkins,private.reservas_anotadas,
      private.estadia_extensiones,private.inventario_vinculaciones_iniciales,
      private.habitaciones_fisicas,private.habitaciones_limpiezas,
      private.habitaciones_mantenimiento in share row exclusive mode nowait;
  exception when lock_not_available then
    return json_build_object('ok',false,'error','inventario_reintentar_actividad');
  end;

  -- Validate JSON types and casts before using them in sort/group expressions.
  -- This keeps malformed input on the normal error path and prevents numeric
  -- spellings such as "01" and "1" from naming the same room twice.
  for item in select value from jsonb_array_elements(p_cambios) loop
    if jsonb_typeof(item) is distinct from 'object' then
      return json_build_object('ok',false,'error','inventario_config_lista_invalida');
    end if;
    begin
      room_id:=nullif(item->>'habitacion_id','')::bigint;
      state:=item->>'estado';
      reason:=btrim(coalesce(item->>'motivo',''));
      revision:=nullif(item->>'actualizado','')::timestamptz;
      stay_id:=null;
      solicitud:=null;
      if state='ocupada' then
        stay_id:=nullif(item->>'estadia_id','')::bigint;
        solicitud:=nullif(item->>'solicitud','')::uuid;
      end if;
    exception when others then
      return json_build_object('ok',false,'error','inventario_config_lista_invalida');
    end;
    if room_id is null or room_id<=0 or state is null
      or state not in ('lista','ocupada','falta_limpiar','fuera_servicio')
      or revision is null or length(reason) not between 5 and 300 or reason ~ '[[:cntrl:]]' then
      return json_build_object('ok',false,'error','inventario_config_lista_invalida');
    end if;
    if state='ocupada' and (stay_id is null or solicitud is null) then
      return json_build_object('ok',false,'error','inventario_config_checkin_obligatorio');
    end if;
  end loop;

  if jsonb_array_length(p_cambios)>0 and (
    select count(*)<>count(distinct (x->>'habitacion_id')::bigint)
      from jsonb_array_elements(p_cambios) x) then
    return json_build_object('ok',false,'error','inventario_config_habitacion_repetida');
  end if;
  if jsonb_array_length(p_cambios)>0 and (
    select count(*)<>count(distinct nullif(x->>'estadia_id','')::bigint)
      from jsonb_array_elements(p_cambios) x where x->>'estado'='ocupada') then
    return json_build_object('ok',false,'error','inventario_config_checkin_repetido');
  end if;

  -- Validate the whole batch before any state, link or close write.
  for item in select value from jsonb_array_elements(p_cambios) order by (value->>'habitacion_id')::bigint loop
    begin
      room_id:=(item->>'habitacion_id')::bigint;
      state:=item->>'estado';
      reason:=btrim(coalesce(item->>'motivo',''));
      revision:=nullif(item->>'actualizado','')::timestamptz;
    exception when others then
      return json_build_object('ok',false,'error','inventario_config_lista_invalida');
    end;
    if room_id is null or state not in ('lista','ocupada','falta_limpiar','fuera_servicio')
      or revision is null or length(reason) not between 5 and 300 or reason ~ '[[:cntrl:]]' then
      return json_build_object('ok',false,'error','inventario_config_lista_invalida');
    end if;
    select * into room from private.habitaciones_fisicas where id=room_id for update;
    if not found then return json_build_object('ok',false,'error','habitacion_no_existe'); end if;
    if room.actualizado is distinct from revision then
      return json_build_object('ok',false,'error','inventario_config_cambio_concurrente','habitacion',room.habitacion);
    end if;
    if state='ocupada' then
      begin stay_id:=nullif(item->>'estadia_id','')::bigint;
      exception when others then return json_build_object('ok',false,'error','inventario_config_checkin_obligatorio'); end;
      if stay_id is null or not private.inventario_vinculacion_inicial_destino_valido(stay_id,room_id) then
        return json_build_object('ok',false,'error','inventario_config_checkin_no_disponible','habitacion',room.habitacion);
      end if;
      if exists(select 1 from private.inventario_vinculaciones_iniciales v where v.estadia_id=stay_id) then
        return json_build_object('ok',false,'error','inventario_inicial_ya_vinculada','habitacion',room.habitacion);
      end if;
    else
      if exists(select 1 from private.inventario_vinculaciones_iniciales v
        join private.estadias e on e.id=v.estadia_id
        where e.anulada_en is null and e.salio_en is null
          and upper(private.habitacion_normal(e.habitacion))=room.habitacion_key
          and exists(select 1 from private.checkins_activos c where c.estadia_id=e.id)) then
        return json_build_object('ok',false,'error','inventario_checkin_real_requiere_salida','habitacion',room.habitacion);
      end if;
      if state<>'fuera_servicio' and exists(select 1 from private.habitaciones_mantenimiento m
        where m.habitacion_id=room.id and m.resuelto_en is null and m.bloquea_oferta) then
        return json_build_object('ok',false,'error','inventario_mantenimiento_abierto','habitacion',room.habitacion);
      end if;
    end if;
  end loop;

  -- All writes run inside a subtransaction. Any unexpected rejected RPC rolls
  -- back prior writes in this batch, including links and the configuration close.
  begin
    for item in select value from jsonb_array_elements(p_cambios) order by (value->>'habitacion_id')::bigint loop
      room_id:=(item->>'habitacion_id')::bigint;
      state:=item->>'estado';
      reason:=btrim(item->>'motivo');
      if state='ocupada' then
        r:=public.admin_inventario_vincular_estadia_inicial(
          p_clave,nullif(item->>'solicitud','')::uuid,(item->>'estadia_id')::bigint,
          (select h.habitacion from private.habitaciones_fisicas h where h.id=room_id),reason);
        if coalesce((r->>'ok')::boolean,false) is not true then
          raise exception using errcode='P0001',message='inventario_config_rpc_rechazada',detail=r::text;
        end if;
        v_linked:=v_linked+1;
      else
        r:=public.admin_inventario_tablero_estado_guardar(p_clave,room_id,state,reason);
        if coalesce((r->>'ok')::boolean,false) is not true then
          raise exception using errcode='P0001',message='inventario_config_rpc_rechazada',detail=r::text;
        end if;
      end if;
      v_changed:=v_changed+1;
    end loop;
    update private.inventario_config set vinculacion_inicial_cerrada=true,
      actualizado_en=now(),actualizado_por=v_alias where id=1;
    perform private.auditar('admin','inventario_tablero_config_guardar',null,
      jsonb_build_object('actor',v_alias,'rol','admin','habitaciones_actualizadas',v_changed,
        'vinculos',v_linked,'por_verificar_preservadas',true,'piloto_apagado',not cfg.habilitado));
  exception when others then
    get stacked diagnostics v_detail = pg_exception_detail;
    if sqlerrm='inventario_config_rpc_rechazada' and v_detail is not null then
      return (v_detail::jsonb)||jsonb_build_object('batch_revertido',true);
    end if;
    return json_build_object('ok',false,'error','inventario_config_no_guardada','batch_revertido',true);
  end;
  return json_build_object('ok',true,'cerrada',true,'habitaciones_actualizadas',v_changed,
    'vinculos',v_linked,'por_verificar_preservadas',true,'piloto_apagado',not cfg.habilitado);
end;
$$;
revoke all on function public.admin_inventario_tablero_config_guardar(text,jsonb) from public;
grant execute on function public.admin_inventario_tablero_config_guardar(text,jsonb) to anon,authenticated;

comment on function public.admin_inventario_tablero_datos(text) is
  'Owner-only inventory board data. Legacy unlinked check-ins are candidates only when the owner selects Ocupada; no guest fields are returned.';
comment on function public.admin_inventario_tablero_config_guardar(text,jsonb) is
  'Owner-only atomic initial room status save and durable setup close. Unchanged Por verificar rooms remain untouched.';

commit;
