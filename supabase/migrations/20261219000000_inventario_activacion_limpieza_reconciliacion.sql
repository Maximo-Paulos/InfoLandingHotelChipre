-- Serializar activación y preservar bloqueos administrativos / tareas vigentes.
-- Sólo reemplaza funciones; no modifica filas operativas ni prende el piloto.
begin;
create or replace function public.admin_inventario_config_guardar(
  p_clave text,p_habilitado boolean,p_padron_confirmado boolean,p_reservas_revisadas boolean,
  p_cobertura_desde date,p_cobertura_hasta_exclusiva date,p_por_verificar_revisado boolean default false
) returns json language plpgsql security definer set search_path = '' as $$
declare auth text; actor jsonb; cfg private.inventario_config; preview json; h private.habitaciones_fisicas; v_estado text; v_activas int; v_salida record; quien text;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce((actor->>'dueno')::boolean,false) is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  select * into cfg from private.inventario_config where id=1 for update;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  quien:=coalesce(nullif(actor->>'alias',''),'Dueño');
  if p_habilitado then
    if p_padron_confirmado is not true or p_reservas_revisadas is not true or p_cobertura_desde is null or p_cobertura_hasta_exclusiva<=p_cobertura_desde then
      return json_build_object('ok',false,'error','inventario_requiere_reconciliacion'); end if;
    -- Lock every table providing activation evidence before reading it. NOWAIT avoids
    -- deadlocks with an operational write already holding a room/record lock.
    -- Ordinary SELECTs remain permitted; concurrent writes continue after commit.
    begin
      lock table private.estadias, private.checkins, private.reservas_anotadas,
        private.estadia_extensiones, private.habitaciones_limpiezas,
        private.habitaciones_mantenimiento, private.habitaciones_fisicas
        in exclusive mode nowait;
    exception when lock_not_available then
      return json_build_object('ok',false,'error','inventario_reintentar_actividad');
    end;
    preview:=public.admin_inventario_reconciliar(p_clave);
    if coalesce((preview->>'ok')::boolean,false) is not true then return preview; end if;
    if json_array_length(preview->'codigos_sin_habitacion')>0 or json_array_length(preview->'reservas_sin_habitacion')>0
       or exists(select 1 from json_array_elements(preview->'habitaciones') x where x->>'estado_derivado'='conflicto') then
      return json_build_object('ok',false,'error','inventario_requiere_reconciliacion'); end if;
    if exists(select 1 from private.habitaciones_fisicas where estado_operativo='por_verificar')
       and p_por_verificar_revisado is not true then
      return json_build_object('ok',false,'error','inventario_pendientes_sin_confirmar'); end if;

    -- Análisis sin escrituras: no permitir dos huéspedes activos en una misma habitación.
    if exists(select 1 from private.habitaciones_fisicas r where
      (select count(*) from private.estadias e where e.anulada_en is null and e.salio_en is null
       and (e.llegada_real is not null or exists(select 1 from private.checkins c where c.estadia_id=e.id))
       and upper(private.habitacion_normal(e.habitacion))=r.habitacion_key)>1) then
      return json_build_object('ok',false,'error','inventario_requiere_reconciliacion'); end if;

    -- Revalidar intervalos que intersectan la cobertura; no activar con reservas ya solapadas.
    if exists(
      with reservas as (
        select 'e:'||e.id::text ref,upper(private.habitacion_normal(e.habitacion)) room_key,
          case when coalesce(e.noche_operativa,private.estadia_llegada(e.id)) is null then null else
            ((coalesce(e.noche_operativa,private.estadia_llegada(e.id))+time '14:00') at time zone 'America/Argentina/Buenos_Aires') end desde,
          case when e.salio_en is not null then e.salio_en else
            case when private.estadia_salida(e.id) is null then null else
              ((private.estadia_salida(e.id)+time '10:00') at time zone 'America/Argentina/Buenos_Aires') end end hasta
        from private.estadias e where e.anulada_en is null
        union all
        select 'a:'||a.id::text,upper(private.habitacion_normal(a.habitacion)),
          ((a.fecha_ingreso+time '14:00') at time zone 'America/Argentina/Buenos_Aires'),
          ((a.fecha_ingreso+a.noches+time '10:00') at time zone 'America/Argentina/Buenos_Aires')
        from private.reservas_anotadas a where a.cancelada_en is null and a.estadia_id is null
      )
      select 1 from reservas a join reservas b on a.room_key=b.room_key and a.ref<b.ref
      where a.desde is not null and b.desde is not null and a.hasta is not null and b.hasta is not null
        and a.desde < (p_cobertura_hasta_exclusiva::timestamp at time zone 'America/Argentina/Buenos_Aires')
        and b.desde < (p_cobertura_hasta_exclusiva::timestamp at time zone 'America/Argentina/Buenos_Aires')
        and a.hasta > (p_cobertura_desde::timestamp at time zone 'America/Argentina/Buenos_Aires')
        and b.hasta > (p_cobertura_desde::timestamp at time zone 'America/Argentina/Buenos_Aires')
        and a.desde < b.hasta and b.desde < a.hasta
    ) then return json_build_object('ok',false,'error','inventario_requiere_reconciliacion'); end if;

    -- Lock rooms in stable order; derive only evidence-backed states, preserving owner blocks and all unknown states.
    for h in select * from private.habitaciones_fisicas order by habitacion_key for update loop
      perform private.habitacion_bloquear(h.habitacion_key);
      v_estado:=h.estado_operativo;
      if h.estado_operativo='fuera_servicio' or exists(
        select 1 from private.habitaciones_mantenimiento m where m.habitacion_id=h.id and m.resuelto_en is null
         and m.bloquea_oferta and m.inicia<=now() and (m.termina is null or now()<m.termina)) then
        v_estado:='fuera_servicio';
      else
        select count(*)::int into v_activas from private.estadias e where e.anulada_en is null and e.salio_en is null
         and (e.llegada_real is not null or exists(select 1 from private.checkins c where c.estadia_id=e.id))
         and upper(private.habitacion_normal(e.habitacion))=h.habitacion_key;
        if v_activas=1 then
          v_estado:='ocupada';
        else
          select e.id,e.salio_en into v_salida from private.estadias e where e.anulada_en is null and e.salio_en is not null
            and upper(private.habitacion_normal(e.habitacion))=h.habitacion_key order by e.salio_en desc,e.id desc limit 1;
          if found then
            if exists(select 1 from private.habitaciones_limpiezas l where l.estadia_id=v_salida.id and l.habitacion_id=h.id
               and l.salida_verificada_en=v_salida.salio_en and l.limpiada_en>=v_salida.salio_en) then v_estado:='lista';
            elsif v_salida.salio_en>=cfg.inspeccion_inicial_desde then v_estado:='falta_limpiar';
            -- Una salida histórica anterior al corte no demuestra que hoy siga sucia; preserva estado/Por verificar.
            end if;
          -- If there is no booking/check-out evidence, preserve the prepared/manual state (especially Por verificar).
          end if;
        end if;
      end if;
      if v_estado is distinct from h.estado_operativo then
        update private.habitaciones_fisicas set estado_operativo=v_estado,estado_desde=now(),estado_por='Sistema',
          actualizado=now(),actualizado_por=quien where id=h.id;
        perform private.auditar('admin','inventario_estado_derivado',null,jsonb_build_object('por',quien,'habitacion',h.habitacion,'anterior',h.estado_operativo,'nuevo',v_estado));
      end if;
    end loop;
  end if;
  update private.inventario_config set habilitado=p_habilitado,
    padron_confirmado=coalesce(p_padron_confirmado,false),reservas_revisadas=coalesce(p_reservas_revisadas,false),
    cobertura_desde=p_cobertura_desde,cobertura_hasta_exclusiva=p_cobertura_hasta_exclusiva,
    actualizado_en=now(),actualizado_por=quien where id=1;
  perform private.auditar('admin','inventario_config_guardar',null,jsonb_build_object('habilitado',p_habilitado,
    'padron_confirmado',coalesce(p_padron_confirmado,false),'reservas_revisadas',coalesce(p_reservas_revisadas,false),
    'cobertura_desde',p_cobertura_desde,'cobertura_hasta_exclusiva',p_cobertura_hasta_exclusiva,
    'por_verificar_revisado',coalesce(p_por_verificar_revisado,false),'estados_derivados',p_habilitado));
  return json_build_object('ok',true,'habilitado',p_habilitado);
