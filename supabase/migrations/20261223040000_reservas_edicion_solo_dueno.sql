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
  if coalesce(private.actor(p_clave)->>'rol','') <> 'admin' then return json_build_object('ok',false,'error','sin_permiso'); end if;
  return private.estadia_editar(private.actor(p_clave) ->> 'alias', (private.actor(p_clave) ->> 'rol' = 'admin'),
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
  if p_id is not null and coalesce(private.actor(p_clave)->>'rol','') <> 'admin' then return json_build_object('ok',false,'error','sin_permiso'); end if;
  return private.anotada_guardar(private.actor(p_clave) ->> 'alias', (private.actor(p_clave) ->> 'rol' = 'admin'), p_id, p_titular, p_ingreso, p_habitacion, p_noches, p_categoria, p_canal, p_huespedes,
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
  if coalesce(v_actor->>'rol','') <> 'admin' then return json_build_object('ok',false,'error','sin_permiso'); end if;
  if exists(select 1 from private.inventario_vinculaciones_iniciales v
    join private.estadias e on e.id=v.estadia_id
    where e.id=p_id and e.anulada_en is null and e.salio_en is null
      and private.habitacion_normal(e.habitacion) is distinct from private.habitacion_normal(p_habitacion)) then
    return json_build_object('ok',false,'error','inventario_vinculo_activo_revisar');
  end if;
  return private.estadia_habitacion_corregir(v_actor ->> 'alias', (v_actor ->> 'rol' = 'admin'), p_id, p_habitacion);
end;
$$;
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
  if not found then
    return json_build_object('ok', false, 'error', 'no_existe');
  end if;
  if not p_dueno and (not cfg.edicion_activa or now() > e.creado + make_interval(mins => cfg.edicion_min)) then
    return json_build_object('ok', false, 'error', 'fuera_de_tiempo');
  end if;
  v := private.estadia_validar(p_habitacion, p_monto, p_moneda, p_medio_pago, p_fecha, p_pago_hotel, p_fecha_sena, p_noches, p_canal, p_categoria, p_huespedes, e);
  if not (v ->> 'ok')::boolean then
    return json_build_object('ok', false, 'error', 'datos_invalidos', 'campos', v -> 'campos');
  end if;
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
           huespedes_esperados = (v ->> 'huespedes')::int,
           editado_en = now(), editado_por = p_quien where id = p_id;
    -- La edición genérica no corrige habitaciones: preservar la evidencia de cada check-in.
    if (v ->> 'medio')::int is distinct from e.medio_pago_id then
      update private.checkins set medio_pago_id = (v ->> 'medio')::int where estadia_id = p_id;
    end if;
    if e.salio_en is null and (v ->> 'huespedes')::int > e.huespedes_esperados and private.estadia_abierta(p_id) then
      -- El dueño sube la cantidad de huéspedes de una reserva ya completa: vuelve a estar abierta y recepción la ve de nuevo.
      update private.estadias set reabierta_en = now() where id = p_id;
    elsif e.salio_en is null and not private.estadia_abierta(p_id) then
      perform private.estadia_cerrar_codigos(p_id); -- bajó la cantidad y ya están todos: el código deja de servir
    end if;
    perform private.auditar(case when p_dueno then 'admin' else 'recepcion' end, 'estadia_editar', null,
      jsonb_build_object('estadia', p_id, 'campos', to_jsonb(v_cambios), 'por', p_quien));
  end if;
  return json_build_object('ok', true);
end;
$$;
create or replace function private.anotada_validar(p_titular text, p_ingreso date, p_hab text, p_noches int, p_categoria int, p_canal int, p_huespedes int,
                                                    p_efectivo numeric, p_transf numeric, p_usd numeric, p_sena numeric, p_fecha_sena date, p_nota text,
                                                    p_actual private.reservas_anotadas default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_err text[] := array[]::text[];
  v_hoy date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
  t text := btrim(regexp_replace(coalesce(p_titular, ''), '\s+', ' ', 'g'));
  h text := private.habitacion_normal(p_hab);
  n text := nullif(btrim(coalesce(p_nota, '')), '');
  ca private.catalogo;
  v_cobra boolean := true;
  v_cat int := null;
  v_ef numeric := p_efectivo;
  v_tr numeric := p_transf;
  v_us numeric := p_usd;
  v_se numeric := coalesce(p_sena, 0);
  v_fs date := null;
begin
  if length(t) not between 1 and 60 or t ~ '[[:cntrl:]]' then v_err := array_append(v_err, 'titular'); end if;
  if p_ingreso is null or (p_ingreso not between v_hoy - 60 and v_hoy + 730 and (p_actual.id is null or p_ingreso is distinct from p_actual.fecha_ingreso)) then v_err := array_append(v_err, 'fecha_ingreso'); end if;
  if h is null or not private.habitacion_ok(h) then v_err := array_append(v_err, 'habitacion'); end if;
  if p_noches is null or p_noches not between 1 and 365 then v_err := array_append(v_err, 'noches'); end if;
  if p_huespedes is null or p_huespedes not between 1 and 12 then v_err := array_append(v_err, 'huespedes'); end if;
  if n is not null and (length(n) > 500 or regexp_replace(n, '[\n\r\t]', ' ', 'g') ~ '[[:cntrl:]]') then v_err := array_append(v_err, 'nota'); end if;
  select * into ca from private.catalogo where id = p_canal and tipo = 'canal' and (activo or id = p_actual.canal_id);
  if not found then
    v_err := array_append(v_err, 'canal');
  else
    v_cobra := ca.cobra;
  end if;
  if p_categoria is null then
    if exists (select 1 from private.catalogo where tipo = 'categoria' and activo) and (p_actual.id is null or p_actual.categoria_id is not null) then
      v_err := array_append(v_err, 'categoria');
    end if;
  elsif exists (select 1 from private.catalogo where id = p_categoria and tipo = 'categoria' and (activo or id = p_actual.categoria_id)) then
    v_cat := p_categoria;
  else
    v_err := array_append(v_err, 'categoria');
  end if;
  if not v_cobra then
    v_ef := 0; v_tr := null; v_us := null; v_se := 0;
  else
    if p_efectivo is null or p_efectivo <= 0 or p_efectivo >= 1e12 then v_err := array_append(v_err, 'precio_efectivo'); end if;
    if p_transf is not null and (p_transf <= 0 or p_transf >= 1e12) then v_err := array_append(v_err, 'precio_transferencia'); end if;
    if p_usd is not null and (p_usd <= 0 or p_usd >= 1e9) then v_err := array_append(v_err, 'precio_usd'); end if;
    if p_sena is not null and (p_sena < 0 or p_sena >= 1e12) then
      v_err := array_append(v_err, 'sena');
    elsif p_efectivo is not null and p_efectivo > 0 and v_se > least(p_efectivo, coalesce(p_transf, p_efectivo)) then
      v_err := array_append(v_err, 'sena');
    end if;
    if v_se > 0 and p_fecha_sena is not null then
      if p_fecha_sena not between v_hoy - 800 and v_hoy + 1 and (p_actual.id is null or p_fecha_sena is distinct from p_actual.fecha_sena) then v_err := array_append(v_err, 'fecha_sena'); else v_fs := p_fecha_sena; end if;
    end if;
  end if;
  if array_length(v_err, 1) is not null then
    return jsonb_build_object('ok', false, 'campos', to_jsonb(v_err));
  end if;
  return jsonb_build_object('ok', true, 'titular', t, 'ingreso', p_ingreso, 'habitacion', h, 'noches', p_noches, 'categoria', v_cat, 'canal', p_canal,
                            'huespedes', p_huespedes, 'efectivo', v_ef, 'transf', v_tr, 'usd', v_us, 'sena', v_se, 'fecha_sena', v_fs, 'nota', n);
end;
$$;
create or replace function private.estadia_validar(p_hab text, p_monto numeric, p_moneda text, p_medio int, p_fecha date, p_pago numeric, p_fecha_sena date, p_noches int, p_canal int, p_categoria int, p_huespedes int, p_actual private.estadias default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_err text[] := array[]::text[];
  h text := private.habitacion_normal(p_hab);
  ca private.catalogo;
  v_cobra boolean := true;
  v_monto numeric := p_monto;
  v_moneda text := p_moneda;
  v_medio int := p_medio;
  v_pago numeric := coalesce(p_pago, p_monto);
  v_sena_fecha date := null;
  v_cat int := null;
  v_hues int := coalesce(p_huespedes, p_actual.huespedes_esperados);
begin
  if h is null or not private.habitacion_ok(h) then v_err := array_append(v_err, 'habitacion'); end if;
  if v_hues is null or v_hues not between 1 and 12 then v_err := array_append(v_err, 'huespedes'); end if;
  if p_noches is null or p_noches not between 1 and 365 then v_err := array_append(v_err, 'noches'); end if;
  select * into ca from private.catalogo where id = p_canal and tipo = 'canal' and (activo or id = p_actual.canal_id);
  if not found then
    v_err := array_append(v_err, 'canal');
  else
    v_cobra := ca.cobra;
  end if;
  if p_categoria is null then
    if exists (select 1 from private.catalogo where tipo = 'categoria' and activo) and (p_actual.id is null or p_actual.categoria_id is not null) then
      v_err := array_append(v_err, 'categoria');
    end if;
  elsif exists (select 1 from private.catalogo where id = p_categoria and tipo = 'categoria' and (activo or id = p_actual.categoria_id)) then
    v_cat := p_categoria;
  else
    v_err := array_append(v_err, 'categoria');
  end if;
  if p_fecha is null or (p_fecha not between current_date - 366 and current_date + 1 and (p_actual.id is null or p_fecha is distinct from p_actual.fecha_cobro)) then v_err := array_append(v_err, 'fecha_cobro'); end if;
  if not v_cobra then
    v_monto := 0;
    v_moneda := 'ARS';
    v_pago := 0;
    select id into v_medio from private.medios_pago where es_base;
  else
    if p_monto is null or p_monto < 0 or p_monto >= 1e12 then v_err := array_append(v_err, 'monto'); end if;
    if p_moneda is null or p_moneda not in ('ARS', 'USD') then v_err := array_append(v_err, 'moneda'); end if;
    if p_medio is null or not (exists (select 1 from private.medios_pago where id = p_medio and activo) or coalesce(p_medio = p_actual.medio_pago_id, false)) then
      v_err := array_append(v_err, 'medio_pago');
    end if;
    -- Lo pagado en el hotel no puede ser más que el total (la seña es lo que falta para llegar al total).
    if p_monto is not null and (v_pago is null or v_pago < 0 or v_pago > p_monto) then v_err := array_append(v_err, 'pago_hotel'); end if;
    if p_fecha_sena is not null and p_monto is not null and v_pago is not null and p_monto - v_pago > 0 then
      if (p_fecha_sena < current_date - 800 and (p_actual.id is null or p_fecha_sena is distinct from p_actual.fecha_sena)) or (p_fecha is not null and p_fecha_sena > p_fecha) then
        v_err := array_append(v_err, 'fecha_sena');
      else
        v_sena_fecha := p_fecha_sena;
      end if;
    end if;
  end if;
  if array_length(v_err, 1) is not null then
    return jsonb_build_object('ok', false, 'campos', to_jsonb(v_err));
  end if;
  return jsonb_build_object('ok', true, 'habitacion', h, 'monto', v_monto, 'moneda', v_moneda, 'medio', v_medio, 'pago', v_pago,
                            'fecha_sena', v_sena_fecha, 'noches', p_noches, 'canal', p_canal, 'categoria', v_cat, 'huespedes', v_hues);
end;
$$;
create or replace function public.recepcion_editar(p_clave text, p_id bigint, p_datos jsonb, p_habitacion text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  r text;
  cfg private.checkin_config;
  k private.checkins;
  v jsonb;
  h text;
  v_medio int;
  v_cambios text[];
begin
  r := private.comprobar_recepcion(p_clave);
  if r <> 'ok' then
    return json_build_object('ok', false, 'error', r);
  end if;
  select * into cfg from private.checkin_config where id = 1;
  select * into k from private.checkins where id = p_id for update;
  if not found then
    return json_build_object('ok', false, 'error', 'no_existe');
  end if;
  if private.habitacion_normal(p_habitacion) is distinct from private.habitacion_normal(k.habitacion) then
    return json_build_object('ok',false,'error',case when coalesce(private.actor(p_clave)->>'rol','')='admin' then 'usar_corregir_habitacion' else 'sin_permiso' end);
  end if;
  if k.origen = 'manual' then
    return json_build_object('ok', false, 'error', 'sin_permiso'); -- un check-in cargado a mano por el dueño lo corrige solo el dueño
  end if;
  if not cfg.edicion_activa or now() > k.creado + make_interval(mins => cfg.edicion_min) then
    return json_build_object('ok', false, 'error', 'fuera_de_tiempo');
  end if;
  v := private.validar_huesped(p_datos);
  if not (v ->> 'ok')::boolean then
    return json_build_object('ok', false, 'error', 'datos_invalidos', 'campos', v -> 'campos');
  end if;
  v_medio := private.medio_pago_elegido(p_datos, k.medio_pago_id);
  if v_medio is null then
    return json_build_object('ok', false, 'error', 'datos_invalidos', 'campos', jsonb_build_array('medio_pago'));
  end if;
  if coalesce(private.actor(p_clave)->>'rol','')<>'admin' and v_medio is distinct from k.medio_pago_id then
    return json_build_object('ok', false, 'error', 'sin_permiso');
  end if;
  if not private.habitacion_ok(p_habitacion) then
    return json_build_object('ok', false, 'error', 'habitacion_invalida');
  end if;
  h := private.habitacion_normal(p_habitacion);
  select coalesce(array_agg(n.key order by n.key), array[]::text[]) into v_cambios
    from jsonb_each_text(v -> 'datos') n
   where n.value is distinct from (k.datos ->> n.key);
  if h is distinct from k.habitacion then
    v_cambios := array_append(v_cambios, 'habitacion');
  end if;
  if v_medio <> k.medio_pago_id then
    v_cambios := array_append(v_cambios, 'medio_pago');
  end if;
  if array_length(v_cambios, 1) is not null then
    update private.checkins set datos = v -> 'datos', habitacion = h, medio_pago_id = v_medio, editado_en = now(), editado_por = 'recepcion' where id = p_id;
    perform private.auditar('recepcion', 'editar', p_id, jsonb_build_object('campos', to_jsonb(v_cambios)));
  end if;
  return json_build_object('ok', true);
end;
$$;

-- Route room corrections through audited historical or physical-link flows.
create or replace function public.admin_huesped_editar(p_clave text, p_id bigint, p_datos jsonb, p_habitacion text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  r text;
  k private.checkins;
  v jsonb;
  h text;
  v_medio int;
  v_cambios text[];
begin
  r := private.comprobar_clave(p_clave);
  if r <> 'ok' then
    return json_build_object('ok', false, 'error', r);
  end if;
  select * into k from private.checkins where id = p_id for update;
  if not found then
    return json_build_object('ok', false, 'error', 'no_existe');
  end if;
  if private.habitacion_normal(p_habitacion) is distinct from private.habitacion_normal(k.habitacion) then
    return json_build_object('ok', false, 'error', 'usar_corregir_habitacion');
  end if;
  v := private.validar_huesped(p_datos);
  if not (v ->> 'ok')::boolean then
    return json_build_object('ok', false, 'error', 'datos_invalidos', 'campos', v -> 'campos');
  end if;
  v_medio := private.medio_pago_elegido(p_datos, k.medio_pago_id);
  if v_medio is null then
    return json_build_object('ok', false, 'error', 'datos_invalidos', 'campos', jsonb_build_array('medio_pago'));
  end if;
  if not private.habitacion_ok(p_habitacion) then
    return json_build_object('ok', false, 'error', 'habitacion_invalida');
  end if;
  h := private.habitacion_normal(p_habitacion);
  select coalesce(array_agg(n.key order by n.key), array[]::text[]) into v_cambios
    from jsonb_each_text(v -> 'datos') n
   where n.value is distinct from (k.datos ->> n.key);
  if h is distinct from k.habitacion then
    v_cambios := array_append(v_cambios, 'habitacion');
  end if;
  if v_medio <> k.medio_pago_id then
    v_cambios := array_append(v_cambios, 'medio_pago');
  end if;
  if array_length(v_cambios, 1) is not null then
    update private.checkins set datos = v -> 'datos', habitacion = h, medio_pago_id = v_medio, editado_en = now(), editado_por = 'admin' where id = p_id;
    perform private.auditar('admin', 'editar', p_id, jsonb_build_object('campos', to_jsonb(v_cambios)));
  end if;
  return json_build_object('ok', true);
end;
$$;
commit;
