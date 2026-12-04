-- Rollback de código: restaura funciones previas. Preserva columnas, tablas y filas aditivas.
begin;

create or replace function private.estadia_llegada(p_id bigint)
returns date language sql stable security definer set search_path = '' as $$
  select coalesce((select a.fecha_ingreso from private.reservas_anotadas a where a.estadia_id = e.id order by a.id limit 1),
                  (e.creado at time zone 'America/Argentina/Buenos_Aires')::date)
    from private.estadias e where e.id = p_id;
$$;

create or replace function private.estadia_llegada_fuente(p_id bigint)
returns text language sql stable security definer set search_path = '' as $$
  select case when exists (select 1 from private.reservas_anotadas a where a.estadia_id = p_id) then 'anotada' else 'alta' end;
$$;

create or replace function private.estadia_salida(p_id bigint)
returns date language sql stable security definer set search_path = '' as $$
  select case when e.noches is not null then private.estadia_llegada(e.id) + e.noches + private.estadia_noches_extra(e.id)
              when e.salida_conocida is not null then e.salida_conocida + private.estadia_noches_extra(e.id)
              else null end
    from private.estadias e where e.id = p_id;
$$;

create or replace function public.recepcion_reserva_nueva(p_clave text, p_habitacion text, p_monto numeric, p_moneda text, p_medio_pago int, p_fecha date, p_pago_hotel numeric default null, p_fecha_sena date default null, p_noches int default null, p_canal int default null, p_categoria int default null, p_huespedes int default null)
returns json language plpgsql security definer set search_path = '' as $$
declare
  r text;
  cfg private.checkin_config;
begin
  r := private.comprobar_recepcion(p_clave);
  if r <> 'ok' then
    return json_build_object('ok', false, 'error', r);
  end if;
  select * into cfg from private.checkin_config where id = 1;
  if not cfg.activo then
    return json_build_object('ok', false, 'error', 'no_disponible');
  end if;
  return private.estadia_crear(private.actor(p_clave), p_habitacion, p_monto, p_moneda, p_medio_pago, p_fecha, p_pago_hotel, p_fecha_sena, p_noches, p_canal, p_categoria, p_huespedes);
end;
$$;