end; $$;
revoke all on function public.admin_inventario_config_guardar(text,boolean,boolean,boolean,date,date,boolean) from public;
grant execute on function public.admin_inventario_config_guardar(text,boolean,boolean,boolean,date,date,boolean) to anon,authenticated;

create or replace function private.inventario_registrar_limpieza()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_anterior text; v_bloquea boolean; v_siguiente text; v_aplica boolean; v_actor text; v_rol text;
begin
  v_actor:=coalesce(nullif(current_setting('app.inventario_actor',true),''),new.limpiada_por);
  v_rol:=case when current_setting('app.inventario_rol',true) in ('admin','recepcion') then current_setting('app.inventario_rol',true) else 'sistema' end;
  select estado_operativo into v_anterior from private.habitaciones_fisicas where id=new.habitacion_id for update;
  select not exists(select 1 from private.estadias e where e.id<>new.estadia_id and e.anulada_en is null
    and upper(private.habitacion_normal(e.habitacion))=(select habitacion_key from private.habitaciones_fisicas where id=new.habitacion_id)
    and ((e.salio_en is null and (e.llegada_real is not null or exists(select 1 from private.checkins_activos c where c.estadia_id=e.id))) or (e.salio_en,e.id)>(new.salida_verificada_en,new.estadia_id))) into v_aplica;
  select exists(select 1 from private.habitaciones_mantenimiento m where m.habitacion_id=new.habitacion_id
    and m.resuelto_en is null and m.bloquea_oferta and m.inicia<=new.limpiada_en and (m.termina is null or new.limpiada_en<m.termina)
    ) into v_bloquea;
  v_siguiente:=case when not v_aplica or v_anterior='fuera_servicio' then v_anterior when v_bloquea then 'fuera_servicio' else 'lista' end;
  if v_aplica and v_anterior is distinct from 'fuera_servicio' then update private.habitaciones_fisicas set estado_operativo=v_siguiente,estado_desde=new.limpiada_en,
    estado_por=v_actor,actualizado=now(),actualizado_por=v_actor where id=new.habitacion_id; end if;
  insert into private.habitaciones_eventos(habitacion_id,tipo,actor,rol,ocurrido_en,motivo,anterior,nuevo)
  values(new.habitacion_id,'limpieza',v_actor,v_rol,new.limpiada_en,
    case when v_aplica then 'Salida verificada; limpieza posterior' else 'Limpieza histórica; estado actual sin cambio' end,
    jsonb_build_object('estado',v_anterior),jsonb_build_object('estado',v_siguiente,'estadia',new.estadia_id));
  return new;
