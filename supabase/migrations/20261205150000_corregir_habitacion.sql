-- Corrección de habitación con permiso, ventana y disponibilidad transaccional.
-- Sin cambios de datos existentes; las funciones y triggers son idempotentes.
begin;

create or replace function private.habitacion_bloquear(p_habitacion text)
returns void language sql volatile security definer set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended('habitacion:' || private.habitacion_normal(p_habitacion), 0));
$$;

create or replace function private.habitacion_bloquear_cambio()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_anterior text; v_nueva text;
begin
  v_nueva := private.habitacion_normal(new.habitacion);
  if tg_op = 'UPDATE' then v_anterior := private.habitacion_normal(old.habitacion); end if;
  if v_anterior is null or v_anterior = v_nueva then
    perform private.habitacion_bloquear(v_nueva);
  elsif v_anterior < v_nueva then
    perform private.habitacion_bloquear(v_anterior);
    perform private.habitacion_bloquear(v_nueva);
  else
    perform private.habitacion_bloquear(v_nueva);
    perform private.habitacion_bloquear(v_anterior);
  end if;
  return new;
end;
$$;

drop trigger if exists estadias_habitacion_bloquear on private.estadias;
create trigger estadias_habitacion_bloquear before insert or update of habitacion on private.estadias
for each row execute function private.habitacion_bloquear_cambio();
drop trigger if exists anotadas_habitacion_bloquear on private.reservas_anotadas;
create trigger anotadas_habitacion_bloquear before insert or update of habitacion on private.reservas_anotadas
for each row execute function private.habitacion_bloquear_cambio();

create or replace function private.estadia_habitacion_disponibilidad(p_id bigint, p_habitacion text)
returns text language plpgsql stable security definer set search_path = '' as $$
declare
  e private.estadias;
  v_desde date;
  v_hasta date;
  o record;
  v_otro_fin date;
begin
  select * into e from private.estadias where id = p_id;
  if not found then return 'no_existe'; end if;
  v_desde := coalesce(e.noche_operativa, private.estadia_llegada(e.id));
  v_hasta := private.estadia_salida(e.id);
  if v_desde is null or v_hasta is null or v_hasta <= v_desde then return 'disponibilidad_desconocida'; end if;
  for o in
    select x.id, x.salio_en, coalesce(x.noche_operativa, private.estadia_llegada(x.id)) as desde,
           private.estadia_salida(x.id) as salida
      from private.estadias x
     where x.id <> p_id and x.anulada_en is null
       and private.habitacion_normal(x.habitacion) = private.habitacion_normal(p_habitacion)
  loop
    if o.salio_en is null then
      if o.desde is null or o.salida is null or o.salida <= o.desde then
        if o.desde is null or o.desde < v_hasta then return 'disponibilidad_desconocida'; end if;
      else
        v_otro_fin := o.salida;
        if o.desde < v_hasta and v_desde < v_otro_fin then return 'habitacion_ocupada'; end if;
        if o.desde < v_desde and v_otro_fin <= v_desde then return 'habitacion_ocupada'; end if;
      end if;
    else
      v_otro_fin := (o.salio_en at time zone 'America/Argentina/Buenos_Aires')::date;
      if v_otro_fin > v_desde then
        if o.desde is null then return 'disponibilidad_desconocida'; end if;
        if o.desde < v_hasta and v_desde < v_otro_fin then return 'habitacion_ocupada'; end if;
      end if;
    end if;
  end loop;
  for o in
    select a.fecha_ingreso, a.noches
      from private.reservas_anotadas a
     where a.cancelada_en is null and a.estadia_id is null
       and private.habitacion_normal(a.habitacion) = private.habitacion_normal(p_habitacion)
  loop
    if o.fecha_ingreso is null or o.noches is null or o.noches <= 0 then
      if o.fecha_ingreso is null or o.fecha_ingreso < v_hasta then return 'disponibilidad_desconocida'; end if;
    elsif o.fecha_ingreso < v_hasta and v_desde < o.fecha_ingreso + o.noches then
      return 'habitacion_ocupada';
    end if;
  end loop;
  return null;
