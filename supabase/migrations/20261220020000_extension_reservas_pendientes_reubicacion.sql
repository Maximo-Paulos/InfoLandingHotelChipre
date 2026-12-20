-- Keep an ordinary night extension atomic while recording affected incoming
-- reservations for an owner decision. Never move/cancel an incoming booking,
-- change its dates, create a check-in, or alter any payment.
begin;

create table if not exists private.inventario_reubicaciones_pendientes (
  id bigint generated always as identity primary key,
  reserva_anotada_id bigint not null references private.reservas_anotadas(id) on delete restrict,
  estadia_id bigint not null references private.estadias(id) on delete restrict,
  extension_id bigint not null references private.estadia_extensiones(id) on delete restrict,
  habitacion_origen text not null,
  fecha_ingreso date not null,
  noches int not null check (noches between 1 and 365),
  estado text not null default 'pendiente' check (estado in ('pendiente','reubicada','cancelada')),
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  resuelto_en timestamptz,
  actor text,
  motivo text,
  habitacion_destino text,
  constraint inventario_reubicaciones_pendientes_resolucion_check check (
    (estado='pendiente' and resuelto_en is null and habitacion_destino is null)
    or (estado<>'pendiente' and resuelto_en is not null)
  )
);
create unique index if not exists inventario_reubicaciones_una_pendiente_por_anotada
  on private.inventario_reubicaciones_pendientes(reserva_anotada_id) where estado='pendiente';
create index if not exists inventario_reubicaciones_pendientes_fecha_idx
  on private.inventario_reubicaciones_pendientes(estado,fecha_ingreso,id);
alter table private.inventario_reubicaciones_pendientes enable row level security;
revoke all on private.inventario_reubicaciones_pendientes from public,anon,authenticated;
comment on table private.inventario_reubicaciones_pendientes is
  'Owner workflow for incoming annotated reservations whose room was consumed by a confirmed extension. The original assignment is retained as provenance; check-in is blocked until owner reassignment.';

create table if not exists private.inventario_reubicacion_avisos (
  reubicacion_id bigint not null references private.inventario_reubicaciones_pendientes(id) on delete restrict,
  fecha_local date not null,
  creado_en timestamptz not null default now(),
  primary key(reubicacion_id,fecha_local)
);
alter table private.inventario_reubicacion_avisos enable row level security;
revoke all on private.inventario_reubicacion_avisos from public,anon,authenticated;

-- The exception is intentionally narrow: the requested extension may cross
-- one or more unlinked incoming annotations, but it may never overlap another
-- active stay, an unknown interval, a room block, or maintenance.
create or replace function private.inventario_extension_solo_anotadas(p_estadia_id bigint,p_desde date,p_noches int)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare e private.estadias; v_ini timestamptz; v_fin timestamptz; v_otro_fin timestamptz; o record;
begin
  if p_desde is null or p_noches is null or p_noches not between 1 and 60 then return false; end if;
  select * into e from private.estadias where id=p_estadia_id;
  if not found or e.anulada_en is not null or e.salio_en is not null then return false; end if;
  v_ini:=(p_desde+time '14:00') at time zone 'America/Argentina/Buenos_Aires';
  v_fin:=(p_desde+p_noches+time '10:00') at time zone 'America/Argentina/Buenos_Aires';
  if not exists(select 1 from private.reservas_anotadas a
      where a.cancelada_en is null and a.estadia_id is null
        and upper(private.habitacion_normal(a.habitacion))=upper(private.habitacion_normal(e.habitacion))
        and a.fecha_ingreso is not null and a.noches between 1 and 365
        and (a.fecha_ingreso+time '14:00') at time zone 'America/Argentina/Buenos_Aires' < v_fin
        and v_ini < (a.fecha_ingreso+a.noches+time '10:00') at time zone 'America/Argentina/Buenos_Aires') then
    return false;
  end if;
  for o in
    select x.id,x.salio_en,private.estadia_llegada(x.id) llegada,private.estadia_salida(x.id) salida
    from private.estadias x
    where x.id<>e.id and x.anulada_en is null
      and upper(private.habitacion_normal(x.habitacion))=upper(private.habitacion_normal(e.habitacion))
  loop
    if o.llegada is null or (o.salio_en is null and o.salida is null) then return false; end if;
    v_otro_fin:=case when o.salio_en is not null then o.salio_en
      else (o.salida+coalesce(private.estadia_hora_salida(o.id),time '10:00')) at time zone 'America/Argentina/Buenos_Aires' end;
    if (o.llegada+time '14:00') at time zone 'America/Argentina/Buenos_Aires' < v_fin and v_ini < v_otro_fin then
      return false;
    end if;
  end loop;
  return true;