end; $$;


revoke all on function private.inventario_registrar_limpieza() from public,anon,authenticated;
create or replace function public.operaciones_habitaciones(p_clave text)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; a jsonb; cfg private.inventario_config;
begin
  a:=private.actor_operaciones(p_clave);
  r:=a->>'_auth_error';
  if r is not null then return json_build_object('ok',false,'error',r); end if;
  if coalesce(a->>'rol','') not in ('admin','recepcion') then return json_build_object('ok',false,'error','sin_permiso'); end if;
  select * into cfg from private.inventario_config where id=1;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  return json_build_object('ok',true,'habilitado',cfg.habilitado,'dueno',coalesce((a->>'dueno')::boolean,false),
    'habitaciones',(select coalesce(json_agg(json_build_object('id',h.id,'habitacion',h.habitacion,'estado',h.estado_operativo,
      'mantenimientos',(select coalesce(json_agg(json_build_object('id',m.id,'creado',m.creado,'inicia',m.inicia,'termina',m.termina,
       'gravedad',m.gravedad,'bloquea',m.bloquea_oferta,'detalle',m.detalle,'creado_por',m.creado_por,
       'resuelto_en',m.resuelto_en,'resuelto_por',m.resuelto_por,'resolucion',m.resolucion)
       order by (m.gravedad='grave') desc,m.creado desc),'[]'::json)
       from private.habitaciones_mantenimiento m where m.habitacion_id=h.id))), '[]'::json)
       from private.habitaciones_fisicas h),
    'limpiezas_pendientes',(select coalesce(json_agg(json_build_object('estadia_id',e.id,'habitacion',e.habitacion,'salida',e.salio_en)
       order by e.salio_en),'[]'::json)
       from private.estadias e join private.habitaciones_fisicas h
        on h.habitacion_key=upper(private.habitacion_normal(e.habitacion))
       where e.anulada_en is null and e.salio_en is not null
        and not exists(select 1 from private.estadias reciente
          where reciente.anulada_en is null and reciente.id<>e.id
          and upper(private.habitacion_normal(reciente.habitacion))=h.habitacion_key
          and ((reciente.salio_en,reciente.id)>(e.salio_en,e.id)
            or (reciente.salio_en is null and (reciente.llegada_real is not null or exists(select 1 from private.checkins_activos c where c.estadia_id=reciente.id)))))
        and not (h.estado_operativo='lista' and e.salio_en<cfg.inspeccion_inicial_desde and coalesce(h.estado_desde>e.salio_en,false)
          and (h.estado_origen is not distinct from 'inspeccion_inicial' or exists(select 1 from private.habitaciones_eventos he where he.habitacion_id=h.id and he.tipo='estado' and he.rol='admin' and he.nuevo->>'estado'='lista' and he.ocurrido_en>=cfg.inspeccion_inicial_desde and he.ocurrido_en>e.salio_en)))
        and not exists(select 1 from private.habitaciones_limpiezas l where l.estadia_id=e.id and l.habitacion_id=h.id and l.salida_verificada_en=e.salio_en and l.limpiada_en>=e.salio_en)),
    'prioridades',(select coalesce(json_agg(json_build_object('habitacion',e.habitacion,'salida_registrada',e.salio_en is not null,
      'llegada',a.fecha_ingreso,'hora_llegada',null)), '[]'::json)
      from private.estadias e join private.reservas_anotadas a on a.habitacion=e.habitacion
      where e.anulada_en is null and private.estadia_salida(e.id)=(now() at time zone 'America/Argentina/Buenos_Aires')::date
       and a.cancelada_en is null and a.estadia_id is null
       and a.fecha_ingreso=(now() at time zone 'America/Argentina/Buenos_Aires')::date));
