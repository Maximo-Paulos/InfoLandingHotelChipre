-- Base aislada para inventario, limpieza, mantenimiento y control de intervalo.
-- No carga habitaciones ni reservas. El interruptor queda apagado y la app actual
-- conserva sus RPC/lecturas hasta una futura integración explícita.
begin;

create table if not exists private.inventario_config (
  id int primary key check (id = 1),
  habilitado boolean not null default false,
  padron_confirmado boolean not null default false,
  reservas_revisadas boolean not null default false,
  cobertura_desde date,
  cobertura_hasta_exclusiva date,
  actualizado_en timestamptz not null default now(),
  actualizado_por text,
  check ((cobertura_desde is null and cobertura_hasta_exclusiva is null)
      or (cobertura_desde is not null and cobertura_hasta_exclusiva > cobertura_desde)),
  check (not habilitado or (padron_confirmado and reservas_revisadas
      and cobertura_desde is not null and cobertura_hasta_exclusiva is not null))
);
insert into private.inventario_config (id) values (1) on conflict (id) do nothing;
alter table private.inventario_config enable row level security;
revoke all on private.inventario_config from public, anon, authenticated;

create table if not exists private.habitaciones_fisicas (
  id bigint generated always as identity primary key,
  habitacion text not null check (length(btrim(habitacion)) between 1 and 12 and private.habitacion_ok(habitacion)),
  habitacion_key text generated always as (upper(private.habitacion_normal(habitacion))) stored,
  estado_operativo text not null default 'por_verificar'
    check (estado_operativo in ('por_verificar', 'ocupada', 'lista', 'falta_limpiar', 'fuera_servicio')),
  estado_desde timestamptz,
  estado_por text,
  creado timestamptz not null default now(),
  creado_por text,
  actualizado timestamptz not null default now(),
  actualizado_por text,
  unique (habitacion_key),
  check (estado_operativo = 'por_verificar' or (estado_desde is not null and nullif(btrim(estado_por), '') is not null))
);
create index if not exists habitaciones_fisicas_estado_idx on private.habitaciones_fisicas (estado_operativo, habitacion_key);
alter table private.habitaciones_fisicas enable row level security;
revoke all on private.habitaciones_fisicas from public, anon, authenticated;
comment on table private.habitaciones_fisicas is 'Padrón físico sin categoría comercial. Alta nueva siempre por_verificar.';
comment on column private.habitaciones_fisicas.habitacion_key is 'Clave normalizada solo para unicidad y bloqueos; no es categoría ni cupo.';

create or replace function private.inventario_auditar_habitacion()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_actor text; v_tipo text; v_anterior jsonb;
begin
  if tg_op = 'INSERT' then
    v_actor := coalesce(nullif(btrim(new.creado_por), ''), 'sistema');
    v_tipo := 'alta';
    v_anterior := null;
  else
    if new.habitacion is not distinct from old.habitacion
       and new.estado_operativo is not distinct from old.estado_operativo then return new; end if;
    v_actor := coalesce(nullif(btrim(new.actualizado_por), ''), 'sistema');
    v_tipo := case when new.estado_operativo is distinct from old.estado_operativo then 'estado' else 'padron' end;
    v_anterior := jsonb_build_object('habitacion', old.habitacion, 'estado', old.estado_operativo);
  end if;
  insert into private.habitaciones_eventos (habitacion_id,tipo,actor,rol,ocurrido_en,motivo,anterior,nuevo)
  values (new.id,v_tipo,v_actor,'sistema',coalesce(new.actualizado, new.creado, now()),
    case when v_tipo = 'alta' then 'Alta en padrón'
      when v_tipo = 'padron' then 'Modificación del padrón' else 'Cambio de estado operativo' end,
    v_anterior,jsonb_build_object('habitacion',new.habitacion,'estado',new.estado_operativo));
  return new;
end;
$$;
revoke all on function private.inventario_auditar_habitacion() from public, anon, authenticated;
drop trigger if exists habitaciones_fisicas_auditar on private.habitaciones_fisicas;
create trigger habitaciones_fisicas_auditar after insert or update on private.habitaciones_fisicas
for each row execute function private.inventario_auditar_habitacion();

