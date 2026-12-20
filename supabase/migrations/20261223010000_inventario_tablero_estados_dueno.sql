-- Owner-only room board: occupied is represented only by an existing check-in link.
-- A real checkout appears as cleaning even when the availability pilot is off.
begin;

create or replace function public.admin_inventario_tablero_estado_guardar(
  p_clave text,p_habitacion_id bigint,p_estado text,p_motivo text
) returns json language plpgsql security definer set search_path = '' as $$
declare
  auth text; actor jsonb; v_alias text; cfg private.inventario_config;
  h private.habitaciones_fisicas; ultima private.estadias; v_limpieza boolean;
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
  select * into cfg from private.inventario_config where id=1;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  select * into h from private.habitaciones_fisicas where id=p_habitacion_id for update;
  if not found then return json_build_object('ok',false,'error','habitacion_no_existe'); end if;
  perform private.habitacion_bloquear(h.habitacion_key);

  -- Serialize room-state confirmation against live check-in, checkout and cleaning writes.
  begin
    lock table private.estadias,private.checkins,private.habitaciones_fisicas,
      private.habitaciones_limpiezas,private.habitaciones_mantenimiento
      in share row exclusive mode nowait;
  exception when lock_not_available then
    return json_build_object('ok',false,'error','inventario_reintentar_actividad');
  end;
  select * into h from private.habitaciones_fisicas where id=p_habitacion_id for update;
  if not found then return json_build_object('ok',false,'error','habitacion_no_existe'); end if;

  if exists(select 1 from private.estadias e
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
    select * into ultima from private.estadias e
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

comment on function public.admin_inventario_tablero_estado_guardar(text,bigint,text,text) is
  'Owner-only room board state. Occupied requires linking an existing check-in. Confirming Libre after a real checkout records the cleaning for that exact checkout, even while the pilot is off.';
commit;
