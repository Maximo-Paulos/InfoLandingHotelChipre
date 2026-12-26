-- Edición por rol Dueño. No cambia configuración, reservas ni permisos de las RPC.
begin;

-- Consulta previa a la asignación. No expone huéspedes, fechas, cupos ni IDs.
create or replace function public.admin_habitacion_salida_hoy(p_clave text, p_habitacion text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  r text;
  hoy date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
begin
  r := private.comprobar_recepcion(p_clave);
  if r <> 'ok' then return json_build_object('ok',false,'error',r); end if;
  if private.actor(p_clave)->>'rol' is distinct from 'admin' then
    return json_build_object('ok',false,'error','sin_permiso');
  end if;
  return json_build_object('ok',true,'salida_hoy',exists (
    select 1 from private.estadias e
    where e.anulada_en is null and e.salio_en is not null
      and e.salio_en >= (hoy::timestamp at time zone 'America/Argentina/Buenos_Aires')
      and e.salio_en < ((hoy+1)::timestamp at time zone 'America/Argentina/Buenos_Aires')
      and upper(private.habitacion_normal(e.habitacion)) = upper(private.habitacion_normal(p_habitacion))
  ));
end;
$$;
revoke all on function public.admin_habitacion_salida_hoy(text,text) from public;
grant execute on function public.admin_habitacion_salida_hoy(text,text) to anon,authenticated;

create or replace function public.recepcion_estadia_habitacion_corregir(p_clave text, p_id bigint, p_habitacion text)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; v_actor jsonb;
begin
  r := private.comprobar_recepcion(p_clave);
  if r <> 'ok' then return json_build_object('ok', false, 'error', r); end if;
  v_actor := private.actor(p_clave);
  if coalesce(v_actor->>'rol','') <> 'admin' then return json_build_object('ok',false,'error','sin_permiso'); end if;
  return private.estadia_habitacion_corregir(v_actor ->> 'alias', (v_actor ->> 'rol' = 'admin'), p_id, p_habitacion);
end;
$$;

-- Las ocupaciones fechadas tienen controles independientes del piloto.
-- Solo una RPC que ya verificó el rol Dueño abre este ámbito. Cada marca
-- identifica una transacción y una sola reserva. No usa parámetros de sesión.
-- Se retira al terminar la escritura, incluso si el resultado es un error JSON.
-- Ante una excepción SQL, la misma transacción revierte tanto marca como edición.
create table private.correccion_dueno_en_curso (
  transaccion xid8 primary key,
  tipo text not null check (tipo in ('e','a')),
  reserva_id bigint not null
);
alter table private.correccion_dueno_en_curso enable row level security;
revoke all on private.correccion_dueno_en_curso from public,anon,authenticated;

create function private.correccion_dueno_iniciar(p_tipo text, p_id bigint)
returns void language sql security invoker set search_path = '' as $$
  insert into private.correccion_dueno_en_curso(transaccion,tipo,reserva_id)
    select pg_current_xact_id(), p_tipo, p_id
    from private.inventario_config where id=1 and habilitado is false for share;
$$;

create function private.correccion_dueno_activa(p_tipo text, p_id bigint)
returns boolean language sql security invoker set search_path = '' as $$
  select exists (select 1 from private.correccion_dueno_en_curso
    where transaccion=pg_current_xact_id_if_assigned() and tipo=p_tipo and reserva_id=p_id);
$$;

create function private.correccion_dueno_finalizar(p_tipo text, p_id bigint)
returns void language sql security invoker set search_path = '' as $$
  delete from private.correccion_dueno_en_curso
    where transaccion=pg_current_xact_id_if_assigned() and tipo=p_tipo and reserva_id=p_id;
$$;
revoke all on function private.correccion_dueno_iniciar(text,bigint),
  private.correccion_dueno_activa(text,bigint), private.correccion_dueno_finalizar(text,bigint)
  from public,anon,authenticated;

create or replace trigger inventario_fechado_estadias
before insert or update of habitacion,noche_operativa,llegada_real,noches,salida_conocida,salio_en,anulada_en on private.estadias
for each row when (new.editado_en is distinct from now() or not private.correccion_dueno_activa('e',new.id))
execute function private.inventario_ocupacion_validar_escritura();

-- La anotada ya convertida solo se sincroniza con su propia estadía.
-- Una pendiente se autoriza por su ID de anotada, nunca por el del destino.
create or replace trigger inventario_fechado_anotadas
before insert or update of habitacion,fecha_ingreso,noches,cancelada_en on private.reservas_anotadas
for each row when (new.editado_en is distinct from now() or not private.correccion_dueno_activa(case when new.estadia_id is null then 'a' else 'e' end, coalesce(new.estadia_id,new.id)))
execute function private.inventario_ocupacion_validar_escritura();

create or replace trigger anotadas_bloquear_reubicacion_pendiente
before update of estadia_id,habitacion,fecha_ingreso,noches on private.reservas_anotadas
for each row when (new.estadia_id is distinct from old.estadia_id or new.editado_en is distinct from now()
  or not private.correccion_dueno_activa(case when new.estadia_id is null then 'a' else 'e' end, coalesce(new.estadia_id,new.id)))
execute function private.inventario_anotada_bloquear_reubicacion();

create or replace function public.recepcion_anotada_guardar(p_clave text, p_id bigint, p_titular text, p_ingreso date, p_habitacion text, p_noches int, p_categoria int, p_canal int, p_huespedes int,
                                                             p_efectivo numeric, p_transferencia numeric default null, p_usd numeric default null, p_sena numeric default 0, p_fecha_sena date default null, p_nota text default null)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; resultado json;
begin
  r := private.comprobar_recepcion(p_clave);
  if r <> 'ok' then
    return json_build_object('ok', false, 'error', r);
  end if;
  if p_id is not null and coalesce(private.actor(p_clave)->>'rol','') <> 'admin' then return json_build_object('ok',false,'error','sin_permiso'); end if;
  if p_id is not null then perform private.correccion_dueno_iniciar('a',p_id); end if;
  resultado := private.anotada_guardar(private.actor(p_clave) ->> 'alias', (private.actor(p_clave) ->> 'rol' = 'admin'), p_id, p_titular, p_ingreso, p_habitacion, p_noches, p_categoria, p_canal, p_huespedes,
                                 p_efectivo, p_transferencia, p_usd, p_sena, p_fecha_sena, p_nota);
  if p_id is not null then perform private.correccion_dueno_finalizar('a',p_id); end if;
  return resultado;
end;
$$;

create or replace function public.admin_anotada_guardar(p_clave text, p_id bigint, p_titular text, p_ingreso date, p_habitacion text, p_noches int, p_categoria int, p_canal int, p_huespedes int,
                                                         p_efectivo numeric, p_transferencia numeric default null, p_usd numeric default null, p_sena numeric default 0, p_fecha_sena date default null, p_nota text default null)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; resultado json;
begin
  r := private.comprobar_clave(p_clave);
  if r <> 'ok' then
    return json_build_object('ok', false, 'error', r);
  end if;
  if p_id is not null then perform private.correccion_dueno_iniciar('a',p_id); end if;
  resultado := private.anotada_guardar(coalesce(private.actor(p_clave) ->> 'alias', 'Dueño'), true, p_id, p_titular, p_ingreso, p_habitacion, p_noches, p_categoria, p_canal, p_huespedes,
                                 p_efectivo, p_transferencia, p_usd, p_sena, p_fecha_sena, p_nota);
  if p_id is not null then perform private.correccion_dueno_finalizar('a',p_id); end if;
  return resultado;
end;
$$;

create or replace function private.estadia_habitacion_corregir(p_quien text, p_dueno boolean, p_id bigint, p_habitacion text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  v_anterior text;
  v_inventario boolean;
  v_motivo constant text := 'Corrección de habitación desde el editor de reservas';
  e private.estadias;
  v_habitacion text := private.habitacion_normal(p_habitacion);
  v_anotadas integer := 0;
begin
  if p_dueno is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  select * into e from private.estadias where id = p_id for update;
  if not found then return json_build_object('ok', false, 'error', 'no_existe'); end if;
  if e.anulada_en is not null then return json_build_object('ok', false, 'error', 'reserva_anulada'); end if;
  if v_habitacion is null or not private.habitacion_ok(v_habitacion) then
    return json_build_object('ok', false, 'error', 'habitacion_invalida');
  end if;
  -- Tras la salida, corregir la etiqueta que consume admin_reservas_historial.
  -- Conservar la habitación operativa, los check-ins y la evidencia de limpieza.
  if e.salio_en is not null then
    select coalesce((select h.habitacion_nueva from private.reserva_habitacion_historica h
      where h.estadia_id=e.id order by h.id desc limit 1),e.habitacion) into v_anterior;
    if v_anterior is distinct from v_habitacion then
      insert into private.reserva_habitacion_historica(estadia_id,habitacion_anterior,habitacion_nueva,actor,motivo)
        values(e.id,v_anterior,v_habitacion,p_quien,v_motivo);
      perform private.auditar('admin','reserva_habitacion_historica_corregir',null,
        jsonb_build_object('estadia',e.id,'habitacion_anterior',v_anterior,'habitacion_nueva',v_habitacion,
          'por',p_quien,'motivo',v_motivo));
    end if;
    return json_build_object('ok',true,'habitacion',v_habitacion,'habitacion_operativa',e.habitacion);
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
  -- Un padrón cargado no habilita el piloto. Con inventario activo se exige
  -- el movimiento físico auditado, incluso si faltan fechas o no hay padrón.
  select habilitado into strict v_inventario from private.inventario_config where id=1 for share;
  if v_inventario then
    if exists (select 1 from private.inventario_vinculaciones_iniciales where estadia_id=p_id) then
      return json_build_object('ok',false,'error','inventario_vinculo_activo_revisar');
    end if;
    return json_build_object('ok',false,'error','inventario_movimiento_requiere_operacion_owner');
  end if;

  perform private.correccion_dueno_iniciar('e',p_id);
  update private.estadias set habitacion = v_habitacion, editado_en = now(), editado_por = p_quien where id = p_id;
  update private.checkins set habitacion = v_habitacion, editado_en = now(), editado_por = p_quien where estadia_id = p_id and quitado_en is null;
  update private.reservas_anotadas
     set habitacion = v_habitacion, editado_en = now(), editado_por = p_quien
   where estadia_id = p_id and cancelada_en is null
     and private.habitacion_normal(habitacion) is distinct from v_habitacion;
  get diagnostics v_anotadas = row_count;
  perform private.correccion_dueno_finalizar('e',p_id);
  perform private.auditar('admin', 'estadia_editar', null,
    jsonb_build_object('estadia', p_id, 'campos', jsonb_build_array('habitacion'),
      'habitacion_anterior', e.habitacion, 'habitacion_nueva', v_habitacion,
      'reservas_anotadas_actualizadas', v_anotadas, 'por', p_quien));
  return json_build_object('ok', true, 'habitacion', v_habitacion,
    'reservas_anotadas_actualizadas', v_anotadas);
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
  -- En altas siguen siendo obligatorias. Un registro legado sin noches puede
  -- conservar el dato desconocido, pero no se admite borrar noches existentes.
  if (p_noches is null and (p_actual.id is null or p_actual.noches is not null)) or p_noches not between 1 and 365 then v_err := array_append(v_err, 'noches'); end if;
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

create or replace function private.estadia_editar(p_quien text, p_dueno boolean, p_id bigint, p_habitacion text, p_monto numeric, p_moneda text, p_medio_pago int, p_fecha date, p_pago_hotel numeric default null, p_fecha_sena date default null, p_noches int default null, p_canal int default null, p_categoria int default null, p_huespedes int default null)
returns json language plpgsql security definer set search_path = '' as $$
declare
  v_resultado json;
  e private.estadias;
  v jsonb;
  v_cambios text[] := array[]::text[];
begin
  if p_dueno is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  select * into e from private.estadias where id = p_id for update;
  if not found then
    return json_build_object('ok', false, 'error', 'no_existe');
  end if;
  if e.anulada_en is not null then return json_build_object('ok',false,'error','reserva_anulada'); end if;
  v := private.estadia_validar(p_habitacion, p_monto, p_moneda, p_medio_pago, p_fecha, p_pago_hotel, p_fecha_sena, p_noches, p_canal, p_categoria, p_huespedes, e);
  if not (v ->> 'ok')::boolean then
    return json_build_object('ok', false, 'error', 'datos_invalidos', 'campos', v -> 'campos');
  end if;
  -- Validar todo antes de la primera escritura. La corrección y los demás
  -- campos comparten transacción y bloqueo. Ningún retorno de error posterior.
  if e.salio_en is not null or private.habitacion_normal(v ->> 'habitacion') is distinct from private.habitacion_normal(e.habitacion) then
    v_resultado := private.estadia_habitacion_corregir(p_quien,p_dueno,p_id,v ->> 'habitacion');
    if not coalesce((v_resultado ->> 'ok')::boolean,false) then return v_resultado; end if;
  end if;
  if (v ->> 'huespedes')::int <> e.huespedes_esperados then v_cambios := array_append(v_cambios, 'huespedes'); end if;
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
    perform private.correccion_dueno_iniciar('e',p_id);
    update private.estadias set monto = (v ->> 'monto')::numeric, moneda = v ->> 'moneda', medio_pago_id = (v ->> 'medio')::int,
           fecha_cobro = p_fecha, pago_hotel = (v ->> 'pago')::numeric, fecha_sena = (v ->> 'fecha_sena')::date,
           noches = (v ->> 'noches')::int, canal_id = (v ->> 'canal')::int, categoria_id = (v ->> 'categoria')::int,
           huespedes_esperados = (v ->> 'huespedes')::int,
           editado_en = now(), editado_por = p_quien where id = p_id;
    perform private.correccion_dueno_finalizar('e',p_id);
    -- No reemplazar el medio propio de un check-in histórico o retirado.
    if (v ->> 'medio')::int is distinct from e.medio_pago_id then
      update private.checkins set medio_pago_id = (v ->> 'medio')::int where estadia_id = p_id
        and e.salio_en is null and quitado_en is null and medio_pago_id = e.medio_pago_id;
    end if;
    if e.salio_en is null and (v ->> 'huespedes')::int > e.huespedes_esperados and private.estadia_abierta(p_id) then
      -- El dueño sube la cantidad de huéspedes de una reserva ya completa: vuelve a estar abierta y recepción la ve de nuevo.
      update private.estadias set reabierta_en = now() where id = p_id;
    elsif e.salio_en is null and not private.estadia_abierta(p_id) then
      perform private.estadia_cerrar_codigos(p_id); -- bajó la cantidad y ya están todos: el código deja de servir
    end if;
    perform private.auditar('admin', 'estadia_editar', null,
      jsonb_build_object('estadia', p_id, 'campos', to_jsonb(v_cambios), 'por', p_quien));
  end if;
  return json_build_object('ok', true);
end;
$$;

-- Tanto admin_huespedes como recepcion_estado entregan esta reserva
-- dentro de la ficha. El registro de check-in conserva el cuarto original.
create or replace function private.estadia_json(p_id bigint, p_edicion_min int default null)
returns json language sql stable security definer set search_path = '' as $$
  select json_build_object(
    'id', e.id, 'numero', e.numero, 'habitacion', coalesce(h.habitacion_nueva,e.habitacion),
    'habitacion_operativa', e.habitacion, 'habitacion_historica', h.habitacion_nueva, 'salio_en', e.salio_en,
    'monto', e.monto, 'moneda', e.moneda, 'pago_hotel', e.pago_hotel, 'fecha_sena', e.fecha_sena,
    'noches', e.noches, 'noches_extra', private.estadia_noches_extra(e.id), 'noches_total', case when e.noches is null then null else e.noches + private.estadia_noches_extra(e.id) end,
    'llegada_real', e.llegada_real, 'llegada_real_por', e.cargado_por, 'noche_operativa', e.noche_operativa,
    'salida', private.estadia_salida(e.id), 'canal_id', e.canal_id, 'canal', ca.nombre, 'canal_cobra', ca.cobra, 'categoria_id', e.categoria_id, 'categoria', cg.nombre,
    'medio_pago_id', e.medio_pago_id, 'medio_pago', m.nombre, 'fecha_cobro', e.fecha_cobro,
    'esperados', e.huespedes_esperados, 'con_checkin', (select count(*)::int from private.checkins_activos c where c.estadia_id = e.id), 'anulada', e.anulada_en is not null,
    'cargado_por', e.cargado_por, 'creado', e.creado, 'titular', e.titular, 'nota', e.nota,
    'editable_seg', case when p_edicion_min is null then null
                         else greatest(0, floor(extract(epoch from (e.creado + make_interval(mins => p_edicion_min) - now()))))::int end)
    from private.estadias e
    join private.medios_pago m on m.id = e.medio_pago_id
    join private.catalogo ca on ca.id = e.canal_id
    left join private.catalogo cg on cg.id = e.categoria_id
    left join lateral (
      select h.habitacion_nueva from private.reserva_habitacion_historica h
      where e.salio_en is not null and h.estadia_id=e.id order by h.id desc limit 1
    ) h on true
   where e.id = p_id;
$$;
revoke all on function private.estadia_json(bigint,int) from public,anon,authenticated;

revoke all on function private.estadia_habitacion_corregir(text,boolean,bigint,text) from public,anon,authenticated;
revoke all on function private.estadia_editar(text,boolean,bigint,text,numeric,text,int,date,numeric,date,int,int,int,int) from public,anon,authenticated;
revoke all on function private.estadia_validar(text,numeric,text,int,date,numeric,date,int,int,int,int,private.estadias) from public,anon,authenticated;
commit;