create or replace function private.inventario_guardar_habitacion()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from private.inventario_config where id=1 and habilitado)
     and new.estado_operativo = 'por_verificar' then
    raise exception using errcode = 'P0001', message = 'inventario_padron_habilitado_requiere_verificar';
  end if;
  return new;
end;
$$;
revoke all on function private.inventario_guardar_habitacion() from public, anon, authenticated;
drop trigger if exists habitaciones_fisicas_guardar on private.habitaciones_fisicas;
create trigger habitaciones_fisicas_guardar before insert or update of estado_operativo on private.habitaciones_fisicas
for each row execute function private.inventario_guardar_habitacion();

create table if not exists private.habitaciones_mantenimiento (
  id bigint generated always as identity primary key,
  habitacion_id bigint not null references private.habitaciones_fisicas (id),
  inicia timestamptz not null,
  termina timestamptz,
  gravedad text not null check (gravedad in ('menor', 'grave')),
  bloquea_oferta boolean not null default false,
  detalle text not null check (length(btrim(detalle)) between 1 and 300),
  creado timestamptz not null default now(),
  creado_por text not null check (length(btrim(creado_por)) between 1 and 60),
  resuelto_en timestamptz,
  resuelto_por text,
  resolucion text,
  check (termina is null or termina > inicia),
  check ((resuelto_en is null and resuelto_por is null and resolucion is null)
      or (resuelto_en is not null and nullif(btrim(resuelto_por), '') is not null and nullif(btrim(resolucion), '') is not null)),
  check (not (gravedad = 'grave' and bloquea_oferta = false))
);
create index if not exists habitaciones_mantenimiento_abierto_idx on private.habitaciones_mantenimiento (habitacion_id, inicia, termina) where resuelto_en is null;
alter table private.habitaciones_mantenimiento enable row level security;
revoke all on private.habitaciones_mantenimiento from public, anon, authenticated;

create table if not exists private.habitaciones_limpiezas (
  id bigint generated always as identity primary key,
  habitacion_id bigint not null references private.habitaciones_fisicas (id),
  estadia_id bigint not null references private.estadias (id),
  salida_verificada_en timestamptz not null,
  limpiada_en timestamptz not null,
  limpiada_por text not null check (length(btrim(limpiada_por)) between 1 and 60),
  nota text check (nota is null or length(nota) <= 300),
  creado timestamptz not null default now(),
  unique (estadia_id),
  check (limpiada_en >= salida_verificada_en)
);
create index if not exists habitaciones_limpiezas_habitacion_idx on private.habitaciones_limpiezas (habitacion_id, limpiada_en desc);
alter table private.habitaciones_limpiezas enable row level security;
revoke all on private.habitaciones_limpiezas from public, anon, authenticated;

create table if not exists private.habitaciones_eventos (
  id bigint generated always as identity primary key,
  habitacion_id bigint not null references private.habitaciones_fisicas (id),
  tipo text not null check (tipo in ('alta', 'padron', 'estado', 'limpieza', 'mantenimiento', 'reserva')),
  actor text not null check (length(btrim(actor)) between 1 and 60),
  rol text not null check (rol in ('admin', 'recepcion', 'limpieza', 'mantenimiento', 'sistema')),
  ocurrido_en timestamptz not null default now(),
  motivo text check (motivo is null or length(motivo) <= 300),
  anterior jsonb,
  nuevo jsonb
);
create index if not exists habitaciones_eventos_habitacion_idx on private.habitaciones_eventos (habitacion_id, ocurrido_en desc, id desc);
alter table private.habitaciones_eventos enable row level security;
revoke all on private.habitaciones_eventos from public, anon, authenticated;

-- categoria_id es categoría comercial vendida; no es categoría física de la habitación.
comment on column private.estadias.categoria_id is 'Categoría comercial vendida de esta reserva; no describe la habitación física. Puede ser NULL en legado.';
comment on column private.reservas_anotadas.categoria_id is 'Categoría comercial vendida de esta reserva anotada; no describe la habitación física. Puede ser NULL en legado.';

