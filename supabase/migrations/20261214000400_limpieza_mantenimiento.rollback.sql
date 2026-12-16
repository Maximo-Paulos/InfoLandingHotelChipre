-- Desactiva la interfaz/RPC nuevas y restaura las funciones internas anteriores.
-- Conserva columnas solicitud_id/solicitud_hash e índices como metadatos inertes:
-- no se borra ningún registro de mantenimiento, limpieza ni auditoría.
begin;
drop function if exists public.admin_mantenimiento_previsualizar(text,bigint,int);
drop function if exists public.admin_habitacion_mantenimiento_resolver(text,bigint,text);
drop function if exists public.operacion_habitacion_mantenimiento_guardar(text,uuid,bigint,text,int,text);
drop function if exists public.operacion_habitacion_limpieza_confirmar(text,bigint,text);
drop function if exists public.operaciones_habitaciones(text);
drop function if exists private.actor_operaciones(text);
drop trigger if exists habitaciones_no_lista_con_bloqueo on private.habitaciones_fisicas;
drop function if exists private.inventario_no_lista_con_bloqueo();

create or replace function private.inventario_registrar_limpieza()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_anterior text; v_bloquea boolean; v_siguiente text; v_aplica boolean;
begin
  select estado_operativo into v_anterior from private.habitaciones_fisicas where id = new.habitacion_id for update;
  select not exists (select 1 from private.estadias e where e.id <> new.estadia_id
    and e.anulada_en is null and upper(private.habitacion_normal(e.habitacion)) =
      (select habitacion_key from private.habitaciones_fisicas where id=new.habitacion_id)
    and (e.salio_en is null or (e.salio_en,e.id) > (new.salida_verificada_en,new.estadia_id))) into v_aplica;
  select exists (select 1 from private.habitaciones_mantenimiento m where m.habitacion_id = new.habitacion_id
    and m.resuelto_en is null and m.bloquea_oferta and m.inicia <= new.limpiada_en) into v_bloquea;
  v_siguiente := case when not v_aplica then v_anterior when v_bloquea then 'fuera_servicio' else 'lista' end;
  if v_aplica then
    update private.habitaciones_fisicas set estado_operativo = v_siguiente, estado_desde = new.limpiada_en,
      estado_por = new.limpiada_por, actualizado = now(), actualizado_por = new.limpiada_por where id = new.habitacion_id;
  end if;
  insert into private.habitaciones_eventos (habitacion_id, tipo, actor, rol, ocurrido_en, motivo, anterior, nuevo)
    values (new.habitacion_id, 'limpieza', new.limpiada_por, 'limpieza', new.limpiada_en,
      case when v_aplica then 'Salida verificada; limpieza posterior' else 'Limpieza histórica; estado actual sin cambio' end,
      jsonb_build_object('estado', v_anterior), jsonb_build_object('estado', v_siguiente, 'estadia', new.estadia_id));
  return new;
end;
$$;
revoke all on function private.inventario_registrar_limpieza() from public, anon, authenticated;

create or replace function private.inventario_mantenimiento_estado()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_room_id bigint; v_actor text;
begin
  if tg_op = 'INSERT' then v_room_id:=new.habitacion_id; v_actor:=new.creado_por;
  else v_room_id:=new.habitacion_id; v_actor:=coalesce(new.resuelto_por,new.creado_por); end if;
  if tg_op='INSERT' and new.bloquea_oferta and new.inicia<=now() and (new.termina is null or now()<new.termina) then
    update private.habitaciones_fisicas set estado_operativo='fuera_servicio',estado_desde=now(),
      estado_por=v_actor,actualizado=now(),actualizado_por=v_actor where id=v_room_id;
  end if;
  if tg_op='INSERT' then
    insert into private.habitaciones_eventos(habitacion_id,tipo,actor,rol,ocurrido_en,motivo,anterior,nuevo)
      values(v_room_id,'mantenimiento',v_actor,'mantenimiento',new.creado,new.detalle,jsonb_build_object('estado','sin_cambio'),
        jsonb_build_object('bloquea',new.bloquea_oferta,'inicia',new.inicia,'termina',new.termina,'gravedad',new.gravedad,'id',new.id));
  elsif tg_op='UPDATE' and old.resuelto_en is null and new.resuelto_en is not null and old.bloquea_oferta then
    if old.inicia<=now() then
      if exists(select 1 from private.habitaciones_mantenimiento m where m.habitacion_id=v_room_id and m.id<>new.id
        and m.resuelto_en is null and m.bloquea_oferta and m.inicia<=now()) then
        update private.habitaciones_fisicas set estado_operativo='fuera_servicio',estado_desde=now(),estado_por=v_actor,
          actualizado=now(),actualizado_por=v_actor where id=v_room_id;
      else
        update private.habitaciones_fisicas set estado_operativo='falta_limpiar',estado_desde=now(),estado_por=v_actor,
          actualizado=now(),actualizado_por=v_actor where id=v_room_id;
      end if;
    end if;
    insert into private.habitaciones_eventos(habitacion_id,tipo,actor,rol,ocurrido_en,motivo,anterior,nuevo)
      values(v_room_id,'mantenimiento',v_actor,'mantenimiento',new.resuelto_en,coalesce(new.resolucion,new.detalle),
        jsonb_build_object('bloqueo','abierto'),jsonb_build_object('bloqueo','resuelto','id',new.id));
  end if;
  return new;
end;
$$;
revoke all on function private.inventario_mantenimiento_estado() from public, anon, authenticated;
commit;