create or replace function private.reserva_fila_json(p_tipo text, p_id bigint)
returns json language sql stable security definer set search_path = '' as $$
  select json_build_object(
    'clave', 'e' || e.id, 'tipo', 'estadia', 'id', e.id, 'numero', e.numero, 'habitacion', e.habitacion, 'titular', e.titular, 'anotada_id', a.id,
    'estado', case when e.anulada_en is not null then 'eliminada' when g.cant = 0 then 'sin_ingresos' when e.salio_en is not null then 'salio' else 'en_estadia' end,
    'registro', case when g.cant = 0 then null when e.cerrada_en is not null then 'cerrado' when g.cant >= e.huespedes_esperados then 'completo' else 'abierto' end,
    'con_checkin', g.cant, 'a_mano', g.manuales, 'esperados', e.huespedes_esperados, 'ingresaron', g.nombres,
    'llegada_prevista', a.fecha_ingreso, 'alta', e.creado, 'alta_por', e.cargado_por, 'ingreso_real', g.primero_real, 'ingreso_a_mano', g.primero_mano,
    'salio_en', e.salio_en, 'salio_por', e.salio_por, 'cerrada_en', e.cerrada_en, 'cerrada_por', e.cerrada_por,
    'salida', private.estadia_salida(e.id), 'salida_fuente', private.estadia_salida_fuente(e.id), 'noches', e.noches, 'noches_extra', private.estadia_noches_extra(e.id),
    'monto', e.monto, 'moneda', e.moneda, 'pago_hotel', e.pago_hotel, 'fecha_cobro', e.fecha_cobro, 'medio_pago', (select m.nombre from private.medios_pago m where m.id = e.medio_pago_id), 'canal', ca.nombre, 'canal_cobra', ca.cobra, 'categoria', cg.nombre,
    'extensiones', (select count(*)::int from private.estadia_extensiones x where x.estadia_id = e.id and x.anulada_en is null),
    'saldo_extensiones', (select coalesce(sum(x.monto - private.extension_cobrado(x.id)), 0) from private.estadia_extensiones x where x.estadia_id = e.id and x.anulada_en is null and x.cobertura = 'cobro'),
    'anulada_en', e.anulada_en, 'anulada_por', e.anulada_por, 'unificada_con', e.unificada_con, 'completado_en', e.completado_en, 'completado_por', e.completado_por)
    from private.estadias e
    left join private.catalogo ca on ca.id = e.canal_id
    left join private.catalogo cg on cg.id = e.categoria_id
    left join lateral (select a2.id, a2.fecha_ingreso from private.reservas_anotadas a2 where a2.estadia_id = e.id order by a2.id limit 1) a on true
    cross join lateral (select count(*)::int as cant, (count(*) filter (where c.origen = 'manual'))::int as manuales,
                               coalesce(json_agg(coalesce(nullif(btrim(concat_ws(' ', c.datos ->> 'nombre', c.datos ->> 'apellido')), ''), 'Sin nombre') order by c.id), '[]'::json) as nombres,
                               min(c.creado) filter (where c.origen = 'huesped') as primero_real, min(c.creado) filter (where c.origen = 'manual') as primero_mano
                          from private.checkins_activos c where c.estadia_id = e.id) g
   where p_tipo = 'e' and e.id = p_id
  union all
  select json_build_object(
    'clave', 'a' || a.id, 'tipo', 'anotada', 'id', a.id, 'numero', a.numero, 'habitacion', a.habitacion, 'titular', a.titular, 'anotada_id', a.id,
    'estado', case when a.cancelada_en is not null then 'cancelada' else 'pendiente' end, 'registro', null,
    'con_checkin', 0, 'a_mano', 0, 'esperados', a.huespedes_esperados, 'ingresaron', '[]'::json,
    'llegada_prevista', a.fecha_ingreso, 'alta', a.creado, 'alta_por', a.cargado_por, 'ingreso_real', null, 'ingreso_a_mano', null, 'salio_en', null, 'salio_por', null, 'cerrada_en', null, 'cerrada_por', null,
    'salida', a.fecha_ingreso + a.noches, 'salida_fuente', 'prevista', 'noches', a.noches, 'noches_extra', 0,
    'monto', null, 'moneda', null, 'pago_hotel', null, 'fecha_cobro', null, 'medio_pago', null, 'canal', ca.nombre, 'canal_cobra', ca.cobra, 'categoria', cg.nombre,
    'extensiones', 0, 'saldo_extensiones', 0, 'anulada_en', a.cancelada_en, 'anulada_por', a.cancelada_por, 'unificada_con', a.unificada_con, 'completado_en', null, 'completado_por', null)
    from private.reservas_anotadas a
    join private.catalogo ca on ca.id = a.canal_id
    left join private.catalogo cg on cg.id = a.categoria_id
   where p_tipo = 'a' and a.id = p_id and a.estadia_id is null;
$$;

create or replace function private.salida_json(p_id bigint)
returns json language sql stable security definer set search_path = '' as $$
  select json_build_object(
    'id', e.id, 'numero', e.numero, 'habitacion', e.habitacion, 'titular', e.titular,
    'llegada', l.llegada, 'llegada_fuente', private.estadia_llegada_fuente(e.id),
    'noches', e.noches, 'noches_extra', private.estadia_noches_extra(e.id),
    'noches_total', case when e.noches is null then null else e.noches + private.estadia_noches_extra(e.id) end,
    'salida', private.estadia_salida(e.id), 'salida_fuente', private.estadia_salida_fuente(e.id),
    'dias_para', private.estadia_salida(e.id) - (now() at time zone 'America/Argentina/Buenos_Aires')::date,
    'esperados', e.huespedes_esperados, 'con_checkin', g.cant, 'ingresaron', g.nombres,
    'monto', e.monto, 'moneda', e.moneda, 'pago_hotel', e.pago_hotel,
    'canal', ca.nombre, 'canal_cobra', ca.cobra, 'categoria', cg.nombre, 'medio_pago_id', e.medio_pago_id, 'medio_pago', m.nombre,
    'monto_extensiones', coalesce(x.monto, 0), 'cobrado_extensiones', coalesce(x.cobrado, 0), 'saldo_extensiones', coalesce(x.monto, 0) - coalesce(x.cobrado, 0),
    'extensiones', private.extensiones_json(e.id),
    'salio_en', e.salio_en, 'salio_por', e.salio_por, 'completado_en', e.completado_en, 'completado_por', e.completado_por)
    from private.estadias e
    join private.medios_pago m on m.id = e.medio_pago_id
    left join private.catalogo ca on ca.id = e.canal_id
    left join private.catalogo cg on cg.id = e.categoria_id
    cross join lateral (select private.estadia_llegada(e.id) as llegada) l
    cross join lateral (select count(*)::int as cant,
                               coalesce(json_agg(coalesce(nullif(btrim(concat_ws(' ', c.datos ->> 'nombre', c.datos ->> 'apellido')), ''), 'Sin nombre') order by c.id), '[]'::json) as nombres
                          from private.checkins_activos c where c.estadia_id = e.id) g
    left join lateral (select sum(x2.monto) as monto, sum(private.extension_cobrado(x2.id)) as cobrado
                         from private.estadia_extensiones x2 where x2.estadia_id = e.id and x2.anulada_en is null and x2.cobertura = 'cobro') x on true
   where e.id = p_id;