-- Origen comercial es un dato propio de la reserva; el canal existente conserva su semántica
-- histórica de facturación (incluida obra social). No se adivina origen a partir del canal ni del cobro.
create table if not exists private.reserva_origenes (
  id smallint generated always as identity primary key,
  clave text not null unique check (clave in ('directo','booking','expedia','obra_social','otros')),
  nombre text not null unique,
  orden smallint not null unique
);
insert into private.reserva_origenes (clave,nombre,orden) values
  ('directo','Directo',1),('booking','Booking',2),('expedia','Expedia',3),
  ('obra_social','Obra social',4),('otros','Otros / no informado',5)
on conflict (clave) do nothing;
alter table private.reserva_origenes enable row level security;
revoke all on private.reserva_origenes from public, anon, authenticated;
alter table private.estadias add column if not exists origen_id smallint references private.reserva_origenes(id);
alter table private.reservas_anotadas add column if not exists origen_id smallint references private.reserva_origenes(id);
create index if not exists estadias_origen_idx on private.estadias (origen_id) where origen_id is not null;
create index if not exists anotadas_origen_idx on private.reservas_anotadas (origen_id) where origen_id is not null;
comment on column private.estadias.origen_id is 'Origen comercial explícito de la reserva. NULL en legados; nunca inferir desde canal_id ni medio_pago_id.';
comment on column private.reservas_anotadas.origen_id is 'Origen comercial explícito de la reserva. NULL en legados; nunca inferir desde canal_id ni facturación.';

create or replace function private.inventario_validar_intervalo(
  p_habitacion text,
  p_desde date,
  p_hasta date,
  p_excluir_estadia bigint default null,
  p_excluir_anotada bigint default null,
  p_permitir_ocupada boolean default false,
  p_reserva_futura boolean default false
)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  cfg private.inventario_config;
  h private.habitaciones_fisicas;
  v_key text := upper(private.habitacion_normal(p_habitacion));
  v_desde timestamptz;
  v_hasta timestamptz;
  v_otro_desde timestamptz;
  v_otro_hasta timestamptz;
  o record;
  ultimo record;
