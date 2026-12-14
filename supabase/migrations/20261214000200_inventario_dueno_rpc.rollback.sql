begin;
-- Estas RPC no escriben registros salvo al usarlas; no borramos padrón ni auditoría.
drop function if exists public.admin_inventario_habitacion_estado(text,bigint,text,text);
drop function if exists public.admin_inventario_habitacion_guardar(text,text,text,text);
drop function if exists public.admin_inventario_habitaciones(text);
create or replace function private.inventario_auditar_habitacion()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_actor text; v_tipo text; v_anterior jsonb;
begin
  if tg_op = 'INSERT' then
    v_actor := coalesce(nullif(btrim(new.creado_por), ''), 'sistema');
    v_tipo := 'alta';
    v_anterior := null;
  else
    if new.habitacion is not distinct from old.habitacion
       and new.estado_operativo is not distinct from old.estado_operativo then return new; end if;
    v_actor := coalesce(nullif(btrim(new.actualizado_por), ''), 'sistema');
    v_tipo := case when new.estado_operativo is distinct from old.estado_operativo then 'estado' else 'padron' end;
    v_anterior := jsonb_build_object('habitacion', old.habitacion, 'estado', old.estado_operativo);
  end if;
  insert into private.habitaciones_eventos (habitacion_id,tipo,actor,rol,ocurrido_en,motivo,anterior,nuevo)
  values (new.id,v_tipo,v_actor,'sistema',coalesce(new.actualizado, new.creado, now()),
    case when v_tipo = 'alta' then 'Alta en padrón'
      when v_tipo = 'padron' then 'Modificación del padrón' else 'Cambio de estado operativo' end,
    v_anterior,jsonb_build_object('habitacion',new.habitacion,'estado',new.estado_operativo));
  return new;
end;
$$;
revoke all on function private.inventario_auditar_habitacion() from public, anon, authenticated;
commit;
