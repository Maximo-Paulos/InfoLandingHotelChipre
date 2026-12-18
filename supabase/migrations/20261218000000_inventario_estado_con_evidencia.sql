-- Prevent manually inventing occupancy or a checkout-cleaning state.
-- Initial occupancy remains derived from check-in evidence; new rooms start unknown.
begin;

create or replace function public.admin_inventario_habitacion_guardar(p_clave text,p_habitacion text,p_estado text default 'por_verificar',p_motivo text default null)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; v_actor jsonb; v_alias text; v_num text; cfg private.inventario_config; v_id bigint;
begin
  r:=private.comprobar_clave(p_clave);
  if r<>'ok' then return json_build_object('ok',false,'error',r); end if;
  v_actor:=private.actor(p_clave);
  if coalesce((v_actor->>'dueno')::boolean,false) is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  v_num:=private.habitacion_normal(p_habitacion);
  v_alias:=coalesce(nullif(v_actor->>'alias',''),'Dueño');
  select * into cfg from private.inventario_config where id=1;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  if v_num is null or length(btrim(v_num)) not between 1 and 12 or not private.habitacion_ok(v_num) then
    return json_build_object('ok',false,'error','habitacion_invalida');
  end if;
  if p_estado is null or p_estado not in ('por_verificar','lista','ocupada','falta_limpiar','fuera_servicio') then
    return json_build_object('ok',false,'error','estado_invalido');
  end if;
  if p_estado<>'por_verificar' and (p_motivo is null or length(btrim(p_motivo)) not between 5 and 300 or p_motivo ~ '[[:cntrl:]]') then
    return json_build_object('ok',false,'error','motivo_obligatorio');
  end if;
  if p_estado<>'por_verificar' then
    return json_build_object('ok',false,'error','estado_derivado_requiere_evidencia');
  end if;
  if exists(select 1 from private.habitaciones_fisicas where habitacion_key=upper(v_num)) then
    return json_build_object('ok',false,'error','habitacion_duplicada');
  end if;
  perform set_config('app.inventario_actor',v_alias,true);
  perform set_config('app.inventario_rol','admin',true);
  perform set_config('app.inventario_motivo',coalesce(nullif(btrim(p_motivo),''),'Alta preliminar en padrón'),true);
  insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por,creado_por,actualizado_por)
    values(v_num,'por_verificar',null,null,v_alias,v_alias)
    on conflict (habitacion_key) do nothing returning id into v_id;
  if v_id is null then return json_build_object('ok',false,'error','habitacion_duplicada'); end if;
  perform private.auditar('admin','inventario_habitacion_guardar',null,jsonb_build_object('habitacion_id',v_id,'habitacion',v_num,
    'estado','por_verificar','motivo',coalesce(nullif(btrim(p_motivo),''),'Alta preliminar en padrón'),'por',v_alias));
  return json_build_object('ok',true,'id',v_id,'habitacion',v_num,'estado','por_verificar');
end;
$$;
revoke all on function public.admin_inventario_habitacion_guardar(text,text,text,text) from public;
grant execute on function public.admin_inventario_habitacion_guardar(text,text,text,text) to anon,authenticated;

