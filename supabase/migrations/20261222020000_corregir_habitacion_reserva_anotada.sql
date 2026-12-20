-- Mantiene alineada una reserva anotada con su estadía cuando se corrige
-- la habitación desde el editor existente. No cambia fechas, huéspedes ni cobros.
create or replace function private.estadia_habitacion_corregir(p_quien text, p_dueno boolean, p_id bigint, p_habitacion text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  cfg private.checkin_config;
  e private.estadias;
  v_habitacion text := private.habitacion_normal(p_habitacion);
  v_anotadas integer := 0;
begin
  select * into cfg from private.checkin_config where id = 1;
  select * into e from private.estadias where id = p_id for update;
  if not found then return json_build_object('ok', false, 'error', 'no_existe'); end if;
  if not p_dueno and (not cfg.edicion_activa or now() > e.creado + make_interval(mins => cfg.edicion_min)) then
    return json_build_object('ok', false, 'error', 'fuera_de_tiempo');
  end if;
  if e.anulada_en is not null then return json_build_object('ok', false, 'error', 'reserva_anulada'); end if;
  if e.salio_en is not null then return json_build_object('ok', false, 'error', 'habitacion_estadia_salio'); end if;
  if v_habitacion is null or not private.habitacion_ok(v_habitacion) then
    return json_build_object('ok', false, 'error', 'habitacion_invalida');
  end if;
  if v_habitacion = private.habitacion_normal(e.habitacion) then
    return json_build_object('ok', true, 'sin_cambios', true);
  end if;

  if private.habitacion_normal(e.habitacion) < v_habitacion then
    perform private.habitacion_bloquear(e.habitacion);
    perform private.habitacion_bloquear(v_habitacion);
  else
    perform private.habitacion_bloquear(v_habitacion);
    perform private.habitacion_bloquear(e.habitacion);
  end if;
  update private.estadias set habitacion = v_habitacion, editado_en = now(), editado_por = p_quien where id = p_id;
  update private.checkins set habitacion = v_habitacion where estadia_id = p_id;
  update private.reservas_anotadas
     set habitacion = v_habitacion, editado_en = now(), editado_por = p_quien
   where estadia_id = p_id and cancelada_en is null
     and private.habitacion_normal(habitacion) is distinct from v_habitacion;
  get diagnostics v_anotadas = row_count;
  perform private.auditar(case when p_dueno then 'admin' else 'recepcion' end, 'estadia_editar', null,
    jsonb_build_object('estadia', p_id, 'campos', jsonb_build_array('habitacion'),
      'habitacion_anterior', e.habitacion, 'habitacion_nueva', v_habitacion,
      'reservas_anotadas_actualizadas', v_anotadas, 'por', p_quien));
  return json_build_object('ok', true, 'habitacion', v_habitacion,
    'reservas_anotadas_actualizadas', v_anotadas);
end;
$$;
