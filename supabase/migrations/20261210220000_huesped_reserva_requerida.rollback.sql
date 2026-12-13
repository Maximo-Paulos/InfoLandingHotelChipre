-- Reversión funcional: vuelve a permitir desvincular desde este RPC.
-- No modifica filas ya existentes ni restaura asociaciones automáticamente.
-- Mueve un huésped a otra reserva (o a una de antes de las reservas): toma su habitación y su medio de pago. p_estadia null lo deja sin reserva.
-- Sirve para corregir un huésped que recepción puso en la reserva equivocada: la que dejó pierde uno (si le falta gente vuelve a estar abierta) y a la
-- que entra, si ya están todos, se le apagan los códigos. No se puede mover a una reserva anulada.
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
  select * into k from private.checkins_activos where id = p_id;
  if not found then
    return json_build_object('ok', false, 'error', 'no_existe');
  end if;
  if p_estadia is not null then
    select * into e from private.estadias where id = p_estadia;
    if not found then
      return json_build_object('ok', false, 'error', 'no_existe');
    end if;
    if e.anulada_en is not null then
      return json_build_object('ok', false, 'error', 'reserva_anulada');
    end if;
    update private.checkins set estadia_id = e.id, habitacion = e.habitacion, medio_pago_id = e.medio_pago_id, editado_en = now(), editado_por = 'admin' where id = p_id;
  else
    update private.checkins set estadia_id = null, editado_en = now(), editado_por = 'admin' where id = p_id;
  end if;
  if k.estadia_id is not null and k.estadia_id is distinct from p_estadia then
    perform private.estadia_reabrir(k.estadia_id);
  end if;
  if p_estadia is not null and not private.estadia_abierta(p_estadia) then
    perform private.estadia_cerrar_codigos(p_estadia);
  end if;
  perform private.auditar('admin', 'huesped_estadia', p_id, jsonb_build_object('estadia', p_estadia, 'antes', k.estadia_id));
  return json_build_object('ok', true);
end;
$$;