$$;

create or replace function public.recepcion_salida_marcar(p_clave text, p_id bigint, p_salio boolean default true)
returns json language plpgsql security definer set search_path = '' as $$
declare
  r text;
  cfg private.checkin_config;
  e private.estadias;
  v_actor jsonb;
  v_dueno boolean;
  v_quien text;
begin
  r := private.comprobar_recepcion(p_clave);
  if r <> 'ok' then
    return json_build_object('ok', false, 'error', r);
  end if;
  select * into cfg from private.checkin_config where id = 1;
  v_actor := private.actor(p_clave);
  v_dueno := coalesce((v_actor ->> 'dueno')::boolean, false);
  v_quien := coalesce(v_actor ->> 'alias', case when v_dueno then 'Dueño' else 'Recepción' end);
  select * into e from private.estadias where id = p_id for update;
  if not found then
    return json_build_object('ok', false, 'error', 'no_existe');
  end if;
  if e.anulada_en is not null then
    return json_build_object('ok', false, 'error', 'reserva_anulada');
  end if;
  if not v_dueno and not private.estadia_visible(e.id, cfg.dias_recepcion) then
    return json_build_object('ok', false, 'error', 'reserva_vencida');
  end if;
  if coalesce(p_salio, true) then
    if e.salio_en is null then
      update private.estadias set salio_en = now(), salio_por = v_quien where id = e.id;
      perform private.auditar(case when v_dueno then 'admin' else 'recepcion' end, 'salida_marcar', null, jsonb_build_object('estadia', e.id, 'numero', e.numero, 'por', v_quien));
    end if;
  elsif e.salio_en is not null then
    update private.estadias set salio_en = null, salio_por = null where id = e.id;
    perform private.auditar(case when v_dueno then 'admin' else 'recepcion' end, 'salida_desmarcar', null, jsonb_build_object('estadia', e.id, 'numero', e.numero, 'por', v_quien));
  end if;
  return json_build_object('ok', true);
end;
$$;

