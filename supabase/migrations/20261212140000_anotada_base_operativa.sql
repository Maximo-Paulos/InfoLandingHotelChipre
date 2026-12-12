-- Al unir una reserva rápida con una anotada, conservar como base de salida las fechas/noches pactadas.
-- Sólo cambia la definición del RPC; no actualiza reservas, huéspedes, cobros ni extensiones existentes.
create or replace function public.recepcion_anotada_unir(p_clave text, p_anotada bigint, p_estadia bigint)
returns json language plpgsql security definer set search_path = '' as $$
declare
  r text;
  cfg private.checkin_config;
  a private.reservas_anotadas;
  e private.estadias;
  v_actor jsonb;
  v_dueno boolean;
  v_hoy date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
  v_llegada date;
begin
  r := private.comprobar_recepcion(p_clave);
  if r <> 'ok' then
    return json_build_object('ok', false, 'error', r);
  end if;
  select * into cfg from private.checkin_config where id = 1;
  v_actor := private.actor(p_clave);
  v_dueno := coalesce((v_actor ->> 'dueno')::boolean, false);
  if not v_dueno then
    return json_build_object('ok', false, 'error', 'sin_permiso'); -- unificar lo aprueba el dueño
  end if;
  select * into a from private.reservas_anotadas where id = p_anotada for update;
  if not found then
    return json_build_object('ok', false, 'error', 'no_existe');
  end if;
  if a.cancelada_en is not null then
    return json_build_object('ok', false, 'error', 'anotada_cancelada');
  end if;
  if a.estadia_id is not null then
    return json_build_object('ok', false, 'error', 'anotada_ya_empezo');
  end if;
  if not v_dueno and a.fecha_ingreso not between v_hoy - cfg.dias_recepcion and v_hoy + cfg.dias_recepcion then
    return json_build_object('ok', false, 'error', 'llegada_fuera_de_fecha');
  end if;
  select * into e from private.estadias where id = p_estadia for update;
  if not found then
    return json_build_object('ok', false, 'error', 'no_existe');
  end if;
  if e.anulada_en is not null then
    return json_build_object('ok', false, 'error', 'reserva_anulada');
  end if;
  if exists (select 1 from private.reservas_anotadas x where x.estadia_id = e.id) then
    return json_build_object('ok', false, 'error', 'estadia_ya_unida');
  end if;
  if lower(btrim(e.habitacion)) <> lower(btrim(a.habitacion)) then
    return json_build_object('ok', false, 'error', 'habitacion_distinta');
  end if;
  v_llegada := (e.creado at time zone 'America/Argentina/Buenos_Aires')::date;
  if abs(v_llegada - a.fecha_ingreso) > 10 then
    return json_build_object('ok', false, 'error', 'fechas_lejanas');
  end if;
  if not v_dueno and private.estadia_ultima(e.id) <= now() - make_interval(days => cfg.dias_recepcion) then
    return json_build_object('ok', false, 'error', 'reserva_vencida');
  end if;
  update private.reservas_anotadas set estadia_id = e.id where id = a.id;
  -- La fecha y duración pactadas en la anotada pasan a ser la base operativa de esta misma reserva.
  -- Se preservan la llegada real, los cobros, los huéspedes, las extensiones y sus eventos previos.
  update private.estadias
     set titular = coalesce(titular, a.titular), nota = coalesce(nota, a.nota), numero = a.numero,
         noche_operativa = a.fecha_ingreso, noches = a.noches
   where id = e.id;
  perform private.auditar(case when v_dueno then 'admin' else 'recepcion' end, 'anotada_unir', null,
    jsonb_build_object('anotada', a.id, 'estadia', e.id, 'por', v_actor ->> 'alias',
      'base_anterior', jsonb_build_object('noche_operativa', e.noche_operativa, 'noches', e.noches),
      'base_nueva', jsonb_build_object('noche_operativa', a.fecha_ingreso, 'noches', a.noches)));
  return json_build_object('ok', true);
end;
$$;