create or replace function public.admin_inventario_habitacion_estado(p_clave text,p_id bigint,p_estado text,p_motivo text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  r text;
  v_actor jsonb;
  v_alias text;
  cfg private.inventario_config;
  h private.habitaciones_fisicas;
  v_ocupada boolean;
  v_ultima_estadia bigint;
  v_ultima_salida timestamptz;
  v_tiene_salida boolean := false;
  v_limpieza_verificada boolean := false;
  v_estado_origen text := null;
begin
  r:=private.comprobar_clave(p_clave);
  if r<>'ok' then return json_build_object('ok',false,'error',r); end if;
  v_actor:=private.actor(p_clave);
  if coalesce((v_actor->>'dueno')::boolean,false) is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  v_alias:=coalesce(nullif(v_actor->>'alias',''),'Dueño');
  if p_estado is null or p_estado not in ('por_verificar','lista','ocupada','falta_limpiar','fuera_servicio') then
    return json_build_object('ok',false,'error','estado_invalido');
  end if;
  if p_estado in ('ocupada','falta_limpiar') then
    return json_build_object('ok',false,'error','estado_derivado_requiere_evidencia');
  end if;
  if p_motivo is null or length(btrim(p_motivo)) not between 5 and 300 or p_motivo ~ '[[:cntrl:]]' then
    return json_build_object('ok',false,'error','motivo_obligatorio');
  end if;
  select * into cfg from private.inventario_config where id=1;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  if cfg.habilitado and p_estado='por_verificar' then return json_build_object('ok',false,'error','inventario_activo_requiere_estado'); end if;
  select * into h from private.habitaciones_fisicas where id=p_id for update;
  if not found then return json_build_object('ok',false,'error','habitacion_no_existe'); end if;

  if p_estado in ('lista','por_verificar') then
    select exists(
      select 1 from private.estadias e
      where e.anulada_en is null and e.salio_en is null
        and (e.llegada_real is not null or exists(select 1 from private.checkins c where c.estadia_id=e.id))
        and upper(private.habitacion_normal(e.habitacion))=h.habitacion_key
    ) into v_ocupada;
    if v_ocupada then return json_build_object('ok',false,'error','inventario_checkin_real_requiere_salida'); end if;

    select e.id,e.salio_en into v_ultima_estadia,v_ultima_salida
    from private.estadias e
    where e.anulada_en is null and e.salio_en is not null
      and upper(private.habitacion_normal(e.habitacion))=h.habitacion_key
    order by e.salio_en desc,e.id desc limit 1;
    v_tiene_salida:=found;
    if v_tiene_salida then
      select exists(
        select 1 from private.habitaciones_limpiezas l
        where l.estadia_id=v_ultima_estadia and l.habitacion_id=h.id
          and l.salida_verificada_en=v_ultima_salida and l.limpiada_en>=v_ultima_salida
      ) into v_limpieza_verificada;
      if (cfg.inspeccion_inicial_desde is null or v_ultima_salida>=cfg.inspeccion_inicial_desde)
         and not v_limpieza_verificada then
        return json_build_object('ok',false,'error','inventario_limpieza_pendiente');
      end if;
    end if;

    if p_estado='lista' and exists(
      select 1 from private.habitaciones_mantenimiento m
      where m.habitacion_id=h.id and m.resuelto_en is null and m.bloquea_oferta and m.inicia<=now()
    ) then
      return json_build_object('ok',false,'error','inventario_mantenimiento_abierto');
    end if;

    if p_estado='lista' and (not v_tiene_salida or cfg.inspeccion_inicial_desde is null or v_ultima_salida<cfg.inspeccion_inicial_desde) then
      v_estado_origen:='inspeccion_inicial';
    end if;
  end if;

  if p_estado='fuera_servicio' then v_estado_origen:='bloqueo_dueno'; end if;
  perform set_config('app.inventario_actor',v_alias,true);
  perform set_config('app.inventario_rol','admin',true);
  perform set_config('app.inventario_motivo',btrim(p_motivo),true);
  update private.habitaciones_fisicas set estado_operativo=p_estado,
    estado_origen=v_estado_origen,
    estado_desde=case when p_estado='por_verificar' then null else now() end,
    estado_por=case when p_estado='por_verificar' then null else v_alias end,
    actualizado=now(),actualizado_por=v_alias where id=p_id;
  perform private.auditar('admin','inventario_habitacion_estado',null,jsonb_build_object('habitacion_id',p_id,'habitacion',h.habitacion,
    'anterior',h.estado_operativo,'nuevo',p_estado,'motivo',btrim(p_motivo),'por',v_alias));
  return json_build_object('ok',true,'id',p_id,'estado',p_estado,
    'inspeccion_inicial',p_estado='lista' and v_estado_origen='inspeccion_inicial');
end;
$$;
revoke all on function public.admin_inventario_habitacion_estado(text,bigint,text,text) from public;
grant execute on function public.admin_inventario_habitacion_estado(text,bigint,text,text) to anon,authenticated;

commit;