begin
  select * into cfg from private.inventario_config where id = 1;
  if not found or not cfg.habilitado then return 'inventario_apagado'; end if;
  if v_key is null or not private.habitacion_ok(p_habitacion) then return 'habitacion_invalida'; end if;
  if p_desde is null or p_hasta is null or p_hasta <= p_desde then return 'intervalo_invalido'; end if;
  if cfg.cobertura_desde is null or cfg.cobertura_hasta_exclusiva is null
     or p_desde < cfg.cobertura_desde or p_hasta > cfg.cobertura_hasta_exclusiva then
    return 'cobertura_desconocida';
  end if;

  -- Serializa esta decisión con altas y cambios de habitación que usan el mismo lock transaccional.
  perform private.habitacion_bloquear(v_key);
  select * into h from private.habitaciones_fisicas where habitacion_key = v_key;
  if not found then return 'habitacion_desconocida'; end if;
  if h.estado_operativo = 'por_verificar' then return 'estado_desconocido'; end if;
  if h.estado_operativo = 'fuera_servicio' then return 'fuera_servicio'; end if;
  if not p_reserva_futura then
    if h.estado_operativo = 'falta_limpiar' then return 'limpieza_pendiente'; end if;
    if h.estado_operativo <> 'lista' and not (p_permitir_ocupada and h.estado_operativo = 'ocupada') then
      return 'estado_no_disponible';
    end if;
  elsif h.estado_operativo not in ('lista','ocupada','falta_limpiar') then
    return 'estado_no_disponible';
  end if;

  v_desde := (p_desde + time '14:00') at time zone 'America/Argentina/Buenos_Aires';
  v_hasta := (p_hasta + time '10:00') at time zone 'America/Argentina/Buenos_Aires';
  if exists (
    select 1 from private.habitaciones_mantenimiento m
     where m.habitacion_id = h.id and m.resuelto_en is null and m.bloquea_oferta
       and m.inicia < v_hasta
  ) then return 'mantenimiento'; end if;

  -- Un estado «lista» viejo no anula una salida real posterior: cada último checkout debe tener limpieza propia.
  select e.id, e.salio_en into ultimo
    from private.estadias e
   where e.anulada_en is null and e.salio_en is not null
     and upper(private.habitacion_normal(e.habitacion)) = v_key
   order by e.salio_en desc, e.id desc limit 1;
  if not p_reserva_futura and found and not exists (
    select 1 from private.habitaciones_limpiezas l
     where l.estadia_id = ultimo.id and l.salida_verificada_en = ultimo.salio_en and l.limpiada_en >= ultimo.salio_en
  ) then return 'limpieza_pendiente'; end if;

  for o in
    select e.id, e.salio_en,
           coalesce(e.noche_operativa, a.fecha_ingreso,
             (e.llegada_real at time zone 'America/Argentina/Buenos_Aires')::date) as llegada,
           private.estadia_salida(e.id) as salida
      from private.estadias e
      left join private.reservas_anotadas a on a.estadia_id = e.id
     where e.id is distinct from p_excluir_estadia and e.anulada_en is null
       and upper(private.habitacion_normal(e.habitacion)) = v_key
  loop
    if o.llegada is null or (o.salida is null and o.salio_en is null) then return 'fecha_desconocida'; end if;
    v_otro_desde := (o.llegada + time '14:00') at time zone 'America/Argentina/Buenos_Aires';
    v_otro_hasta := case when o.salio_en is not null then o.salio_en
      else (o.salida + time '10:00') at time zone 'America/Argentina/Buenos_Aires' end;
    if v_otro_desde < v_hasta and v_desde < v_otro_hasta then return 'reserva_conflicto'; end if;
  end loop;

  for o in
    select a.id, a.fecha_ingreso, a.noches
      from private.reservas_anotadas a
     where a.id is distinct from p_excluir_anotada and a.cancelada_en is null and a.estadia_id is null
       and upper(private.habitacion_normal(a.habitacion)) = v_key
  loop
    if o.fecha_ingreso is null or o.noches is null or o.noches <= 0 then return 'fecha_desconocida'; end if;
    v_otro_desde := (o.fecha_ingreso + time '14:00') at time zone 'America/Argentina/Buenos_Aires';
    v_otro_hasta := (o.fecha_ingreso + o.noches + time '10:00') at time zone 'America/Argentina/Buenos_Aires';
    if v_otro_desde < v_hasta and v_desde < v_otro_hasta then return 'reserva_conflicto'; end if;
  end loop;
  return 'ok';
end;
$$;
revoke all on function private.inventario_validar_intervalo(text, date, date, bigint, bigint, boolean, boolean) from public, anon, authenticated;

create or replace function private.inventario_validar_reserva()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  cfg private.inventario_config;
  v_desde date;
  v_hasta date;
  v_extra int := 0;
  v_resultado text;
  v_excluir bigint := null;
  v_permitir_ocupada boolean := false;