create or replace function private.cronologia_json(p_estadia bigint, p_anotada bigint, p_dueno boolean)
returns json language sql stable security definer set search_path = '' as $$
  with e as (select * from private.estadias where id = p_estadia),
       a as (select * from private.reservas_anotadas where id = coalesce(p_anotada, (select a2.id from private.reservas_anotadas a2 where a2.estadia_id = p_estadia order by a2.id limit 1))),
       ev(tipo, etiqueta, en, fecha, actor, detalle, orden, rango) as (
    select 'llegada_prevista', 'Llegada prevista (la fecha que se anotó)', null::timestamptz, a.fecha_ingreso, null::text, jsonb_build_object('noches', a.noches),
           (a.fecha_ingreso::timestamp at time zone 'America/Argentina/Buenos_Aires'), 10 from a
    union all select 'anotada_creada', 'Reserva anotada', a.creado, null::date, a.cargado_por, jsonb_build_object('titular', a.titular, 'numero', a.numero), a.creado, 20 from a
    union all select 'anotada_editada', 'Última corrección de la reserva anotada', a.editado_en, null::date, a.editado_por, '{}'::jsonb, a.editado_en, 25 from a where a.editado_en is not null
    union all select 'anotada_cancelada', 'Reserva anotada cancelada', a.cancelada_en, null::date, a.cancelada_por, '{}'::jsonb, a.cancelada_en, 28 from a where p_dueno and a.cancelada_en is not null
    union all select 'estadia_alta', case when exists (select 1 from a) then 'Alta de la estadía (se empezó el check-in)' else 'Reserva abierta en recepción (sin anotar antes)' end, e.creado, null::date, e.cargado_por,
           jsonb_build_object('numero', e.numero, 'esperados', e.huespedes_esperados), e.creado, 30 from e
    union all select 'sena', 'Seña cobrada antes (solo se sabe el día)', null::timestamptz, e.fecha_sena, null::text, jsonb_build_object('monto', e.monto - e.pago_hotel, 'moneda', e.moneda),
           (e.fecha_sena::timestamp at time zone 'America/Argentina/Buenos_Aires'), 35 from e where e.fecha_sena is not null and e.monto - e.pago_hotel > 0
    union all select case when coalesce((select ca.cobra from private.catalogo ca where ca.id = e.canal_id), true) then 'cobro_original' else 'sin_cobro' end,
           case when coalesce((select ca.cobra from private.catalogo ca where ca.id = e.canal_id), true) then 'Cobro original en el hotel (solo se sabe el día)' else 'Sin cobro en el hotel: se factura aparte' end,
           null::timestamptz, e.fecha_cobro, e.cargado_por,
           jsonb_build_object('monto', e.pago_hotel, 'total', e.monto, 'moneda', e.moneda, 'medio_pago', (select m.nombre from private.medios_pago m where m.id = e.medio_pago_id)),
           case when (e.creado at time zone 'America/Argentina/Buenos_Aires')::date = e.fecha_cobro then e.creado + interval '1 second' else (e.fecha_cobro::timestamp at time zone 'America/Argentina/Buenos_Aires') end, 40 from e
    union all select case when c.origen = 'manual' then 'ingreso_a_mano' else 'ingreso_real' end,
           case when c.origen = 'manual' then 'Check-in cargado a mano (la hora de carga, no la de la llegada)' else 'Ingreso real: check-in del huésped' end,
           c.creado, null::date, case when c.origen = 'manual' then c.cargado_por else c.habilitado_por end,
           jsonb_build_object('huesped', coalesce(nullif(btrim(concat_ws(' ', c.datos ->> 'nombre', c.datos ->> 'apellido')), ''), 'Sin nombre'), 'origen', c.origen, 'habilito', c.habilitado_por, 'quitado', c.quitado_en is not null),
           c.creado, 50
      from private.checkins c where c.estadia_id = p_estadia and (p_dueno or c.quitado_en is null)
    union all select 'huesped_quitado', 'Huésped eliminado', c.quitado_en, null::date, c.quitado_por, jsonb_build_object('huesped', coalesce(nullif(btrim(concat_ws(' ', c.datos ->> 'nombre', c.datos ->> 'apellido')), ''), 'Sin nombre')), c.quitado_en, 55
      from private.checkins c where p_dueno and c.estadia_id = p_estadia and c.quitado_en is not null
    union all select 'extension', 'Extensión de estadía', x.creado, null::date, x.cargado_por,
           jsonb_build_object('id', x.id, 'noches', x.noches, 'monto', x.monto, 'moneda', x.moneda, 'cobertura', x.cobertura, 'salida_anterior', x.salida_anterior, 'salida_nueva', x.salida_anterior + x.noches,
                              'nota', x.nota, 'anulada', x.anulada_en is not null), x.creado, 60
      from private.estadia_extensiones x where x.estadia_id = p_estadia
    union all select 'extension_deshecha', 'Extensión deshecha', x.anulada_en, null::date, x.anulada_por, jsonb_build_object('id', x.id, 'noches', x.noches), x.anulada_en, 62
      from private.estadia_extensiones x where x.estadia_id = p_estadia and x.anulada_en is not null
    union all select 'cobro_extension', 'Cobro de una extensión', c.cobrado_en, null::date, c.cargado_por,
           jsonb_build_object('id', c.id, 'extension', c.extension_id, 'monto', c.monto, 'moneda', c.moneda, 'medio_pago', m.nombre, 'registrado_en', c.creado, 'nota', c.nota, 'anulado', c.anulado_en is not null), c.cobrado_en, 65
      from private.estadia_cobros c join private.medios_pago m on m.id = c.medio_pago_id where c.estadia_id = p_estadia
    union all select 'cobro_anulado', 'Cobro de una extensión anulado', c.anulado_en, null::date, c.anulado_por, jsonb_build_object('id', c.id, 'extension', c.extension_id, 'monto', c.monto, 'moneda', c.moneda), c.anulado_en, 67
      from private.estadia_cobros c where c.estadia_id = p_estadia and c.anulado_en is not null
    union all select 'cierre_admin', 'Cierre administrativo del registro de huéspedes (no es la salida)', e.cerrada_en, null::date, e.cerrada_por, jsonb_build_object('esperados', e.huespedes_esperados), e.cerrada_en, 70 from e where e.cerrada_en is not null
    union all select 'salida', 'Salida efectiva (marcada por recepción)', e.salio_en, null::date, e.salio_por, '{}'::jsonb, e.salio_en, 80 from e where e.salio_en is not null
    union all select 'completado', 'Dato completado por el dueño', e.completado_en, null::date, e.completado_por, jsonb_build_object('noches', e.noches, 'salida_conocida', e.salida_conocida), e.completado_en, 85
      from e where e.completado_en is not null
    union all select 'eliminada', case when e.unificada_con is not null then 'Reserva unificada con otra (eliminada, se puede restaurar)' else 'Reserva eliminada (se puede restaurar)' end, e.anulada_en, null::date, e.anulada_por,
           jsonb_build_object('unificada_con', e.unificada_con), e.anulada_en, 90 from e where p_dueno and e.anulada_en is not null
    union all select 'reapertura', 'Se reabrió el registro de huéspedes', e.reabierta_en, null::date,
           (select coalesce(au.detalle ->> 'por', au.detalle ->> 'alias') from private.checkin_auditoria au where au.accion = 'reserva_reabrir' and au.detalle ->> 'estadia' = p_estadia::text order by abs(extract(epoch from au.en - e.reabierta_en)) limit 1),
           '{}'::jsonb, e.reabierta_en, 72 from e where e.reabierta_en is not null
    union all select au.accion,
           case au.accion when 'estadia_editar' then 'Se corrigió la reserva' when 'reserva_restaurar' then 'Reserva restaurada' when 'salida_desmarcar' then 'Se sacó la marca de salida'
                          when 'reserva_completar' then 'El dueño completó un dato' when 'huesped_estadia' then 'Se movió un huésped' else au.accion end,
           au.en, null::date, coalesce(au.detalle ->> 'por', au.detalle ->> 'alias'), au.detalle - 'estadia' - 'por' - 'alias', au.en, 95
      from private.checkin_auditoria au
     where au.detalle ->> 'estadia' = p_estadia::text and au.accion in ('estadia_editar', 'salida_desmarcar', 'reserva_completar', 'huesped_estadia') and (p_dueno or au.accion <> 'huesped_estadia')
    union all select 'reserva_restaurar', 'Reserva restaurada', au.en, null::date, coalesce(au.detalle ->> 'por', au.detalle ->> 'alias'), '{}'::jsonb, au.en, 96
      from private.checkin_auditoria au where p_dueno and au.accion = 'reserva_restaurar' and au.detalle ->> 'estadia' = p_estadia::text
  )
  select coalesce(json_agg(json_build_object('tipo', ev.tipo, 'etiqueta', ev.etiqueta, 'en', ev.en, 'fecha', ev.fecha, 'actor', ev.actor, 'detalle', ev.detalle) order by ev.orden, ev.rango), '[]'::json) from ev;
