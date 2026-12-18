-- Fail closed for same-day arrivals, unresolved severe maintenance, and pre-cutoff checkouts.
-- Additive function replacements only; no operational rows are rewritten.
begin;

create or replace function private.inventario_validar_intervalo(
  p_habitacion text, p_desde date, p_hasta date,
  p_excluir_estadia bigint default null, p_excluir_anotada bigint default null,
  p_permitir_ocupada boolean default false, p_reserva_futura boolean default false
) returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  cfg private.inventario_config; h private.habitaciones_fisicas;
  v_key text := upper(private.habitacion_normal(p_habitacion));
  v_desde timestamptz; v_hasta timestamptz; v_otro_desde timestamptz; v_otro_hasta timestamptz;
  o record; ultimo record;
begin
  select * into cfg from private.inventario_config where id=1;
  if not found or not cfg.habilitado then return 'inventario_apagado'; end if;
  if v_key is null or not private.habitacion_ok(p_habitacion) then return 'habitacion_invalida'; end if;
  if p_desde is null or p_hasta is null or p_hasta<=p_desde then return 'intervalo_invalido'; end if;
  if cfg.cobertura_desde is null or cfg.cobertura_hasta_exclusiva is null or p_desde<cfg.cobertura_desde or p_hasta>cfg.cobertura_hasta_exclusiva then return 'cobertura_desconocida'; end if;
  perform private.habitacion_bloquear(v_key);
  select * into h from private.habitaciones_fisicas where habitacion_key=v_key;
  if not found then return 'habitacion_desconocida'; end if;
  if h.estado_operativo='por_verificar' then return 'estado_desconocido'; end if;
  if h.estado_operativo='fuera_servicio' and not (
    p_reserva_futura and h.estado_origen='mantenimiento_auto' and exists (
      select 1 from private.habitaciones_mantenimiento m where m.habitacion_id=h.id and m.resuelto_en is null
        and m.bloquea_oferta and m.origen='captura_operativa' and m.termina is not null
    ) and not exists (
      select 1 from private.habitaciones_mantenimiento m where m.habitacion_id=h.id and m.resuelto_en is null
        and m.bloquea_oferta and (m.origen is distinct from 'captura_operativa' or m.termina is null)
    )
  ) then return 'fuera_servicio'; end if;
  if not p_reserva_futura then
    if h.estado_operativo='falta_limpiar' then return 'limpieza_pendiente'; end if;
    if h.estado_operativo='ocupada' and not p_permitir_ocupada then return 'habitacion_ocupada'; end if;
    if h.estado_operativo not in ('lista','ocupada') then return 'estado_no_disponible'; end if;
  elsif h.estado_operativo not in ('lista','ocupada','falta_limpiar','fuera_servicio') then
    return 'estado_no_disponible';
  end if;

  v_desde:=(p_desde+time '14:00') at time zone 'America/Argentina/Buenos_Aires';
  v_hasta:=(p_hasta+time '10:00') at time zone 'America/Argentina/Buenos_Aires';
  -- A past end date is not evidence that a severe issue was resolved. A future booking may
  -- still be planned beyond its finite interval; actual delivery remains blocked below.
  if not p_reserva_futura and exists(select 1 from private.habitaciones_mantenimiento m where m.habitacion_id=h.id
    and m.resuelto_en is null and m.bloquea_oferta and m.inicia<=now()) then return 'mantenimiento'; end if;
  if exists(select 1 from private.habitaciones_mantenimiento m where m.habitacion_id=h.id and m.resuelto_en is null
    and m.bloquea_oferta and m.inicia<v_hasta and coalesce(m.termina,'infinity'::timestamptz)>v_desde)
    then return 'mantenimiento'; end if;

  select e.id,e.salio_en into ultimo from private.estadias e where e.anulada_en is null and e.salio_en is not null
    and upper(private.habitacion_normal(e.habitacion))=v_key order by e.salio_en desc,e.id desc limit 1;
  if not p_reserva_futura and found and not exists(select 1 from private.habitaciones_limpiezas l where l.estadia_id=ultimo.id and l.salida_verificada_en=ultimo.salio_en and l.limpiada_en>=ultimo.salio_en)
    and not (cfg.inspeccion_inicial_desde is not null and ultimo.salio_en<cfg.inspeccion_inicial_desde
      and h.estado_operativo='lista' and h.estado_desde>ultimo.salio_en
      and (h.estado_origen='inspeccion_inicial' or exists(select 1 from private.habitaciones_eventos he where he.habitacion_id=h.id
        and he.tipo='estado' and he.rol='admin' and he.nuevo->>'estado'='lista'
        and he.ocurrido_en>=cfg.inspeccion_inicial_desde and he.ocurrido_en>ultimo.salio_en)))
    then return 'limpieza_pendiente'; end if;
  for o in select e.id,e.salio_en,coalesce(e.noche_operativa,a.fecha_ingreso,(e.llegada_real at time zone 'America/Argentina/Buenos_Aires')::date) llegada,private.estadia_salida(e.id) salida
    from private.estadias e left join private.reservas_anotadas a on a.estadia_id=e.id
    where e.id is distinct from p_excluir_estadia and e.anulada_en is null
      and not (p_reserva_futura and nullif(current_setting('app.inventario_checkout_stage',true),'') ~ '^[0-9]+$'
        and e.id=nullif(current_setting('app.inventario_checkout_stage',true),'')::bigint and e.salio_en is not null
        and (e.salio_en at time zone 'America/Argentina/Buenos_Aires')::date=p_desde)
      and upper(private.habitacion_normal(e.habitacion))=v_key loop
    if o.llegada is null or (o.salida is null and o.salio_en is null) then return 'fecha_desconocida'; end if;
    v_otro_desde:=(o.llegada+time '14:00') at time zone 'America/Argentina/Buenos_Aires';
    v_otro_hasta:=case when o.salio_en is not null then o.salio_en else (o.salida+time '10:00') at time zone 'America/Argentina/Buenos_Aires' end;
    if v_otro_desde<v_hasta and v_desde<v_otro_hasta then return 'reserva_conflicto'; end if;
  end loop;
  for o in select a.id,a.fecha_ingreso,a.noches from private.reservas_anotadas a where a.id is distinct from p_excluir_anotada and a.cancelada_en is null and a.estadia_id is null and upper(private.habitacion_normal(a.habitacion))=v_key loop
    if o.fecha_ingreso is null or o.noches is null or o.noches<=0 then return 'fecha_desconocida'; end if;
    v_otro_desde:=(o.fecha_ingreso+time '14:00') at time zone 'America/Argentina/Buenos_Aires';
    v_otro_hasta:=(o.fecha_ingreso+o.noches+time '10:00') at time zone 'America/Argentina/Buenos_Aires';
    if v_otro_desde<v_hasta and v_desde<v_otro_hasta then return 'reserva_conflicto'; end if;
  end loop;
  return 'ok';