begin
  select * into cfg from private.inventario_config where id = 1;
  if not found or not cfg.habilitado then return new; end if;
  if tg_table_name = 'estadias' then
    if new.anulada_en is not null then return new; end if;
    if tg_op = 'UPDATE' and upper(private.habitacion_normal(new.habitacion))
       is distinct from upper(private.habitacion_normal(old.habitacion)) then
      raise exception using errcode = 'P0001', message = 'inventario_reubicacion_atomica_no_disponible';
    end if;
    select coalesce(new.noche_operativa, a.fecha_ingreso,
             (new.llegada_real at time zone 'America/Argentina/Buenos_Aires')::date)
      into v_desde
      from (select 1) seed left join private.reservas_anotadas a on a.estadia_id = new.id;
    if tg_op = 'UPDATE' then
      v_excluir := new.id;
      v_extra := private.estadia_noches_extra(new.id);
      v_permitir_ocupada := upper(private.habitacion_normal(new.habitacion)) = upper(private.habitacion_normal(old.habitacion));
    end if;
    v_hasta := coalesce(v_desde + new.noches + v_extra, new.salida_conocida + v_extra);
    if v_desde is null or v_hasta is null then
      raise exception using errcode = 'P0001', message = 'inventario_fecha_desconocida';
    end if;
    v_resultado := private.inventario_validar_intervalo(new.habitacion, v_desde, v_hasta, v_excluir, null, v_permitir_ocupada, false);
  else
    if new.cancelada_en is not null then return new; end if;
    if new.estadia_id is not null then return new; end if;
    v_desde := new.fecha_ingreso;
    v_hasta := new.fecha_ingreso + new.noches;
    if tg_op = 'UPDATE' then v_excluir := new.id; end if;
    v_resultado := private.inventario_validar_intervalo(new.habitacion, v_desde, v_hasta, null, v_excluir, false, true);
  end if;
  if v_resultado <> 'ok' then
    raise exception using errcode = 'P0001', message = 'inventario_' || v_resultado;
  end if;
  return new;
end;
$$;
revoke all on function private.inventario_validar_reserva() from public, anon, authenticated;
drop trigger if exists estadias_inventario_validar on private.estadias;
create trigger estadias_inventario_validar before insert or update of habitacion, noche_operativa, llegada_real, noches, salida_conocida, anulada_en on private.estadias
for each row execute function private.inventario_validar_reserva();
drop trigger if exists anotadas_inventario_validar on private.reservas_anotadas;
create trigger anotadas_inventario_validar before insert or update of habitacion, fecha_ingreso, noches, cancelada_en on private.reservas_anotadas
for each row execute function private.inventario_validar_reserva();

create or replace function private.inventario_sincronizar_estadia()
returns trigger language plpgsql security definer set search_path = '' as $$
declare cfg private.inventario_config; v_room private.habitaciones_fisicas; v_actor text;
begin
  select * into cfg from private.inventario_config where id=1;
  if not found or not cfg.habilitado then return new; end if;
  if tg_op = 'INSERT' and new.anulada_en is null and new.salio_en is null then
    v_actor := coalesce(nullif(btrim(new.cargado_por), ''), 'sistema');
    perform private.habitacion_bloquear(new.habitacion);
    select * into v_room from private.habitaciones_fisicas
      where habitacion_key=upper(private.habitacion_normal(new.habitacion)) for update;
    if not found then raise exception using errcode='P0001', message='inventario_habitacion_desconocida'; end if;
    update private.habitaciones_fisicas set estado_operativo='ocupada',estado_desde=now(),estado_por=v_actor,
      actualizado=now(),actualizado_por=v_actor where id=v_room.id;
  elsif tg_op = 'UPDATE' and old.salio_en is null and new.salio_en is not null and new.anulada_en is null then
    v_actor := coalesce(nullif(btrim(new.salio_por), ''), nullif(btrim(new.cargado_por), ''), 'sistema');
    perform private.habitacion_bloquear(new.habitacion);
    select * into v_room from private.habitaciones_fisicas
      where habitacion_key=upper(private.habitacion_normal(new.habitacion)) for update;
    if not found then raise exception using errcode='P0001', message='inventario_habitacion_desconocida'; end if;
    update private.habitaciones_fisicas set estado_operativo='falta_limpiar',estado_desde=new.salio_en,estado_por=v_actor,
      actualizado=now(),actualizado_por=v_actor where id=v_room.id;
  end if;
  return new;
end;
$$;
revoke all on function private.inventario_sincronizar_estadia() from public, anon, authenticated;
drop trigger if exists estadias_inventario_estado on private.estadias;
create trigger estadias_inventario_estado after insert or update of salio_en on private.estadias
for each row execute function private.inventario_sincronizar_estadia();

create or replace function private.inventario_validar_extension()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  e private.estadias;
  v_salida date;
  v_resultado text;
