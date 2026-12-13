-- Evita que el RPC ordinario de asignación cree nuevos huéspedes sin reserva.
-- No recorre ni actualiza filas existentes; los legados sin vínculo siguen visibles y asignables.
-- Mueve un huésped a otra reserva; una asociación nueva siempre apunta a una reserva vigente.
-- Los check-ins legados sin vínculo se conservan y pueden asignarse a una reserva. No se permite desvincular desde esta RPC.
create or replace function public.admin_huesped_estadia(p_clave text, p_id bigint, p_estadia bigint)
returns json language plpgsql security definer set search_path = '' as $$
declare
  r text;
  e private.estadias;
  k private.checkins;
begin
  r := private.comprobar_clave(p_clave);
  if r <> 'ok' then
    return json_build_object('ok', false, 'error', r);
  end if;
  if p_estadia is null then
    return json_build_object('ok', false, 'error', 'reserva_requerida');
  end if;
  select * into k from private.checkins_activos where id = p_id;
  if not found then
    return json_build_object('ok', false, 'error', 'no_existe');
  end if;
  select * into e from private.estadias where id = p_estadia;
  if not found then
    return json_build_object('ok', false, 'error', 'no_existe');
  end if;
  if e.anulada_en is not null then
    return json_build_object('ok', false, 'error', 'reserva_anulada');
  end if;
  update private.checkins set estadia_id = e.id, habitacion = e.habitacion, medio_pago_id = e.medio_pago_id, editado_en = now(), editado_por = 'admin' where id = p_id;
  if k.estadia_id is not null and k.estadia_id is distinct from p_estadia then
    perform private.estadia_reabrir(k.estadia_id);
  end if;
  if not private.estadia_abierta(p_estadia) then
    perform private.estadia_cerrar_codigos(p_estadia);
  end if;
  perform private.auditar('admin', 'huesped_estadia', p_id, jsonb_build_object('estadia', p_estadia, 'antes', k.estadia_id));
  return json_build_object('ok', true);
end;
$$;
