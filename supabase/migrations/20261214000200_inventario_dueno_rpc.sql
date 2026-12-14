-- RPC owner-only para preparar el padrón físico. No habilita disponibilidad ni altera reservas.
begin;

create or replace function private.inventario_auditar_habitacion()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_actor text; v_tipo text; v_rol text; v_motivo text; v_anterior jsonb;
begin
  v_actor := coalesce(nullif(current_setting('app.inventario_actor',true),''),
    nullif(btrim(case when tg_op='INSERT' then new.creado_por else new.actualizado_por end),''),'sistema');
  v_rol := case when coalesce(nullif(current_setting('app.inventario_rol',true),''),'')='admin' then 'admin'
    when v_actor='sistema' then 'sistema' else 'admin' end;
  v_motivo := nullif(current_setting('app.inventario_motivo',true),'');
  if tg_op='INSERT' then
    v_tipo:='alta'; v_anterior:=null; v_motivo:=coalesce(v_motivo,'Alta en padrón');
  else
    if new.habitacion is not distinct from old.habitacion and new.estado_operativo is not distinct from old.estado_operativo then return new; end if;
    v_tipo:=case when new.estado_operativo is distinct from old.estado_operativo then 'estado' else 'padron' end;
    v_anterior:=jsonb_build_object('habitacion',old.habitacion,'estado',old.estado_operativo);
    v_motivo:=coalesce(v_motivo,case when v_tipo='padron' then 'Modificación del padrón' else 'Cambio de estado operativo' end);
  end if;
  insert into private.habitaciones_eventos(habitacion_id,tipo,actor,rol,ocurrido_en,motivo,anterior,nuevo)
    values(new.id,v_tipo,v_actor,v_rol,coalesce(new.actualizado,new.creado,now()),left(v_motivo,300),v_anterior,
      jsonb_build_object('habitacion',new.habitacion,'estado',new.estado_operativo));
  return new;
end;
$$;
revoke all on function private.inventario_auditar_habitacion() from public, anon, authenticated;

create or replace function public.admin_inventario_habitaciones(p_clave text)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; v_actor jsonb; cfg private.inventario_config;
begin
  r:=private.comprobar_clave(p_clave);
  if r<>'ok' then return json_build_object('ok',false,'error',r); end if;
  v_actor:=private.actor(p_clave);
  if coalesce((v_actor->>'dueno')::boolean,false) is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  select * into cfg from private.inventario_config where id=1;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  return json_build_object('ok',true,'habilitado',cfg.habilitado,'padron_confirmado',cfg.padron_confirmado,
    'reservas_revisadas',cfg.reservas_revisadas,'cobertura_desde',cfg.cobertura_desde,
    'cobertura_hasta_exclusiva',cfg.cobertura_hasta_exclusiva,
    'habitaciones',(select coalesce(json_agg(json_build_object('id',h.id,'habitacion',h.habitacion,
      'estado',h.estado_operativo,'estado_desde',h.estado_desde,'estado_por',h.estado_por) order by h.habitacion_key),'[]'::json)
      from private.habitaciones_fisicas h));
end;
$$;
revoke all on function public.admin_inventario_habitaciones(text) from public;
grant execute on function public.admin_inventario_habitaciones(text) to anon,authenticated;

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
  if p_estado is null or p_estado not in ('por_verificar','lista','ocupada','falta_limpiar','fuera_servicio') then return json_build_object('ok',false,'error','estado_invalido'); end if;
  if p_estado<>'por_verificar' and (p_motivo is null or length(btrim(p_motivo)) not between 5 and 300 or p_motivo ~ '[[:cntrl:]]') then
    return json_build_object('ok',false,'error','motivo_obligatorio');
  end if;
  if cfg.habilitado and p_estado='por_verificar' then return json_build_object('ok',false,'error','inventario_activo_requiere_estado'); end if;
  if exists(select 1 from private.habitaciones_fisicas where habitacion_key=upper(v_num)) then
    return json_build_object('ok',false,'error','habitacion_duplicada');
  end if;
  perform set_config('app.inventario_actor',v_alias,true);
  perform set_config('app.inventario_rol','admin',true);
  perform set_config('app.inventario_motivo',coalesce(nullif(btrim(p_motivo),''),'Alta preliminar en padrón'),true);
  insert into private.habitaciones_fisicas(habitacion,estado_operativo,estado_desde,estado_por,creado_por,actualizado_por)
    values(v_num,p_estado,case when p_estado='por_verificar' then null else now() end,
      case when p_estado='por_verificar' then null else v_alias end,v_alias,v_alias)
    on conflict (habitacion_key) do nothing returning id into v_id;
  if v_id is null then return json_build_object('ok',false,'error','habitacion_duplicada'); end if;
  perform private.auditar('admin','inventario_habitacion_guardar',null,jsonb_build_object('habitacion_id',v_id,'habitacion',v_num,
    'estado',p_estado,'motivo',coalesce(nullif(btrim(p_motivo),''),'Alta preliminar en padrón'),'por',v_alias));
  return json_build_object('ok',true,'id',v_id,'habitacion',v_num,'estado',p_estado);
end;
$$;
revoke all on function public.admin_inventario_habitacion_guardar(text,text,text,text) from public;
grant execute on function public.admin_inventario_habitacion_guardar(text,text,text,text) to anon,authenticated;

create or replace function public.admin_inventario_habitacion_estado(p_clave text,p_id bigint,p_estado text,p_motivo text)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; v_actor jsonb; v_alias text; cfg private.inventario_config; h private.habitaciones_fisicas;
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
  perform set_config('app.inventario_actor',v_alias,true);
  perform set_config('app.inventario_rol','admin',true);
  perform set_config('app.inventario_motivo',btrim(p_motivo),true);
  update private.habitaciones_fisicas set estado_operativo=p_estado,
    estado_desde=case when p_estado='por_verificar' then null else now() end,
    estado_por=case when p_estado='por_verificar' then null else v_alias end,
    actualizado=now(),actualizado_por=v_alias where id=p_id;
  perform private.auditar('admin','inventario_habitacion_estado',null,jsonb_build_object('habitacion_id',p_id,'habitacion',h.habitacion,
    'anterior',h.estado_operativo,'nuevo',p_estado,'motivo',btrim(p_motivo),'por',v_alias));
  return json_build_object('ok',true,'id',p_id,'estado',p_estado);
end;
$$;
revoke all on function public.admin_inventario_habitacion_estado(text,bigint,text,text) from public;
grant execute on function public.admin_inventario_habitacion_estado(text,bigint,text,text) to anon,authenticated;
commit;