end;
$$;
revoke all on function public.operaciones_habitaciones(text) from public;
grant execute on function public.operaciones_habitaciones(text) to anon,authenticated;


create or replace function private.inventario_sincronizar_estadia()
returns trigger language plpgsql security definer set search_path = '' as $$
declare cfg private.inventario_config; v_room private.habitaciones_fisicas; v_actor text;
begin
  select * into cfg from private.inventario_config where id=1;
  if not found or not cfg.habilitado then return new; end if;
  if tg_op='INSERT' and new.salio_en is null and new.anulada_en is null then
    if new.llegada_real is null and not exists(select 1 from private.checkins_activos c where c.estadia_id=new.id) then return new; end if;
  end if;
  if tg_op='UPDATE' and old.salio_en is null and new.salio_en is null and new.llegada_real is null
     and not exists(select 1 from private.checkins_activos c where c.estadia_id=new.id) then return new; end if;
  v_actor:=coalesce(nullif(btrim(case when tg_op='UPDATE' and new.salio_en is distinct from old.salio_en then new.salio_por else new.cargado_por end),''),'sistema');
  perform private.habitacion_bloquear(new.habitacion);
  select * into v_room from private.habitaciones_fisicas where habitacion_key=upper(private.habitacion_normal(new.habitacion)) for update;
  if not found then raise exception using errcode='P0001',message='inventario_habitacion_desconocida'; end if;
  if tg_op='UPDATE' and old.salio_en is null and new.salio_en is not null and new.anulada_en is null then
    if v_room.estado_operativo='fuera_servicio' and v_room.estado_origen='bloqueo_dueno' then return new; end if;
    if exists(select 1 from private.habitaciones_mantenimiento m where m.habitacion_id=v_room.id and m.resuelto_en is null and m.bloquea_oferta and m.inicia<=now()) then
      perform set_config('app.inventario_estado_origen','mantenimiento_auto',true);
      update private.habitaciones_fisicas set estado_operativo='fuera_servicio',estado_origen='mantenimiento_auto',estado_desde=now(),estado_por=v_actor,actualizado=now(),actualizado_por=v_actor where id=v_room.id;
      return new;
    end if;
    if v_room.estado_operativo='fuera_servicio' then return new; end if;
    perform set_config('app.inventario_estado_origen','checkout_real',true);
    update private.habitaciones_fisicas set estado_operativo='falta_limpiar',estado_origen='checkout_real',estado_desde=new.salio_en,estado_por=v_actor,actualizado=now(),actualizado_por=v_actor where id=v_room.id;
  elsif new.anulada_en is null and new.salio_en is null and (new.llegada_real is not null or exists(select 1 from private.checkins_activos c where c.estadia_id=new.id)) then
    if exists(select 1 from private.habitaciones_mantenimiento m where m.habitacion_id=v_room.id and m.resuelto_en is null and m.bloquea_oferta and m.inicia<=now()) then
      raise exception using errcode='P0001',message='inventario_mantenimiento_abierto';
    end if;
    if v_room.estado_operativo='fuera_servicio' then raise exception using errcode='P0001',message='inventario_fuera_servicio'; end if;
    perform set_config('app.inventario_estado_origen','checkin_real',true);
    update private.habitaciones_fisicas set estado_operativo='ocupada',estado_origen='checkin_real',estado_desde=now(),estado_por=v_actor,actualizado=now(),actualizado_por=v_actor where id=v_room.id;
  end if;
  return new;
