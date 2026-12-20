-- Corrección del check-in legado con inventario apagado: si ya hay padrón,
-- exigir un destino conocido y sin bloqueo, check-in activo ni cruce verificable.
-- No cambia el modo/política general del piloto ni toca filas hasta validar todo.
begin;

create or replace function private.estadia_habitacion_corregir_validar_destino(p_id bigint, p_habitacion text)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  cfg private.inventario_config;
  e private.estadias;
  h private.habitaciones_fisicas;
  v_key text := upper(private.habitacion_normal(p_habitacion));
  v_inicio date;
  v_fin date;
  v_desde timestamptz;
  v_hasta timestamptz;
  v_otro_desde timestamptz;
  v_otro_hasta timestamptz;
  o record;
begin
  select * into cfg from private.inventario_config where id = 1;
  if not found then return null; end if;
  -- Con el piloto activo el cambio de habitación debe usar la RPC owner-only
  -- de movimiento atómico desde Salidas. No dejar que esta RPC de corrección
  -- sea una vía alternativa, incluso si el padrón todavía no está completo.
  if cfg.habilitado then return 'inventario_movimiento_requiere_operacion_owner'; end if;
  -- Si todavía no hay padrón, se conserva el camino legado existente.
  if not exists(select 1 from private.habitaciones_fisicas) then
    return null;
  end if;

  select * into h from private.habitaciones_fisicas where habitacion_key = v_key for update;
  if not found then return 'inventario_habitacion_desconocida'; end if;
  if h.estado_operativo = 'fuera_servicio' then return 'inventario_fuera_servicio'; end if;

  select * into e from private.estadias where id = p_id;
  if not found then return 'no_existe'; end if;
  v_inicio := coalesce(e.noche_operativa, private.estadia_llegada(e.id));
  v_fin := private.estadia_salida(e.id);
  if v_inicio is null or v_fin is null or v_fin <= v_inicio then
    return 'disponibilidad_desconocida';
  end if;
  v_desde := (v_inicio + time '14:00') at time zone 'America/Argentina/Buenos_Aires';
  v_hasta := (v_fin + time '10:00') at time zone 'America/Argentina/Buenos_Aires';

  if exists (
    select 1 from private.habitaciones_mantenimiento m
    where m.habitacion_id = h.id and m.resuelto_en is null and m.bloquea_oferta
      and m.inicia < v_hasta and coalesce(m.termina, 'infinity'::timestamptz) > v_desde
  ) then return 'inventario_mantenimiento'; end if;

  for o in
    select x.id, x.salio_en, private.estadia_llegada(x.id) as llegada,
      private.estadia_salida(x.id) as salida,
      exists(select 1 from private.checkins_activos c where c.estadia_id = x.id) as checkin_activo
    from private.estadias x
    where x.id <> p_id and x.anulada_en is null
      and upper(private.habitacion_normal(x.habitacion)) = v_key
    order by x.id
  loop
    -- Una fecha estimada vencida no cierra una estadía con huéspedes activos.
    if o.salio_en is null and o.checkin_activo then return 'habitacion_ocupada'; end if;
    if o.salio_en is not null and o.salio_en <= v_desde then continue; end if;
    if o.llegada is null then return 'disponibilidad_desconocida'; end if;
    v_otro_desde := (o.llegada + time '14:00') at time zone 'America/Argentina/Buenos_Aires';
    if o.salio_en is not null then
      v_otro_hasta := o.salio_en;
    else
      if o.salida is null or o.salida <= o.llegada then return 'disponibilidad_desconocida'; end if;
      v_otro_hasta := (o.salida + time '10:00') at time zone 'America/Argentina/Buenos_Aires';
    end if;
    if v_otro_desde < v_hasta and v_desde < v_otro_hasta then
      return 'inventario_reserva_conflicto';
    end if;
  end loop;

  for o in
    select a.fecha_ingreso, a.noches from private.reservas_anotadas a
    where a.estadia_id is null and a.cancelada_en is null
      and upper(private.habitacion_normal(a.habitacion)) = v_key
    order by a.id
  loop
    if o.fecha_ingreso is null or o.noches is null or o.noches < 1 then
      return 'disponibilidad_desconocida';
    end if;
    v_otro_desde := (o.fecha_ingreso + time '14:00') at time zone 'America/Argentina/Buenos_Aires';
    v_otro_hasta := (o.fecha_ingreso + o.noches + time '10:00') at time zone 'America/Argentina/Buenos_Aires';
    if v_otro_desde < v_hasta and v_desde < v_otro_hasta then
      return 'inventario_reserva_conflicto';
    end if;
  end loop;
  return null;
end;
$$;
revoke all on function private.estadia_habitacion_corregir_validar_destino(bigint,text) from public, anon, authenticated;

create or replace function private.estadia_habitacion_corregir(p_quien text, p_dueno boolean, p_id bigint, p_habitacion text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  cfg private.checkin_config;
  e private.estadias;
  v_habitacion text := private.habitacion_normal(p_habitacion);
  v_anotadas integer := 0;
  v_error text;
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

  -- Serializa con correcciones, altas y cambios de estado que usan estas llaves.
  if private.habitacion_normal(e.habitacion) < v_habitacion then
    perform private.habitacion_bloquear(e.habitacion);
    perform private.habitacion_bloquear(v_habitacion);
  else
    perform private.habitacion_bloquear(v_habitacion);
    perform private.habitacion_bloquear(e.habitacion);
  end if;
  v_error := private.estadia_habitacion_corregir_validar_destino(p_id, v_habitacion);
  if v_error is not null then return json_build_object('ok', false, 'error', v_error); end if;

  update private.estadias set habitacion = v_habitacion, editado_en = now(), editado_por = p_quien where id = p_id;
  update private.checkins set habitacion = v_habitacion, editado_en = now(), editado_por = p_quien where estadia_id = p_id;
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
revoke all on function private.estadia_habitacion_corregir(text,boolean,bigint,text) from public, anon, authenticated;
commit;
