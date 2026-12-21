-- Restrict existing-booking corrections while keeping reception booking creation intact.
begin;
create or replace function public.recepcion_estadia_editar(p_clave text, p_id bigint, p_habitacion text, p_monto numeric, p_moneda text, p_medio_pago int, p_fecha date, p_pago_hotel numeric default null, p_fecha_sena date default null, p_noches int default null, p_canal int default null, p_categoria int default null, p_huespedes int default null)
returns json language plpgsql security definer set search_path = '' as $$
declare r text;
begin
  r := private.comprobar_recepcion(p_clave);
  if r <> 'ok' then
    return json_build_object('ok', false, 'error', r);
  end if;
  if not coalesce((private.actor(p_clave)->>'dueno')::boolean,false) then return json_build_object('ok',false,'error','sin_permiso'); end if;
  return private.estadia_editar(private.actor(p_clave) ->> 'alias', coalesce((private.actor(p_clave) ->> 'dueno')::boolean, false),
                                p_id, p_habitacion, p_monto, p_moneda, p_medio_pago, p_fecha, p_pago_hotel, p_fecha_sena, p_noches, p_canal, p_categoria, p_huespedes);
end;
$$;
create or replace function public.recepcion_anotada_guardar(p_clave text, p_id bigint, p_titular text, p_ingreso date, p_habitacion text, p_noches int, p_categoria int, p_canal int, p_huespedes int,
                                                             p_efectivo numeric, p_transferencia numeric default null, p_usd numeric default null, p_sena numeric default 0, p_fecha_sena date default null, p_nota text default null)
returns json language plpgsql security definer set search_path = '' as $$
declare r text;
begin
  r := private.comprobar_recepcion(p_clave);
  if r <> 'ok' then
    return json_build_object('ok', false, 'error', r);
  end if;
  if p_id is not null and not coalesce((private.actor(p_clave)->>'dueno')::boolean,false) then return json_build_object('ok',false,'error','sin_permiso'); end if;
  return private.anotada_guardar(private.actor(p_clave) ->> 'alias', coalesce((private.actor(p_clave) ->> 'dueno')::boolean, false), p_id, p_titular, p_ingreso, p_habitacion, p_noches, p_categoria, p_canal, p_huespedes,
                                 p_efectivo, p_transferencia, p_usd, p_sena, p_fecha_sena, p_nota);
end;
$$;
create or replace function public.recepcion_estadia_habitacion_corregir(p_clave text, p_id bigint, p_habitacion text)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; v_actor jsonb;
begin
  r := private.comprobar_recepcion(p_clave);
  if r <> 'ok' then return json_build_object('ok', false, 'error', r); end if;
  v_actor := private.actor(p_clave);
  if not coalesce((v_actor->>'dueno')::boolean,false) then return json_build_object('ok',false,'error','sin_permiso'); end if;
  return private.estadia_habitacion_corregir(v_actor ->> 'alias', coalesce((v_actor ->> 'dueno')::boolean, false), p_id, p_habitacion);
end;
$$;
commit;