end;
$$;
revoke all on function private.inventario_extension_solo_anotadas(bigint,date,int) from public,anon,authenticated;

-- Preserve all current inventory and half-day checks. Only a regular night
-- extension can defer a collision, and only when every collision is an
-- unlinked incoming annotation. Half-day behavior remains unchanged.
create or replace function private.inventario_validar_extension()
returns trigger language plpgsql security definer set search_path = '' as $$
declare e private.estadias; cfg private.inventario_config; v_salida date; v_resultado text;
  h private.habitaciones_fisicas; v_desde timestamptz; v_hasta timestamptz;
begin
  select * into cfg from private.inventario_config where id=1;
  if not coalesce(cfg.habilitado,false) then return new; end if;
  select * into e from private.estadias where id=new.estadia_id for update;
  if not found then raise exception using errcode='P0001',message='inventario_estadia_no_existe'; end if;
  if e.anulada_en is not null or e.salio_en is not null then raise exception using errcode='P0001',message='inventario_estadia_cerrada'; end if;
  v_salida:=private.estadia_salida(e.id);
  if v_salida is null then raise exception using errcode='P0001',message='inventario_salida_desconocida'; end if;
  if new.tipo='media_jornada' then
    select * into h from private.habitaciones_fisicas where habitacion_key=upper(private.habitacion_normal(e.habitacion));
    if not found then raise exception using errcode='P0001',message='inventario_habitacion_desconocida'; end if;
    if h.estado_operativo='por_verificar' then raise exception using errcode='P0001',message='inventario_estado_desconocido'; end if;
    if h.estado_operativo='fuera_servicio' then raise exception using errcode='P0001',message='inventario_fuera_servicio'; end if;
    if h.estado_operativo<>'ocupada' then raise exception using errcode='P0001',message='inventario_habitacion_no_ocupada'; end if;
    if cfg.cobertura_desde is null or cfg.cobertura_hasta_exclusiva is null or new.salida_anterior<cfg.cobertura_desde or new.salida_anterior>=cfg.cobertura_hasta_exclusiva then
      raise exception using errcode='P0001',message='inventario_cobertura_desconocida'; end if;
    v_desde:=(new.salida_anterior+coalesce(new.salida_hora_anterior,time '10:00')) at time zone 'America/Argentina/Buenos_Aires';
    v_hasta:=(new.salida_anterior+new.salida_hora) at time zone 'America/Argentina/Buenos_Aires';
    if exists(select 1 from private.habitaciones_mantenimiento m where m.habitacion_id=h.id and m.resuelto_en is null and m.bloquea_oferta
      and m.inicia<v_hasta and (m.termina is null or m.termina>v_desde)) then raise exception using errcode='P0001',message='inventario_mantenimiento'; end if;
    return new;
  end if;
  if new.salida_anterior is distinct from v_salida then raise exception using errcode='P0001',message='inventario_salida_desconocida'; end if;
  v_resultado:=private.inventario_validar_intervalo(e.habitacion,v_salida,v_salida+new.noches,e.id,null,true,false);
  if v_resultado='reserva_conflicto'
     and private.inventario_extension_solo_anotadas(e.id,v_salida,new.noches) then
    return new;
  end if;
  if v_resultado<>'ok' then raise exception using errcode='P0001',message='inventario_'||v_resultado; end if;
  return new;
end;
$$;
revoke all on function private.inventario_validar_extension() from public,anon,authenticated;