end;
$$;
revoke all on function private.inventario_validar_intervalo(text,date,date,bigint,bigint,boolean,boolean) from public,anon,authenticated;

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

create or replace function private.inventario_sincronizar_checkin()
returns trigger language plpgsql security definer set search_path = '' as $$
declare cfg private.inventario_config; e private.estadias; h private.habitaciones_fisicas; actor text;
begin
  select * into cfg from private.inventario_config where id=1;
  if not found or not cfg.habilitado then return coalesce(new,old); end if;
  select * into e from private.estadias where id=coalesce(new.estadia_id,old.estadia_id);
  if not found or e.anulada_en is not null or e.salio_en is not null then return coalesce(new,old); end if;
  if e.llegada_real is null and not exists(select 1 from private.checkins_activos c where c.estadia_id=e.id) then return coalesce(new,old); end if;
  perform private.habitacion_bloquear(e.habitacion);
  select * into h from private.habitaciones_fisicas where habitacion_key=upper(private.habitacion_normal(e.habitacion)) for update;
  if not found then raise exception using errcode='P0001',message='inventario_habitacion_desconocida'; end if;
  if exists(select 1 from private.habitaciones_mantenimiento m where m.habitacion_id=h.id and m.resuelto_en is null and m.bloquea_oferta and m.inicia<=now()) then
    raise exception using errcode='P0001',message='inventario_mantenimiento_abierto';
  end if;
  if h.estado_operativo='fuera_servicio' then raise exception using errcode='P0001',message='inventario_fuera_servicio'; end if;
  actor:=coalesce(nullif(current_setting('app.inventario_actor',true),''),nullif(e.cargado_por,''),'sistema');
  perform set_config('app.inventario_estado_origen','checkin_real',true);
  update private.habitaciones_fisicas set estado_operativo='ocupada',estado_origen='checkin_real',estado_desde=coalesce(e.llegada_real,now()),estado_por=actor,actualizado=now(),actualizado_por=actor where id=h.id;
  return coalesce(new,old);
