-- Owner-only preparation step: derive current occupancy from exact room/check-in evidence.
-- Does not activate the pilot, infer checkout from dates, or edit reservations/payments.
begin;

-- Once the pilot is active, a newly added room may safely remain Por verificar.
-- Only updates that try to return an existing room to that state stay blocked.
create or replace function private.inventario_guardar_habitacion()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE'
     and exists (select 1 from private.inventario_config where id=1 and habilitado)
     and new.estado_operativo = 'por_verificar' then
    raise exception using errcode = 'P0001', message = 'inventario_padron_habilitado_requiere_verificar';
  end if;
  return new;
end;
$$;
revoke all on function private.inventario_guardar_habitacion() from public,anon,authenticated;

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