-- Keep the media-jornada validator aligned when its separate pilot is enabled.
-- It still rejects conflicts for half-days; the pending exception is for nights only.
create or replace function private.media_jornada_validar_extension()
returns trigger language plpgsql security definer set search_path = '' as $$
declare c private.media_jornada_config; e private.estadias; v_desde timestamptz; v_hasta timestamptz; v_error text;
begin
  select * into c from private.media_jornada_config where id=1;
  if not coalesce(c.habilitada,false) then return new; end if;
  select * into e from private.estadias where id=new.estadia_id for update;
  if not found or e.anulada_en is not null or e.salio_en is not null then raise exception using errcode='P0001',message='jornada_estadia_cerrada'; end if;
  if new.salida_anterior is null then raise exception using errcode='P0001',message='jornada_fecha_desconocida'; end if;
  perform private.habitacion_bloquear(e.habitacion);
  if new.tipo='media_jornada' then
    if new.salida_anterior<>private.media_jornada_hoy() then raise exception using errcode='P0001',message='jornada_solo_checkout_hoy'; end if;
    v_desde:=(new.salida_anterior+time '10:00') at time zone 'America/Argentina/Buenos_Aires';
    v_hasta:=(new.salida_anterior+new.salida_hora) at time zone 'America/Argentina/Buenos_Aires';
  else
    v_desde:=(new.salida_anterior+coalesce(private.estadia_hora_salida(e.id),time '10:00')) at time zone 'America/Argentina/Buenos_Aires';
    v_hasta:=(new.salida_anterior+new.noches+time '10:00') at time zone 'America/Argentina/Buenos_Aires';
  end if;
  v_error:=private.media_jornada_conflicto(e.habitacion,v_desde,v_hasta,e.id);
  if v_error='jornada_reserva_conflicto' and new.tipo='noche'
     and private.inventario_extension_solo_anotadas(e.id,new.salida_anterior,new.noches) then return new; end if;
  if v_error<>'ok' then raise exception using errcode='P0001',message=v_error; end if;
  return new;
end;
$$;
revoke all on function private.media_jornada_validar_extension() from public,anon,authenticated;

create or replace function private.inventario_extension_registrar_reubicaciones()
returns trigger language plpgsql security definer set search_path = '' as $$
declare cfg private.inventario_config; e private.estadias; a record; v_id bigint; v_n int:=0;
begin
  select * into cfg from private.inventario_config where id=1;
  if not coalesce(cfg.habilitado,false) or new.tipo<>'noche' or new.anulada_en is not null or new.noches<1 then return new; end if;
  select * into e from private.estadias where id=new.estadia_id;
  if not found or e.anulada_en is not null or e.salio_en is not null then return new; end if;
  perform private.habitacion_bloquear(e.habitacion);
  for a in
    select x.id,x.habitacion,x.fecha_ingreso,x.noches
    from private.reservas_anotadas x
    where x.cancelada_en is null and x.estadia_id is null
      and upper(private.habitacion_normal(x.habitacion))=upper(private.habitacion_normal(e.habitacion))
      and x.fecha_ingreso < new.salida_anterior+new.noches
      and new.salida_anterior < x.fecha_ingreso+x.noches
    order by x.id for update
  loop
    insert into private.inventario_reubicaciones_pendientes
      (reserva_anotada_id,estadia_id,extension_id,habitacion_origen,fecha_ingreso,noches)
    values(a.id,e.id,new.id,a.habitacion,a.fecha_ingreso,a.noches)
    on conflict (reserva_anotada_id) where estado='pendiente'
    do update set estadia_id=excluded.estadia_id,extension_id=excluded.extension_id,
      habitacion_origen=excluded.habitacion_origen,fecha_ingreso=excluded.fecha_ingreso,
      noches=excluded.noches,actualizado_en=now();
    v_n:=v_n+1;
  end loop;
  if v_n>0 then
    perform private.auditar('sistema','inventario_extension_reserva_pendiente_reubicacion',e.id,
      jsonb_build_object('extension_id',new.id,'cantidad',v_n,'salida_anterior',new.salida_anterior,
        'salida_nueva',new.salida_anterior+new.noches,'habitacion',e.habitacion));
  end if;
  return new;