begin
  select * into e from private.estadias where id = new.estadia_id for update;
  if not found then raise exception using errcode = 'P0001', message = 'inventario_estadia_no_existe'; end if;
  if e.anulada_en is not null or e.salio_en is not null then raise exception using errcode = 'P0001', message = 'inventario_estadia_cerrada'; end if;
  v_salida := private.estadia_salida(e.id);
  if v_salida is null then raise exception using errcode = 'P0001', message = 'inventario_salida_desconocida'; end if;
  v_resultado := private.inventario_validar_intervalo(e.habitacion, v_salida, v_salida + new.noches, e.id, null, true, false);
  if v_resultado <> 'ok' then raise exception using errcode = 'P0001', message = 'inventario_' || v_resultado; end if;
  return new;
end;
$$;
revoke all on function private.inventario_validar_extension() from public, anon, authenticated;
drop trigger if exists extension_inventario_validar on private.estadia_extensiones;
create trigger extension_inventario_validar before insert on private.estadia_extensiones
for each row execute function private.inventario_validar_extension();

create or replace function private.inventario_validar_limpieza()
returns trigger language plpgsql security definer set search_path = '' as $$
declare e private.estadias; h private.habitaciones_fisicas;
begin
  select * into e from private.estadias where id = new.estadia_id for update;
  if not found or e.salio_en is null then raise exception using errcode = 'P0001', message = 'limpieza_salida_no_confirmada'; end if;
  select * into h from private.habitaciones_fisicas where id = new.habitacion_id for update;
  if not found or h.habitacion_key <> upper(private.habitacion_normal(e.habitacion)) then
    raise exception using errcode = 'P0001', message = 'limpieza_habitacion_no_coincide';
  end if;
  if new.salida_verificada_en <> e.salio_en or new.limpiada_en < e.salio_en then
    raise exception using errcode = 'P0001', message = 'limpieza_anterior_a_salida';
  end if;
  return new;
end;
$$;
revoke all on function private.inventario_validar_limpieza() from public, anon, authenticated;
drop trigger if exists habitaciones_limpiezas_validar on private.habitaciones_limpiezas;
create trigger habitaciones_limpiezas_validar before insert on private.habitaciones_limpiezas
for each row execute function private.inventario_validar_limpieza();

create or replace function private.inventario_registrar_limpieza()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_anterior text; v_bloquea boolean; v_siguiente text; v_aplica boolean;
begin
  select estado_operativo into v_anterior from private.habitaciones_fisicas where id = new.habitacion_id for update;
  select not exists (select 1 from private.estadias e where e.id <> new.estadia_id
    and e.anulada_en is null and upper(private.habitacion_normal(e.habitacion)) =
      (select habitacion_key from private.habitaciones_fisicas where id=new.habitacion_id)
    and (e.salio_en is null or (e.salio_en,e.id) > (new.salida_verificada_en,new.estadia_id))) into v_aplica;
  select exists (select 1 from private.habitaciones_mantenimiento m where m.habitacion_id = new.habitacion_id
    and m.resuelto_en is null and m.bloquea_oferta and m.inicia <= new.limpiada_en) into v_bloquea;
  v_siguiente := case when not v_aplica then v_anterior when v_bloquea then 'fuera_servicio' else 'lista' end;
  if v_aplica then
    update private.habitaciones_fisicas set estado_operativo = v_siguiente, estado_desde = new.limpiada_en,
      estado_por = new.limpiada_por, actualizado = now(), actualizado_por = new.limpiada_por where id = new.habitacion_id;
  end if;
  insert into private.habitaciones_eventos (habitacion_id, tipo, actor, rol, ocurrido_en, motivo, anterior, nuevo)
    values (new.habitacion_id, 'limpieza', new.limpiada_por, 'limpieza', new.limpiada_en,
      case when v_aplica then 'Salida verificada; limpieza posterior' else 'Limpieza histórica; estado actual sin cambio' end,
      jsonb_build_object('estado', v_anterior), jsonb_build_object('estado', v_siguiente, 'estadia', new.estadia_id));
  return new;
end;
$$;
revoke all on function private.inventario_registrar_limpieza() from public, anon, authenticated;
drop trigger if exists habitaciones_limpiezas_registrar on private.habitaciones_limpiezas;
create trigger habitaciones_limpiezas_registrar after insert on private.habitaciones_limpiezas
for each row execute function private.inventario_registrar_limpieza();