end;
$$;
revoke all on function private.inventario_sincronizar_checkin() from public,anon,authenticated;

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
    update private.habitaciones_fisicas set estado_operativo='fuera_servicio',estado_origen='mantenimiento_auto',estado_desde=now(),estado_por=v_actor,actualizado=now(),actualizado_por=v_actor where id=v_room_id;
  end if;
  if tg_op='INSERT' then
    insert into private.habitaciones_eventos(habitacion_id,tipo,actor,rol,ocurrido_en,motivo,anterior,nuevo)
    values(v_room_id,'mantenimiento',v_actor,v_rol,new.creado,new.detalle,jsonb_build_object('estado','sin_cambio'),
      jsonb_build_object('bloquea',new.bloquea_oferta,'inicia',new.inicia,'termina',new.termina,'gravedad',new.gravedad,'id',new.id,'origen',coalesce(new.origen,'captura_operativa')));
  elsif tg_op='UPDATE' and old.resuelto_en is null and new.resuelto_en is not null and old.bloquea_oferta then
    if old.inicia<=now() then
      if exists(select 1 from private.habitaciones_mantenimiento m where m.habitacion_id=v_room_id and m.id<>new.id and m.resuelto_en is null and m.bloquea_oferta and m.inicia<=now()) then
        perform set_config('app.inventario_estado_origen','mantenimiento_auto',true);
        update private.habitaciones_fisicas set estado_operativo='fuera_servicio',estado_origen='mantenimiento_auto',estado_desde=now(),estado_por=v_actor,actualizado=now(),actualizado_por=v_actor where id=v_room_id;
      else
        perform set_config('app.inventario_estado_origen','mantenimiento_resuelto',true);
        update private.habitaciones_fisicas set estado_operativo='falta_limpiar',estado_origen='mantenimiento_resuelto',estado_desde=now(),estado_por=v_actor,actualizado=now(),actualizado_por=v_actor where id=v_room_id;
      end if;
    end if;
    insert into private.habitaciones_eventos(habitacion_id,tipo,actor,rol,ocurrido_en,motivo,anterior,nuevo)
    values(v_room_id,'mantenimiento',v_actor,v_rol,new.resuelto_en,coalesce(new.resolucion,new.detalle),jsonb_build_object('bloqueo','abierto'),jsonb_build_object('bloqueo','resuelto','id',new.id,'origen',coalesce(new.origen,'captura_operativa')));
  end if;
  return new;
end;
$$;
revoke all on function private.inventario_mantenimiento_estado() from public,anon,authenticated;

create or replace function public.admin_inventario_habitacion_estado(p_clave text,p_id bigint,p_estado text,p_motivo text)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; v_actor jsonb; v_alias text; cfg private.inventario_config; h private.habitaciones_fisicas; v_ultima_salida timestamptz;
begin
  r:=private.comprobar_clave(p_clave);
  if r<>'ok' then return json_build_object('ok',false,'error',r); end if;
  v_actor:=private.actor(p_clave);
  if coalesce((v_actor->>'dueno')::boolean,false) is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  v_alias:=coalesce(nullif(v_actor->>'alias',''),'Dueño');
  if p_estado is null or p_estado not in ('por_verificar','lista','ocupada','falta_limpiar','fuera_servicio') then return json_build_object('ok',false,'error','estado_invalido'); end if;
  if p_motivo is null or length(btrim(p_motivo)) not between 5 and 300 or p_motivo ~ '[[:cntrl:]]' then return json_build_object('ok',false,'error','motivo_obligatorio'); end if;
  select * into cfg from private.inventario_config where id=1;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  if cfg.habilitado and p_estado='por_verificar' then return json_build_object('ok',false,'error','inventario_activo_requiere_estado'); end if;
  select * into h from private.habitaciones_fisicas where id=p_id for update;
  if not found then return json_build_object('ok',false,'error','habitacion_no_existe'); end if;
  select e.salio_en into v_ultima_salida from private.estadias e where e.anulada_en is null and e.salio_en is not null
    and upper(private.habitacion_normal(e.habitacion))=h.habitacion_key order by e.salio_en desc,e.id desc limit 1;
  perform set_config('app.inventario_actor',v_alias,true);
  perform set_config('app.inventario_rol','admin',true);
  perform set_config('app.inventario_motivo',btrim(p_motivo),true);
  update private.habitaciones_fisicas set estado_operativo=p_estado,
    estado_origen=case when p_estado='lista' and cfg.inspeccion_inicial_desde is not null and v_ultima_salida<cfg.inspeccion_inicial_desde then 'inspeccion_inicial' else null end,
    estado_desde=case when p_estado='por_verificar' then null else now() end,
    estado_por=case when p_estado='por_verificar' then null else v_alias end,
    actualizado=now(),actualizado_por=v_alias where id=p_id;
  perform private.auditar('admin','inventario_habitacion_estado',null,jsonb_build_object('habitacion_id',p_id,'habitacion',h.habitacion,
    'anterior',h.estado_operativo,'nuevo',p_estado,'motivo',btrim(p_motivo),'por',v_alias));
  return json_build_object('ok',true,'id',p_id,'estado',p_estado,
    'inspeccion_inicial',p_estado='lista' and cfg.inspeccion_inicial_desde is not null and v_ultima_salida<cfg.inspeccion_inicial_desde);
end;
$$;
revoke all on function public.admin_inventario_habitacion_estado(text,bigint,text,text) from public;
grant execute on function public.admin_inventario_habitacion_estado(text,bigint,text,text) to anon,authenticated;

commit;