$$;

create or replace function private.push_enviar(p_tipo text, p_titulo text, p_cuerpo text, p_tag text, p_roles text[], p_excluir bigint default null, p_solo bigint default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  cfg private.push_config;
  v_subs jsonb;
  v_n int;
  v_cola bigint;
begin
  select * into cfg from private.push_config where id = 1;
  select coalesce(jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth,
                                                'url', case when s.rol = 'admin' then '#/admin' when p_tipo = 'anotada' then '#/recepcion/reservas' else '#/recepcion' end)), '[]'::jsonb), count(*)::int
    into v_subs, v_n
    from private.push_suscripciones s
    join private.sesiones x on x.token_hash = s.sesion_hash and x.revocada_en is null and x.vence > now()
   where (p_solo is not null and s.id = p_solo)
      or (p_solo is null and s.rol = any(p_roles) and s.usuario_id is distinct from p_excluir);
  if v_n = 0 then
    return;
  end if;
  -- limpieza: lo enviado hace más de 3 días y los celulares que no abren la app hace 45 días
  delete from private.push_cola where creado < now() - interval '3 days';
  delete from private.push_suscripciones where visto < now() - interval '45 days';
  insert into private.push_cola (tipo, titulo, cuerpo, destinos) values (p_tipo, left(p_titulo, 100), left(p_cuerpo, 250), v_n) returning id into v_cola;
  if cfg.url is not null and cfg.secreto is not null
     and exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'net' and p.proname = 'http_post') then
    execute 'select net.http_post(url := $1, headers := $2, body := $3, timeout_milliseconds := 10000)'
      using cfg.url, jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || cfg.secreto),
            jsonb_build_object('titulo', left(p_titulo, 100), 'cuerpo', left(p_cuerpo, 250), 'tag', p_tag, 'suscripciones', v_subs);
    update private.push_cola set enviado = true where id = v_cola;
  end if;