create or replace function private.inventario_mantenimiento_estado()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_room_id bigint; v_actor text;
begin
  if tg_op = 'INSERT' then
    v_room_id := new.habitacion_id;
    v_actor := new.creado_por;
  else
    v_room_id := new.habitacion_id;
    v_actor := coalesce(new.resuelto_por, new.creado_por);
  end if;
  if tg_op = 'INSERT' and new.bloquea_oferta and new.inicia <= now()
     and (new.termina is null or now() < new.termina) then
    update private.habitaciones_fisicas set estado_operativo = 'fuera_servicio', estado_desde = now(),
      estado_por = v_actor, actualizado = now(), actualizado_por = v_actor where id = v_room_id;
  end if;
  if tg_op = 'INSERT' then
    insert into private.habitaciones_eventos (habitacion_id, tipo, actor, rol, ocurrido_en, motivo, anterior, nuevo)
      values (v_room_id, 'mantenimiento', v_actor, 'mantenimiento', new.creado, new.detalle,
        jsonb_build_object('estado', 'sin_cambio'),
        jsonb_build_object('bloquea', new.bloquea_oferta, 'inicia', new.inicia, 'termina', new.termina,
          'gravedad', new.gravedad, 'id', new.id));
  elsif tg_op = 'UPDATE' and old.resuelto_en is null and new.resuelto_en is not null and old.bloquea_oferta then
    if old.inicia <= now() then
      if exists (select 1 from private.habitaciones_mantenimiento m where m.habitacion_id = v_room_id
        and m.id <> new.id and m.resuelto_en is null and m.bloquea_oferta and m.inicia <= now()) then
        update private.habitaciones_fisicas set estado_operativo = 'fuera_servicio', estado_desde = now(),
          estado_por = v_actor, actualizado = now(), actualizado_por = v_actor where id = v_room_id;
      else
        -- Resolver un mantenimiento ya iniciado no prueba limpieza: requiere un nuevo evento de limpieza.
        update private.habitaciones_fisicas set estado_operativo = 'falta_limpiar', estado_desde = now(),
          estado_por = v_actor, actualizado = now(), actualizado_por = v_actor where id = v_room_id;
      end if;
    end if;
    insert into private.habitaciones_eventos (habitacion_id, tipo, actor, rol, ocurrido_en, motivo, anterior, nuevo)
      values (v_room_id, 'mantenimiento', v_actor, 'mantenimiento', new.resuelto_en, coalesce(new.resolucion, new.detalle),
        jsonb_build_object('bloqueo', 'abierto'), jsonb_build_object('bloqueo', 'resuelto', 'id', new.id));
  end if;
  return new;
end;
$$;
revoke all on function private.inventario_mantenimiento_estado() from public, anon, authenticated;
drop trigger if exists habitaciones_mantenimiento_estado on private.habitaciones_mantenimiento;
create trigger habitaciones_mantenimiento_estado after insert or update of resuelto_en on private.habitaciones_mantenimiento
for each row execute function private.inventario_mantenimiento_estado();

create or replace function private.inventario_config_validar()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.habilitado then
    if not new.padron_confirmado or not new.reservas_revisadas or new.cobertura_desde is null or new.cobertura_hasta_exclusiva is null then
      raise exception using errcode = 'P0001', message = 'inventario_requiere_reconciliacion';
    end if;
    if not exists (select 1 from private.habitaciones_fisicas) or exists (
      select 1 from private.habitaciones_fisicas where estado_operativo = 'por_verificar'
    ) then raise exception using errcode = 'P0001', message = 'inventario_habitaciones_pendientes'; end if;
    new.actualizado_en := now();
  end if;
  return new;
end;
$$;
revoke all on function private.inventario_config_validar() from public, anon, authenticated;
drop trigger if exists inventario_config_validar on private.inventario_config;
create trigger inventario_config_validar before insert or update on private.inventario_config
for each row execute function private.inventario_config_validar();

commit;