end;
$$;
revoke all on function private.inventario_sincronizar_estadia() from public,anon,authenticated;

create or replace function private.inventario_mantenimiento_estado()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_room_id bigint; v_actor text; v_rol text;
begin
  v_room_id:=new.habitacion_id;
  v_actor:=coalesce(nullif(current_setting('app.inventario_actor',true),''),case when tg_op='INSERT' then new.creado_por else new.resuelto_por end,'sistema');
  v_rol:=case when current_setting('app.inventario_rol',true) in ('admin','recepcion') then current_setting('app.inventario_rol',true) else 'sistema' end;
  if tg_op='INSERT' and new.origen is null then
    update private.habitaciones_mantenimiento set origen='captura_operativa' where id=new.id;
    new.origen:='captura_operativa';
  end if;
  if tg_op='INSERT' and new.bloquea_oferta and new.inicia<=now() then
    perform set_config('app.inventario_estado_origen','mantenimiento_auto',true);
    update private.habitaciones_fisicas set estado_operativo='fuera_servicio',estado_origen='mantenimiento_auto',estado_desde=now(),estado_por=v_actor,actualizado=now(),actualizado_por=v_actor where id=v_room_id and not (estado_operativo='fuera_servicio' and estado_origen is not distinct from 'bloqueo_dueno');
  end if;
  if tg_op='INSERT' then
    insert into private.habitaciones_eventos(habitacion_id,tipo,actor,rol,ocurrido_en,motivo,anterior,nuevo)
    values(v_room_id,'mantenimiento',v_actor,v_rol,new.creado,new.detalle,jsonb_build_object('estado','sin_cambio'),
      jsonb_build_object('bloquea',new.bloquea_oferta,'inicia',new.inicia,'termina',new.termina,'gravedad',new.gravedad,'id',new.id,'origen',coalesce(new.origen,'captura_operativa')));
  elsif tg_op='UPDATE' and old.resuelto_en is null and new.resuelto_en is not null and old.bloquea_oferta then
    if old.inicia<=now() then
      if exists(select 1 from private.habitaciones_mantenimiento m where m.habitacion_id=v_room_id and m.id<>new.id and m.resuelto_en is null and m.bloquea_oferta and m.inicia<=now()) then
        perform set_config('app.inventario_estado_origen','mantenimiento_auto',true);
        update private.habitaciones_fisicas set estado_operativo='fuera_servicio',estado_origen='mantenimiento_auto',estado_desde=now(),estado_por=v_actor,actualizado=now(),actualizado_por=v_actor where id=v_room_id and not (estado_operativo='fuera_servicio' and estado_origen is not distinct from 'bloqueo_dueno');
      else
        perform set_config('app.inventario_estado_origen','mantenimiento_resuelto',true);
        update private.habitaciones_fisicas set estado_operativo='falta_limpiar',estado_origen='mantenimiento_resuelto',estado_desde=now(),estado_por=v_actor,actualizado=now(),actualizado_por=v_actor where id=v_room_id and not (estado_operativo='fuera_servicio' and estado_origen is not distinct from 'bloqueo_dueno');
      end if;
    end if;
    insert into private.habitaciones_eventos(habitacion_id,tipo,actor,rol,ocurrido_en,motivo,anterior,nuevo)
    values(v_room_id,'mantenimiento',v_actor,v_rol,new.resuelto_en,coalesce(new.resolucion,new.detalle),jsonb_build_object('bloqueo','abierto'),jsonb_build_object('bloqueo','resuelto','id',new.id,'origen',coalesce(new.origen,'captura_operativa')));
  end if;
  return new;
end;
$$;
revoke all on function private.inventario_mantenimiento_estado() from public,anon,authenticated;