end;
$$;

-- La edición general conserva los demás campos pero no permite usarla para cambiar habitación.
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
  if private.habitacion_normal(v ->> 'habitacion') is distinct from private.habitacion_normal(e.habitacion) then
    return json_build_object('ok', false, 'error', 'usar_corregir_habitacion');
  end if;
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

create or replace function private.estadia_habitacion_corregir(p_quien text, p_dueno boolean, p_id bigint, p_habitacion text)
returns json language plpgsql security definer set search_path = '' as $$
declare cfg private.checkin_config; e private.estadias; v_habitacion text := private.habitacion_normal(p_habitacion); v_disponibilidad text;
begin
  select * into cfg from private.checkin_config where id = 1;
  select * into e from private.estadias where id = p_id for update;
  if not found then return json_build_object('ok', false, 'error', 'no_existe'); end if;
  if not p_dueno and (not cfg.edicion_activa or now() > e.creado + make_interval(mins => cfg.edicion_min)) then return json_build_object('ok', false, 'error', 'fuera_de_tiempo'); end if;
  if e.anulada_en is not null then return json_build_object('ok', false, 'error', 'reserva_anulada'); end if;
  if e.salio_en is not null then return json_build_object('ok', false, 'error', 'habitacion_estadia_salio'); end if;
  if v_habitacion is null or not private.habitacion_ok(v_habitacion) then return json_build_object('ok', false, 'error', 'habitacion_invalida'); end if;
  if v_habitacion = private.habitacion_normal(e.habitacion) then return json_build_object('ok', true, 'sin_cambios', true); end if;
  if private.habitacion_normal(e.habitacion) < v_habitacion then
    perform private.habitacion_bloquear(e.habitacion); perform private.habitacion_bloquear(v_habitacion);
  else
    perform private.habitacion_bloquear(v_habitacion); perform private.habitacion_bloquear(e.habitacion);
  end if;
  v_disponibilidad := private.estadia_habitacion_disponibilidad(p_id, v_habitacion);
  if v_disponibilidad is not null then return json_build_object('ok', false, 'error', v_disponibilidad); end if;
  update private.estadias set habitacion = v_habitacion, editado_en = now(), editado_por = p_quien where id = p_id;
  update private.checkins set habitacion = v_habitacion where estadia_id = p_id;
  perform private.auditar(case when p_dueno then 'admin' else 'recepcion' end, 'estadia_editar', null,
    jsonb_build_object('estadia', p_id, 'campos', jsonb_build_array('habitacion'), 'habitacion_anterior', e.habitacion, 'habitacion_nueva', v_habitacion, 'por', p_quien));
  return json_build_object('ok', true, 'habitacion', v_habitacion);
end;
$$;

create or replace function public.recepcion_estadia_habitacion_corregir(p_clave text, p_id bigint, p_habitacion text)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; v_actor jsonb;
begin
  r := private.comprobar_recepcion(p_clave);
  if r <> 'ok' then return json_build_object('ok', false, 'error', r); end if;
  v_actor := private.actor(p_clave);
  return private.estadia_habitacion_corregir(v_actor ->> 'alias', coalesce((v_actor ->> 'dueno')::boolean, false), p_id, p_habitacion);
end;
$$;

revoke all on function private.habitacion_bloquear(text) from public, anon, authenticated;
revoke all on function private.habitacion_bloquear_cambio() from public, anon, authenticated;
revoke all on function private.estadia_habitacion_disponibilidad(bigint, text) from public, anon, authenticated;
revoke all on function private.estadia_habitacion_corregir(text, boolean, bigint, text) from public, anon, authenticated;
revoke all on function public.recepcion_estadia_habitacion_corregir(text, bigint, text) from public, anon, authenticated;
grant execute on function public.recepcion_estadia_habitacion_corregir(text, bigint, text) to anon, authenticated;

commit;
