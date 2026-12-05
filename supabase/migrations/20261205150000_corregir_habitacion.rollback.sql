-- Revertir el endpoint de corrección deja las reservas intactas.
-- Restaura la edición anterior; no borra eventos ni datos existentes.
begin;

create or replace function private.estadia_editar(p_quien text, p_dueno boolean, p_id bigint, p_habitacion text, p_monto numeric, p_moneda text, p_medio_pago int, p_fecha date, p_pago_hotel numeric default null, p_fecha_sena date default null, p_noches int default null, p_canal int default null, p_categoria int default null, p_huespedes int default null)
returns json language plpgsql security definer set search_path = '' as $$
declare
  cfg private.checkin_config;
  e private.estadias;
  v jsonb;
  v_cambios text[] := array[]::text[];
begin
  select * into cfg from private.checkin_config where id = 1;
  select * into e from private.estadias where id = p_id for update;
  if not found then return json_build_object('ok', false, 'error', 'no_existe'); end if;
  if not p_dueno and (not cfg.edicion_activa or now() > e.creado + make_interval(mins => cfg.edicion_min)) then
    return json_build_object('ok', false, 'error', 'fuera_de_tiempo');
  end if;
  v := private.estadia_validar(p_habitacion, p_monto, p_moneda, p_medio_pago, p_fecha, p_pago_hotel, p_fecha_sena, p_noches, p_canal, p_categoria, p_huespedes, e);
  if not (v ->> 'ok')::boolean then return json_build_object('ok', false, 'error', 'datos_invalidos', 'campos', v -> 'campos'); end if;
  if (v ->> 'huespedes')::int <> e.huespedes_esperados then v_cambios := array_append(v_cambios, 'huespedes'); end if;
  if (v ->> 'habitacion') <> e.habitacion then v_cambios := array_append(v_cambios, 'habitacion'); end if;
  if (v ->> 'monto')::numeric <> e.monto then v_cambios := array_append(v_cambios, 'monto'); end if;
  if (v ->> 'moneda') <> e.moneda then v_cambios := array_append(v_cambios, 'moneda'); end if;
  if (v ->> 'medio')::int <> e.medio_pago_id then v_cambios := array_append(v_cambios, 'medio_pago'); end if;
  if p_fecha <> e.fecha_cobro then v_cambios := array_append(v_cambios, 'fecha_cobro'); end if;
  if (v ->> 'pago')::numeric <> e.pago_hotel then v_cambios := array_append(v_cambios, 'pago_hotel'); end if;
  if (v ->> 'fecha_sena')::date is distinct from e.fecha_sena then v_cambios := array_append(v_cambios, 'fecha_sena'); end if;
  if (v ->> 'noches')::int is distinct from e.noches then v_cambios := array_append(v_cambios, 'noches'); end if;
  if (v ->> 'canal')::int <> e.canal_id then v_cambios := array_append(v_cambios, 'canal'); end if;
  if (v ->> 'categoria')::int is distinct from e.categoria_id then v_cambios := array_append(v_cambios, 'categoria'); end if;
  if array_length(v_cambios, 1) is not null then
    update private.estadias set habitacion = v ->> 'habitacion', monto = (v ->> 'monto')::numeric, moneda = v ->> 'moneda', medio_pago_id = (v ->> 'medio')::int,
           fecha_cobro = p_fecha, pago_hotel = (v ->> 'pago')::numeric, fecha_sena = (v ->> 'fecha_sena')::date,
           noches = (v ->> 'noches')::int, canal_id = (v ->> 'canal')::int, categoria_id = (v ->> 'categoria')::int,
           huespedes_esperados = (v ->> 'huespedes')::int, editado_en = now(), editado_por = p_quien where id = p_id;
    update private.checkins set habitacion = v ->> 'habitacion', medio_pago_id = (v ->> 'medio')::int where estadia_id = p_id;
    if (v ->> 'huespedes')::int > e.huespedes_esperados and private.estadia_abierta(p_id) then
      update private.estadias set reabierta_en = now() where id = p_id;
    elsif not private.estadia_abierta(p_id) then
      perform private.estadia_cerrar_codigos(p_id);
    end if;
    perform private.auditar(case when p_dueno then 'admin' else 'recepcion' end, 'estadia_editar', null,
      jsonb_build_object('estadia', p_id, 'campos', to_jsonb(v_cambios), 'por', p_quien));
  end if;
  return json_build_object('ok', true);
end;
$$;

revoke all on function public.recepcion_estadia_habitacion_corregir(text, bigint, text) from public, anon, authenticated;
drop function if exists public.recepcion_estadia_habitacion_corregir(text, bigint, text);
revoke all on function private.estadia_habitacion_corregir(text, boolean, bigint, text) from public, anon, authenticated;
drop function if exists private.estadia_habitacion_corregir(text, boolean, bigint, text);
revoke all on function private.estadia_habitacion_disponibilidad(bigint, text) from public, anon, authenticated;
drop function if exists private.estadia_habitacion_disponibilidad(bigint, text);
drop trigger if exists estadias_habitacion_bloquear on private.estadias;
drop trigger if exists anotadas_habitacion_bloquear on private.reservas_anotadas;
revoke all on function private.habitacion_bloquear_cambio() from public, anon, authenticated;
drop function if exists private.habitacion_bloquear_cambio();
revoke all on function private.habitacion_bloquear(text) from public, anon, authenticated;
drop function if exists private.habitacion_bloquear(text);

commit;