create or replace function public.admin_inventario_ocupadas_inicial_aplicar(p_clave text,p_motivo text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  auth text;
  actor jsonb;
  cfg private.inventario_config;
  preview json;
  v_alias text;
  candidato record;
  activa record;
  hab private.habitaciones_fisicas;
  ids_activas bigint[];
  aplicadas int := 0;
  omitidas_estado int := 0;
  omitidas_revision int := 0;
  habitaciones jsonb := '[]'::jsonb;
  motivo text;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce((actor->>'dueno')::boolean,false) is not true then
    return json_build_object('ok',false,'error','sin_permiso');
  end if;
  motivo:=btrim(coalesce(p_motivo,''));
  if length(motivo) not between 5 and 300 or motivo ~ '[[:cntrl:]]' then
    return json_build_object('ok',false,'error','motivo_obligatorio');
  end if;
  v_alias:=coalesce(nullif(actor->>'alias',''),'Dueño');

  -- Serializa este paso con la activación: inicializar ocupaciones solo ocurre apagado.
  select * into cfg from private.inventario_config where id=1 for update;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  if cfg.habilitado then return json_build_object('ok',false,'error','inventario_activo'); end if;

  -- Reutiliza la clasificación existente; nunca empareja por huésped ni por fecha prevista.
  begin
    lock table private.estadias, private.checkins, private.reservas_anotadas,
      private.estadia_extensiones, private.habitaciones_limpiezas,
      private.habitaciones_mantenimiento, private.habitaciones_fisicas
      in exclusive mode nowait;
  exception when lock_not_available then
    return json_build_object('ok',false,'error','inventario_reintentar_actividad');
  end;
  preview:=public.admin_inventario_reconciliar(p_clave);
  if coalesce((preview->>'ok')::boolean,false) is not true then return preview; end if;

  for candidato in
    select h.id,h.habitacion
    from private.habitaciones_fisicas h
    where exists (
      select 1
      from json_array_elements(coalesce(preview->'habitaciones','[]'::json)) as item(value)
      where (item.value->>'id')::bigint=h.id
        and item.value->>'estado_derivado'='ocupada'
        and coalesce((item.value->>'estadias_activas')::int,0)=1
    )
    order by h.habitacion_key
  loop
    -- Same room lock used by check-in/out and movement code; then re-check current evidence.
    perform private.habitacion_bloquear(candidato.habitacion);
    select * into hab from private.habitaciones_fisicas where id=candidato.id for update;
    if not found or hab.estado_operativo<>'por_verificar' then
      omitidas_estado:=omitidas_estado+1;
      continue;
    end if;

    ids_activas:=array[]::bigint[];
    for activa in
      select e.id
      from private.estadias e
      where e.anulada_en is null
        and e.salio_en is null
        and upper(private.habitacion_normal(e.habitacion))=hab.habitacion_key
        and (e.llegada_real is not null or exists(
          select 1 from private.checkins c where c.estadia_id=e.id
        ))
      order by e.id
    loop
      ids_activas:=array_append(ids_activas,activa.id);
    end loop;

    if coalesce(array_length(ids_activas,1),0)<>1 then
      -- Conflicts and evidence that changed after the preview remain Por verificar.
      omitidas_revision:=omitidas_revision+1;
      continue;
    end if;

    perform set_config('app.inventario_actor',v_alias,true);
    perform set_config('app.inventario_rol','admin',true);
    perform set_config('app.inventario_motivo',motivo,true);
    update private.habitaciones_fisicas
      set estado_operativo='ocupada',
          estado_origen='reconciliacion_inicial',
          estado_desde=now(),
          estado_por=v_alias,
          actualizado=now(),
          actualizado_por=v_alias
      where id=hab.id and estado_operativo='por_verificar';
    if found then
      aplicadas:=aplicadas+1;
      habitaciones:=habitaciones||jsonb_build_array(jsonb_build_object(
        'id',hab.id,'habitacion',hab.habitacion,'estadia_id',ids_activas[1]
      ));
      perform private.auditar('admin','inventario_ocupadas_inicial_aplicar',null,
        jsonb_build_object('habitacion_id',hab.id,'habitacion',hab.habitacion,
          'estadia_id',ids_activas[1],'estado_anterior','por_verificar',
          'estado_nuevo','ocupada','motivo',motivo));
    else
      omitidas_estado:=omitidas_estado+1;
    end if;
  end loop;

  return json_build_object('ok',true,'habilitado',false,'aplicadas',aplicadas,
    'omitidas_estado',omitidas_estado,'omitidas_revision',omitidas_revision,
    'habitaciones',habitaciones);
end;
$$;
revoke all on function public.admin_inventario_ocupadas_inicial_aplicar(text,text) from public;
grant execute on function public.admin_inventario_ocupadas_inicial_aplicar(text,text) to anon,authenticated;
comment on function public.admin_inventario_ocupadas_inicial_aplicar(text,text) is
  'Owner-only initialization while inventory is off. Applies only exact, unique check-in-without-checkout evidence; never edits stays or enables inventory.';

commit;