end;
$$;
revoke all on function private.inventario_extension_registrar_reubicaciones() from public,anon,authenticated;
drop trigger if exists extension_inventario_reubicaciones_pendientes on private.estadia_extensiones;
create trigger extension_inventario_reubicaciones_pendientes after insert on private.estadia_extensiones
for each row execute function private.inventario_extension_registrar_reubicaciones();

-- Block every annotated check-in entry point server-side until the owner has
-- moved or the reservation has been cancelled. This does not block extension.
create or replace function private.inventario_reubicacion_bloquear_checkin()
returns trigger language plpgsql security definer set search_path = '' as $$
declare raw_id text; v_id bigint;
begin
  raw_id:=nullif(current_setting('app.inventario_anotada_id',true),'');
  if raw_id is null then return new; end if;
  if raw_id !~ '^[0-9]+$' then raise exception using errcode='P0001',message='inventario_reubicacion_pendiente'; end if;
  v_id:=raw_id::bigint;
  perform private.habitacion_bloquear(new.habitacion);
  if exists(select 1 from private.inventario_reubicaciones_pendientes p
    where p.reserva_anotada_id=v_id and p.estado='pendiente') then
    raise exception using errcode='P0001',message='inventario_reubicacion_pendiente';
  end if;
  return new;
end;
$$;
revoke all on function private.inventario_reubicacion_bloquear_checkin() from public,anon,authenticated;
drop trigger if exists estadias_bloquear_reubicacion_pendiente on private.estadias;
create trigger estadias_bloquear_reubicacion_pendiente before insert on private.estadias
for each row execute function private.inventario_reubicacion_bloquear_checkin();

create or replace function private.inventario_anotada_bloquear_reubicacion()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.estadia_id is null and new.estadia_id is not null then
    perform private.habitacion_bloquear(old.habitacion);
    if exists(select 1 from private.inventario_reubicaciones_pendientes p
      where p.reserva_anotada_id=old.id and p.estado='pendiente') then
      raise exception using errcode='P0001',message='inventario_reubicacion_pendiente';
    end if;
  elsif new.cancelada_en is null and current_setting('app.inventario_reubicacion_resolver',true) is distinct from 'yes'
      and (new.habitacion is distinct from old.habitacion or new.fecha_ingreso is distinct from old.fecha_ingreso
        or new.noches is distinct from old.noches)
      and exists(select 1 from private.inventario_reubicaciones_pendientes p
        where p.reserva_anotada_id=old.id and p.estado='pendiente') then
    raise exception using errcode='P0001',message='inventario_reubicacion_pendiente';
  end if;
  return new;
end;
$$;
revoke all on function private.inventario_anotada_bloquear_reubicacion() from public,anon,authenticated;
drop trigger if exists anotadas_bloquear_reubicacion_pendiente on private.reservas_anotadas;
create trigger anotadas_bloquear_reubicacion_pendiente before update of estadia_id,habitacion,fecha_ingreso,noches on private.reservas_anotadas
for each row execute function private.inventario_anotada_bloquear_reubicacion();

create or replace function private.inventario_reubicacion_cancelar_anotada()
returns trigger language plpgsql security definer set search_path = '' as $$
declare p private.inventario_reubicaciones_pendientes; x private.estadia_extensiones;
begin
  if old.cancelada_en is null and new.cancelada_en is not null then
    update private.inventario_reubicaciones_pendientes set estado='cancelada',resuelto_en=now(),
      actualizado_en=now(),actor=coalesce(nullif(new.cancelada_por,''),'sistema'),motivo='Reserva cancelada por el flujo existente'
      where reserva_anotada_id=new.id and estado='pendiente';
  elsif old.cancelada_en is not null and new.cancelada_en is null then
    select * into p from private.inventario_reubicaciones_pendientes
      where reserva_anotada_id=new.id and estado='cancelada' order by id desc limit 1 for update;
    if found then
      select * into x from private.estadia_extensiones where id=p.extension_id and anulada_en is null and reemplazada_en is null;
      if found and new.estadia_id is null and new.habitacion=p.habitacion_origen
          and new.fecha_ingreso < x.salida_anterior+x.noches and x.salida_anterior < new.fecha_ingreso+new.noches then
        update private.inventario_reubicaciones_pendientes set estado='pendiente',resuelto_en=null,
          actualizado_en=now(),actor=null,motivo=null,habitacion_destino=null,fecha_ingreso=new.fecha_ingreso,noches=new.noches
          where id=p.id;
      end if;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.inventario_reubicacion_cancelar_anotada() from public,anon,authenticated;