exception when others then
  null;
end;
$$;

create or replace function private.huesped_quitar(p_quien text, p_id bigint, p_quitar boolean)
returns json language plpgsql security definer set search_path = '' as $$
declare
  k private.checkins;
  e private.estadias;
begin
  select * into k from private.checkins where id = p_id for update;
  if not found then
    return json_build_object('ok', false, 'error', 'no_existe');
  end if;
  if p_quitar then
    if k.quitado_en is null then
      update private.checkins set quitado_en = now(), quitado_por = p_quien where id = p_id;
      if k.estadia_id is not null then
        perform private.estadia_reabrir(k.estadia_id);
      end if;
      perform private.auditar('admin', 'huesped_quitar', p_id, jsonb_build_object('estadia', k.estadia_id, 'por', p_quien));
    end if;
  elsif k.quitado_en is not null then
    if k.estadia_id is not null then
      select * into e from private.estadias where id = k.estadia_id;
      if e.anulada_en is not null then
        return json_build_object('ok', false, 'error', 'reserva_anulada');
      end if;
    end if;
    update private.checkins set quitado_en = null, quitado_por = null where id = p_id;
    if k.estadia_id is not null and not private.estadia_abierta(k.estadia_id) then
      perform private.estadia_cerrar_codigos(k.estadia_id);
    end if;
    perform private.auditar('admin', 'huesped_restaurar', p_id, jsonb_build_object('estadia', k.estadia_id, 'por', p_quien));
  end if;
  return json_build_object('ok', true);
end;
$$;

create or replace function public.admin_huesped_quitar(p_clave text, p_id bigint, p_quitar boolean default true)
returns json language plpgsql security definer set search_path = '' as $$
declare r text;
begin
  r := private.comprobar_clave(p_clave);
  if r <> 'ok' then
    return json_build_object('ok', false, 'error', r);
  end if;
  return private.huesped_quitar(coalesce(private.actor(p_clave) ->> 'alias', 'Dueño'), p_id, coalesce(p_quitar, true));
end;
$$;

drop function if exists public.recepcion_estadia_extender_moneda(text, bigint, int, numeric, text, int, text, text, boolean, timestamptz);
drop function if exists public.recepcion_reserva_nueva(text, text, numeric, text, integer, date, numeric, date, integer, integer, integer, integer, timestamp with time zone);
drop function if exists public.push_salidas_diarias(text, date);
drop function if exists public.admin_huesped_quitar_con_motivo(text, bigint, boolean, text);
drop function if exists public.recepcion_salida_corregir(text, bigint, boolean, text);
drop function if exists private.huesped_quitar(text, bigint, boolean, text);
drop function if exists private.recepcion_salida_marcar_core(text, bigint, boolean, text);
drop function if exists private.movimiento_recepcion_en_plazo(timestamptz, timestamptz);
drop function if exists private.estadia_crear_con_llegada(jsonb, text, numeric, text, int, date, numeric, date, int, int, int, int, timestamptz);
commit;