drop trigger if exists anotadas_reubicacion_cancelar_pendiente on private.reservas_anotadas;
create trigger anotadas_reubicacion_cancelar_pendiente after update of cancelada_en on private.reservas_anotadas
for each row execute function private.inventario_reubicacion_cancelar_anotada();

create or replace function public.admin_inventario_reubicaciones_pendientes(p_clave text)
returns json language plpgsql security definer set search_path = '' as $$
declare auth text; actor jsonb; cfg private.inventario_config;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce((actor->>'dueno')::boolean,false) is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  select * into cfg from private.inventario_config where id=1;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  if not cfg.habilitado then return json_build_object('ok',true,'habilitado',false,'pendientes','[]'::json); end if;
  return json_build_object('ok',true,'habilitado',true,'pendientes',coalesce((
    select json_agg(json_build_object('id',p.id,'reserva_anotada_id',a.id,'habitacion_origen',p.habitacion_origen,
      'fecha_ingreso',a.fecha_ingreso,'noches',a.noches,'extension_id',p.extension_id,
      'destinos',coalesce((select json_agg(json_build_object('habitacion',h.habitacion,'estado',h.estado_operativo)
        order by (h.estado_operativo='lista') desc,h.habitacion_key)
        from private.habitaciones_fisicas h
        where h.estado_operativo in ('lista','falta_limpiar','ocupada')
          and private.inventario_validar_intervalo(h.habitacion,a.fecha_ingreso,a.fecha_ingreso+a.noches,null,a.id,false,true)='ok'
          and not exists(select 1 from private.habitaciones_mantenimiento m where m.habitacion_id=h.id
            and m.resuelto_en is null and m.bloquea_oferta
            and m.inicia < ((a.fecha_ingreso+a.noches+time '10:00') at time zone 'America/Argentina/Buenos_Aires')
            and coalesce(m.termina,'infinity'::timestamptz) > ((a.fecha_ingreso+time '14:00') at time zone 'America/Argentina/Buenos_Aires'))),'[]'::json))
      order by a.fecha_ingreso,p.id)
    from private.inventario_reubicaciones_pendientes p
    join private.reservas_anotadas a on a.id=p.reserva_anotada_id
    where p.estado='pendiente' and a.cancelada_en is null and a.estadia_id is null),'[]'::json));
end;
$$;
revoke all on function public.admin_inventario_reubicaciones_pendientes(text) from public;
grant execute on function public.admin_inventario_reubicaciones_pendientes(text) to anon,authenticated;

create or replace function public.admin_inventario_reubicacion_resolver(
  p_clave text,p_solicitud uuid,p_reubicacion_id bigint,p_habitacion_destino text,p_motivo text
) returns json language plpgsql security definer set search_path = '' as $$
declare auth text; actor jsonb; cfg private.inventario_config; p private.inventario_reubicaciones_pendientes;
  a private.reservas_anotadas; h private.habitaciones_fisicas; destino text; alias text; v_motivo text;
  payload text; hash text; op private.inventario_operaciones; v_error text; v_result text;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce((actor->>'dueno')::boolean,false) is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  v_motivo:=btrim(coalesce(p_motivo,'')); destino:=private.habitacion_normal(p_habitacion_destino);
  if p_solicitud is null or p_reubicacion_id is null or not private.habitacion_ok(destino)
    or length(v_motivo) not between 8 and 300 or v_motivo ~ '[[:cntrl:]]' then return json_build_object('ok',false,'error','datos_invalidos'); end if;
  alias:=coalesce(nullif(actor->>'alias',''),'Dueño');
  select * into cfg from private.inventario_config where id=1 for update;
  if not found or not cfg.habilitado then return json_build_object('ok',false,'error','inventario_apagado'); end if;
  payload:=json_build_object('reubicacion',p_reubicacion_id,'destino',destino,'motivo',v_motivo)::text;
  hash:=encode(extensions.digest(payload,'sha256'),'hex');
  insert into private.inventario_operaciones(solicitud_id,actor,payload_hash)
    values(p_solicitud,alias,hash) on conflict(solicitud_id) do nothing;
  select * into op from private.inventario_operaciones where solicitud_id=p_solicitud for update;
  if op.payload_hash<>hash then return json_build_object('ok',false,'error','solicitud_reutilizada'); end if;
  if op.resultado is not null then return op.resultado::json; end if;
  select * into p from private.inventario_reubicaciones_pendientes where id=p_reubicacion_id for update;
  if not found or p.estado<>'pendiente' then return json_build_object('ok',false,'error','reubicacion_ya_resuelta'); end if;
  select * into a from private.reservas_anotadas where id=p.reserva_anotada_id for update;
  if not found or a.cancelada_en is not null or a.estadia_id is not null then return json_build_object('ok',false,'error','anotada_no_disponible'); end if;
  if upper(private.habitacion_normal(a.habitacion))<>upper(private.habitacion_normal(p.habitacion_origen))
      or a.fecha_ingreso is distinct from p.fecha_ingreso or a.noches is distinct from p.noches then
    return json_build_object('ok',false,'error','reubicacion_datos_cambiaron');
  end if;
  if upper(private.habitacion_normal(destino))=upper(private.habitacion_normal(a.habitacion)) then return json_build_object('ok',false,'error','destino_invalido'); end if;
  if upper(private.habitacion_normal(a.habitacion))<upper(destino) then
    perform private.habitacion_bloquear(a.habitacion); perform private.habitacion_bloquear(destino);
  else
    perform private.habitacion_bloquear(destino); perform private.habitacion_bloquear(a.habitacion);
  end if;
  select * into h from private.habitaciones_fisicas where habitacion_key=upper(destino) for update;
  if not found then return json_build_object('ok',false,'error','inventario_habitacion_desconocida'); end if;
  if h.estado_operativo='por_verificar' then return json_build_object('ok',false,'error','inventario_estado_desconocido'); end if;
  if h.estado_operativo='fuera_servicio' then return json_build_object('ok',false,'error','inventario_fuera_servicio'); end if;
  v_result:=private.inventario_validar_intervalo(destino,a.fecha_ingreso,a.fecha_ingreso+a.noches,null,a.id,false,true);
  if v_result<>'ok' then return json_build_object('ok',false,'error','inventario_'||v_result); end if;
  perform set_config('app.inventario_reubicacion_resolver','yes',true);
  update private.reservas_anotadas set habitacion=destino,editado_en=now(),editado_por=alias where id=a.id;
  perform set_config('app.inventario_reubicacion_resolver','',true);
  update private.inventario_reubicaciones_pendientes set estado='reubicada',habitacion_destino=destino,
    actor=alias,motivo=left(v_motivo,300),resuelto_en=now(),actualizado_en=now() where id=p.id;
  insert into private.habitaciones_eventos(habitacion_id,tipo,actor,rol,motivo,anterior,nuevo)
    select id,'reserva',alias,'admin',left(v_motivo,300),
      jsonb_build_object('reserva_anotada',a.id,'habitacion',a.habitacion,'reubicacion_pendiente',p.id),
      jsonb_build_object('reserva_anotada',a.id,'habitacion',destino,'reubicacion_pendiente',p.id)
    from private.habitaciones_fisicas where habitacion_key in (upper(private.habitacion_normal(a.habitacion)),upper(destino));
  perform private.auditar('admin','inventario_reubicacion_resuelta',null,
    jsonb_build_object('reubicacion',p.id,'reserva_anotada',a.id,'habitacion_anterior',a.habitacion,
      'habitacion_nueva',destino,'fecha_ingreso',a.fecha_ingreso,'noches',a.noches,'motivo',left(v_motivo,300)));
  update private.inventario_operaciones set resultado=jsonb_build_object('ok',true,'id',p.id,
    'reserva_anotada_id',a.id,'habitacion_anterior',a.habitacion,'habitacion',destino) where solicitud_id=p_solicitud;
  return (select resultado::json from private.inventario_operaciones where solicitud_id=p_solicitud);
exception when serialization_failure or deadlock_detected or lock_not_available then raise;
when others then
  get stacked diagnostics v_error=message_text;
  return json_build_object('ok',false,'error',case when v_error in ('inventario_reserva_conflicto','inventario_mantenimiento',
    'inventario_habitacion_desconocida','inventario_habitacion_invalida','inventario_estado_desconocido',
    'inventario_estado_no_disponible','inventario_fuera_servicio','inventario_limpieza_pendiente','solicitud_reutilizada')
    then v_error else 'operacion_no_completada' end);
end;
$$;
revoke all on function public.admin_inventario_reubicacion_resolver(text,uuid,bigint,text,text) from public;
grant execute on function public.admin_inventario_reubicacion_resolver(text,uuid,bigint,text,text) to anon,authenticated;

create or replace function public.recepcion_extension_reubicaciones_pendientes(p_clave text,p_estadia_id bigint)
returns json language plpgsql security definer set search_path = '' as $$
declare auth text; n int;
begin
  auth:=private.comprobar_recepcion(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  if p_estadia_id is null then return json_build_object('ok',false,'error','datos_invalidos'); end if;
  select count(*)::int into n from private.inventario_reubicaciones_pendientes p
    where p.estadia_id=p_estadia_id and p.estado='pendiente';
  return json_build_object('ok',true,'cantidad',coalesce(n,0));
end;
$$;
revoke all on function public.recepcion_extension_reubicaciones_pendientes(text,bigint) from public;
grant execute on function public.recepcion_extension_reubicaciones_pendientes(text,bigint) to anon,authenticated;

-- Owner-only push queue. One alert per pending booking per Buenos Aires date;
-- the existing scheduler/flag remains the only sender and stays opt-in.
create or replace function private.inventario_reubicaciones_avisar(p_ahora timestamptz default now())
returns json language plpgsql security definer set search_path = '' as $$
declare v_fecha date:=(p_ahora at time zone 'America/Argentina/Buenos_Aires')::date; x record; n int:=0; v_insertado int;
begin
  if not coalesce((select habilitado from private.inventario_config where id=1),false)
     or not coalesce((select habilitado from private.salidas_recordatorios_config where id=1),false) then
    return json_build_object('ok',true,'motivo','apagado','avisos',0);
  end if;
  for x in
    select p.id,p.reserva_anotada_id,p.habitacion_origen,a.fecha_ingreso
    from private.inventario_reubicaciones_pendientes p
    join private.reservas_anotadas a on a.id=p.reserva_anotada_id
    where p.estado='pendiente' and a.cancelada_en is null and a.estadia_id is null
    order by p.id
  loop
    insert into private.inventario_reubicacion_avisos(reubicacion_id,fecha_local)
      values(x.id,v_fecha) on conflict do nothing;
    get diagnostics v_insertado=row_count;
    if v_insertado=0 then continue; end if;
    perform private.push_enviar('salidas_diarias',
      case when x.fecha_ingreso<=v_fecha then 'Reubicación pendiente · ingreso hoy' else 'Reserva pendiente de reubicar' end,
      format('Reserva #%s · Hab. %s · ingreso %s. Reasigná en Inventario antes del check-in.',
        x.reserva_anotada_id,x.habitacion_origen,to_char(x.fecha_ingreso,'DD/MM')),
      'inventario-reubicacion-'||x.id||'-'||to_char(v_fecha,'YYYYMMDD'),array['admin']);
    n:=n+1;
  end loop;
  return json_build_object('ok',true,'fecha',v_fecha,'avisos',n);
end;
$$;
revoke all on function private.inventario_reubicaciones_avisar(timestamptz) from public,anon,authenticated;

create or replace function private.push_salidas_recordatorios(p_ahora timestamptz default now())
returns json language plpgsql security definer set search_path = '' as $$
declare v_local timestamp without time zone; v_fecha date; v_minuto time; x record; v_insertado int; v_etapa text; v_cuerpo text; v_tag text; v_fallo_1150 boolean:=false; v_fallo_reubicacion boolean:=false;
begin
  if not coalesce((select habilitado from private.salidas_recordatorios_config where id=1),false) then return json_build_object('ok',true,'motivo','apagado'); end if;
  v_local:=date_trunc('minute',p_ahora at time zone 'America/Argentina/Buenos_Aires'); v_fecha:=v_local::date; v_minuto:=v_local::time;
  for x in
    with pendientes as (
      select e.id,private.salidas_checkout_local(e.id) checkout,
        floor(extract(epoch from (private.salidas_checkout_local(e.id)-v_local))/60)::int minutos
      from private.estadias e
      where e.anulada_en is null and e.salio_en is null and private.salidas_checkout_local(e.id) is not null
        and exists(select 1 from private.checkins_activos c where c.estadia_id=e.id)
        and not exists(select 1 from private.salidas_responsables q where q.estadia_id=e.id and q.liberado_en is null and q.salida_prevista=(private.salidas_checkout_local(e.id) at time zone 'America/Argentina/Buenos_Aires'))
    )
    select etapa,count(*)::int cantidad from (
      select case when minutos=30 then '30' when minutos=15 then '15' when minutos=0 then '0'
        when minutos<0 and abs(minutos)%15=0 then 'reaviso' end etapa from pendientes
    ) q where etapa is not null group by etapa order by etapa
  loop
    insert into private.salidas_recordatorios_enviados(fecha_local,minuto_local,etapa,cantidad)
      values(v_fecha,v_minuto,x.etapa,x.cantidad) on conflict do nothing;
    get diagnostics v_insertado=row_count;
    if v_insertado=0 then continue; end if;
    v_etapa:=x.etapa;
    v_cuerpo:=case v_etapa when '30' then format('En 30 minutos vencen %s %s. Registrá los ingresos y las salidas.',x.cantidad,case when x.cantidad=1 then 'salida' else 'salidas' end)
      when '15' then format('En 15 minutos vencen %s %s. Registrá los ingresos y las salidas.',x.cantidad,case when x.cantidad=1 then 'salida' else 'salidas' end)
      when '0' then format('%s %s prevista%s para ahora. Registrá los ingresos y las salidas.',x.cantidad,case when x.cantidad=1 then 'salida' else 'salidas' end,case when x.cantidad=1 then '' else 's' end)
      else format('Siguen pendientes %s %s. Revisá Salidas.',x.cantidad,case when x.cantidad=1 then 'salida' else 'salidas' end) end;
    v_tag:='salidas-recordatorio-'||to_char(v_fecha,'YYYYMMDD')||'-'||to_char(v_minuto,'HH24MI')||'-'||v_etapa;
    perform private.push_enviar('salidas_diarias','Recordatorio de salidas',v_cuerpo,v_tag,array['admin','recepcion']);
  end loop;
  begin perform private.push_salidas_sin_registrar_1150(p_ahora);
  exception when others then v_fallo_1150:=true; end;
  begin perform private.inventario_reubicaciones_avisar(p_ahora);
  exception when others then v_fallo_reubicacion:=true; end;
  return json_build_object('ok',true,'fecha',v_fecha,'minuto',v_minuto,'motivo','procesado',
    'fallo_1150_aislado',v_fallo_1150,'fallo_reubicacion_aislado',v_fallo_reubicacion);
end;
$$;
revoke all on function private.push_salidas_recordatorios(timestamptz) from public,anon,authenticated;

commit;
