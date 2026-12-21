-- Dated occupancy is independent of reservations and the inventory pilot.
begin;

create table private.inventario_ocupaciones_fechadas (
  id bigint generated always as identity primary key,
  habitacion_id bigint not null references private.habitaciones_fisicas(id),
  desde date not null,
  hasta date not null check (hasta > desde),
  version integer not null default 1,
  limpiada_en timestamptz,
  anulada_en timestamptz,
  terminada_en timestamptz,
  estadia_id bigint unique references private.estadias(id),
  reserva_preparada_id bigint unique references private.estadias(id),
  check (limpiada_en is null or estadia_id is null),
  check (anulada_en is null or (terminada_en is null and limpiada_en is null and estadia_id is null)),
  check (terminada_en is null or estadia_id is null)
);
create index inventario_ocupaciones_fechadas_room on private.inventario_ocupaciones_fechadas(habitacion_id,desde);
alter table private.inventario_ocupaciones_fechadas enable row level security;
revoke all on private.inventario_ocupaciones_fechadas from public,anon,authenticated;

create function private.inventario_ocupacion_fin(p_hasta date)
returns timestamptz language sql immutable set search_path='' as $fecha$
  select (p_hasta + time '10:00') at time zone 'America/Argentina/Buenos_Aires'
$fecha$;

create function private.inventario_ocupacion_estado(p_desde date,p_hasta date,p_ahora timestamptz)
returns text language sql immutable set search_path='' as $situacion$
  select case when p_desde>(p_ahora at time zone 'America/Argentina/Buenos_Aires')::date then 'programada'
    when p_ahora<private.inventario_ocupacion_fin(p_hasta) then 'ocupada' else 'falta_limpiar' end
$situacion$;
revoke all on function private.inventario_ocupacion_estado(date,date,timestamptz) from public,anon,authenticated;

-- Reservation nights are half open. Arrivals must also wait for cleaning after 10:00.
create function private.inventario_ocupacion_impedimento(
  p_room bigint,p_desde date,p_hasta date,p_ingreso boolean,p_ahora timestamptz
) returns text language sql stable set search_path='' as $impedimento$
  select case
    when exists(select 1 from private.inventario_ocupaciones_fechadas o
      where o.habitacion_id=p_room and o.estadia_id is null
        and o.terminada_en is null
        and (p_desde is null or p_desde<o.hasta) and (p_hasta is null or o.desde<p_hasta)
        and o.limpiada_en is null and o.anulada_en is null)
      then 'inventario_ocupada_por_fechas'
    when p_ingreso and exists(select 1 from private.inventario_ocupaciones_fechadas o
      where o.habitacion_id=p_room and o.estadia_id is null and o.limpiada_en is null and o.anulada_en is null
        and o.desde<=(p_ahora at time zone 'America/Argentina/Buenos_Aires')::date)
      then 'inventario_ocupacion_limpieza_pendiente'
  end
$impedimento$;

create function public.admin_inventario_ocupaciones_fechadas(p_clave text)
returns json language plpgsql security definer set search_path='' as $lectura$
declare auth text;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  if coalesce(private.actor(p_clave)->>'rol','')<>'admin' then return json_build_object('ok',false,'error','sin_permiso'); end if;
  return json_build_object('ok',true,'hoy',(now() at time zone 'America/Argentina/Buenos_Aires')::date,
    'ocupaciones',(select coalesce(json_agg(json_build_object(
      'id',o.id,'habitacion_id',o.habitacion_id,'desde',o.desde,'hasta',o.hasta,'version',o.version,
      'reserva_preparada_id',(select e.id from private.estadias e where e.id=o.reserva_preparada_id and e.anulada_en is null),
      'terminada_en',o.terminada_en,
      'reserva_preparada_abierta',exists(select 1 from private.estadias e
        where e.id=o.reserva_preparada_id and e.anulada_en is null and e.salio_en is null),
      'estado',case when o.terminada_en is not null then 'falta_limpiar'
        else private.inventario_ocupacion_estado(o.desde,o.hasta,now()) end
    ) order by o.desde,o.id),'[]'::json) from private.inventario_ocupaciones_fechadas o
    where o.estadia_id is null and o.limpiada_en is null and o.anulada_en is null));
end;
$lectura$;

create function public.admin_inventario_ocupacion_guardar(
  p_clave text,p_habitacion_id bigint,p_accion text,p_id bigint,p_version int,
  p_desde date,p_hasta date,p_checkin_id bigint,p_motivo text
) returns json language plpgsql security definer set search_path='' as $guardado$
declare
  auth text; actor jsonb; alias text; h private.habitaciones_fisicas; anterior private.inventario_ocupaciones_fechadas;
  nuevo private.inventario_ocupaciones_fechadas; candidata private.estadias; c private.checkins;
  hoy date:=(now() at time zone 'America/Argentina/Buenos_Aires')::date;
  motivo text:=btrim(coalesce(p_motivo,''));
  d date; fin date;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce(actor->>'rol','')<>'admin' then return json_build_object('ok',false,'error','sin_permiso'); end if;
  alias:=coalesce(nullif(actor->>'alias',''),'Dueño');
  if p_accion is null or p_accion not in ('crear','extender','limpiar','vincular','corregir','anular','terminar')
    or length(motivo) not between 5 and 300 or motivo ~ '[[:cntrl:]]' then
    return json_build_object('ok',false,'error','datos_invalidos');
  end if;
  -- Same serialization boundary as the existing inventory linking RPC.
  begin
    lock table private.estadias,private.checkins,private.reservas_anotadas,private.estadia_extensiones,
      private.inventario_vinculaciones_iniciales,private.habitaciones_fisicas,private.habitaciones_limpiezas,
      private.habitaciones_mantenimiento,private.inventario_ocupaciones_fechadas in share row exclusive mode nowait;
  exception when lock_not_available then
    return json_build_object('ok',false,'error','inventario_reintentar_actividad');
  end;
  select * into h from private.habitaciones_fisicas where id=p_habitacion_id for update;
  if not found then return json_build_object('ok',false,'error','habitacion_no_existe'); end if;
  if p_accion<>'crear' then
    select * into anterior from private.inventario_ocupaciones_fechadas where id=p_id and habitacion_id=h.id for update;
    if not found or anterior.version is distinct from p_version or anterior.limpiada_en is not null or anterior.estadia_id is not null or anterior.anulada_en is not null then
      return json_build_object('ok',false,'error','inventario_config_cambio_concurrente');
    end if;
  end if;

  if p_accion in ('corregir','anular') and anterior.desde<=hoy then
    return json_build_object('ok',false,'error','inventario_ocupacion_ya_empezo');
  end if;
  if p_accion in ('corregir','anular','terminar') and exists(select 1 from private.estadias e
    where e.id=anterior.reserva_preparada_id and e.anulada_en is null
      and (p_accion<>'terminar' or e.salio_en is null)) then
    return json_build_object('ok',false,'error','inventario_ocupacion_reserva_conservar');
  end if;
  if anterior.terminada_en is not null and p_accion<>'limpiar' then
    return json_build_object('ok',false,'error','inventario_ocupacion_ya_terminada');
  end if;

  if p_accion='anular' then
    update private.inventario_ocupaciones_fechadas set anulada_en=now(),version=version+1
      where id=anterior.id returning * into nuevo;
  elsif p_accion='terminar' then
    if anterior.desde>hoy or now()>=private.inventario_ocupacion_fin(anterior.hasta) then
      return json_build_object('ok',false,'error','inventario_ocupacion_no_en_curso');
    end if;
    update private.inventario_ocupaciones_fechadas set terminada_en=now(),version=version+1
      where id=anterior.id returning * into nuevo;
  elsif p_accion='limpiar' then
    if anterior.terminada_en is null and now()<private.inventario_ocupacion_fin(anterior.hasta) then
      return json_build_object('ok',false,'error','inventario_ocupacion_no_vencida');
    end if;
    update private.inventario_ocupaciones_fechadas set limpiada_en=now(),version=version+1
      where id=anterior.id returning * into nuevo;
    -- An explicitly cleaned Por verificar room is ready. Preserve any other block.
    if h.estado_operativo='por_verificar' and not exists(
      select 1 from private.inventario_ocupaciones_fechadas o where o.habitacion_id=h.id
        and o.limpiada_en is null and o.anulada_en is null and o.estadia_id is null and o.desde<=hoy
    ) then
      update private.habitaciones_fisicas set estado_operativo='lista',estado_desde=now(),estado_por=alias,
        actualizado=now(),actualizado_por=alias where id=h.id;
    end if;
  else
    if h.estado_operativo='fuera_servicio' or exists(select 1 from private.habitaciones_mantenimiento m
      where m.habitacion_id=h.id and m.resuelto_en is null and m.bloquea_oferta) then
      return json_build_object('ok',false,'error','inventario_mantenimiento_abierto');
    end if;
    if p_accion='vincular' then
      select * into c from private.checkins where id=p_checkin_id and quitado_en is null;
      select * into candidata from private.estadias where id=c.estadia_id and salio_en is null and anulada_en is null;
      if candidata.id is null
        or (anterior.reserva_preparada_id is distinct from candidata.id and exists(select 1 from private.estadias e
          where e.id=anterior.reserva_preparada_id and e.anulada_en is null))
        or anterior.desde>hoy or now()>=private.inventario_ocupacion_fin(anterior.hasta)
        or private.estadia_salida(candidata.id) is null or private.inventario_ocupacion_fin(private.estadia_salida(candidata.id))<=now() then
        return json_build_object('ok',false,'error','inventario_ocupacion_checkin_incompatible');
      end if;
      if private.estadia_salida(candidata.id)<anterior.hasta then
        return json_build_object('ok',false,'error','inventario_ocupacion_reserva_fechas');
      end if;
      if exists(select 1 from private.habitaciones_fisicas origen where origen.id<>h.id
        and origen.habitacion_key=upper(private.habitacion_normal(candidata.habitacion))
        and origen.estado_operativo='ocupada') then
        return json_build_object('ok',false,'error','inventario_ocupacion_conflicto');
      end if;
      if exists(select 1 from private.inventario_vinculaciones_iniciales v
        join private.estadias e on e.id=v.estadia_id
        where (e.id=candidata.id and v.habitacion_id<>h.id)
          or (v.habitacion_id=h.id and e.id<>candidata.id and e.salio_en is null and e.anulada_en is null)) then
        return json_build_object('ok',false,'error','inventario_ocupacion_conflicto');
      end if;
      d:=least(anterior.desde,coalesce(private.estadia_llegada(candidata.id),anterior.desde));
      fin:=greatest(anterior.hasta,private.estadia_salida(candidata.id));
    else
      d:=case when p_accion in ('crear','corregir') then p_desde else anterior.desde end;
      fin:=p_hasta;
      if d is null or fin is null or not isfinite(d) or not isfinite(fin) then
        return json_build_object('ok',false,'error','inventario_ocupacion_fechas_invalidas');
      end if;
      if fin<=d or fin-d>730
        or (p_accion in ('crear','corregir') and (d<hoy or h.estado_operativo in ('falta_limpiar','ocupada')))
        or (p_accion='extender' and (fin<=anterior.hasta or fin<=hoy)) then
        return json_build_object('ok',false,'error','inventario_ocupacion_fechas_invalidas');
      end if;
    end if;

    if exists(select 1 from private.inventario_ocupaciones_fechadas o
      where o.habitacion_id=h.id and o.id is distinct from anterior.id and o.estadia_id is null and o.limpiada_en is null and o.anulada_en is null
        and (o.terminada_en is null and o.desde<fin and d<o.hasta
          or o.desde<=hoy and (o.terminada_en is not null or private.inventario_ocupacion_fin(o.hasta)<=now()))) then
      return json_build_object('ok',false,'error','inventario_ocupacion_conflicto');
    end if;
    if exists(select 1 from private.reservas_anotadas a
      where a.cancelada_en is null and a.estadia_id is null and upper(private.habitacion_normal(a.habitacion))=h.habitacion_key
        and (a.fecha_ingreso is null or (a.fecha_ingreso<fin and (a.noches is null or a.fecha_ingreso+a.noches>d))))
      or exists(select 1 from private.estadias e
        left join private.inventario_vinculaciones_iniciales v on v.estadia_id=e.id
        where e.id is distinct from candidata.id and e.id is distinct from anterior.reserva_preparada_id and e.anulada_en is null
          and (v.habitacion_id=h.id or (v.estadia_id is null and upper(private.habitacion_normal(e.habitacion))=h.habitacion_key))
          and ((e.salio_en is null and (v.estadia_id is not null or private.estadia_llegada(e.id) is null
              or private.estadia_llegada(e.id)<fin and (private.estadia_salida(e.id) is null or private.estadia_salida(e.id)>d
                or e.llegada_real is not null or exists(select 1 from private.checkins_activos x where x.estadia_id=e.id))))
            or (e.salio_en is not null and e.salio_en>(d+time '14:00') at time zone 'America/Argentina/Buenos_Aires'))) then
      return json_build_object('ok',false,'error','inventario_ocupacion_reserva_conflicto');
    end if;
    if p_accion='crear' then
      insert into private.inventario_ocupaciones_fechadas(habitacion_id,desde,hasta)
        values(h.id,d,fin) returning * into nuevo;
    elsif p_accion in ('extender','corregir') then
      update private.inventario_ocupaciones_fechadas set desde=d,hasta=fin,version=version+1 where id=anterior.id returning * into nuevo;
    else
      update private.inventario_ocupaciones_fechadas set estadia_id=candidata.id,version=version+1
        where id=anterior.id returning * into nuevo;
      if candidata.habitacion is distinct from h.habitacion then
        update private.estadias set habitacion=h.habitacion,editado_por=alias,editado_en=now() where id=candidata.id;
        update private.checkins set habitacion=h.habitacion,editado_por=alias,editado_en=now()
          where estadia_id=candidata.id and quitado_en is null;
        update private.reservas_anotadas set habitacion=h.habitacion,editado_por=alias,editado_en=now()
          where estadia_id=candidata.id and cancelada_en is null;
      end if;
      insert into private.inventario_vinculaciones_iniciales(solicitud,estadia_id,habitacion_id,habitacion_anterior,habitacion_nueva,actor,motivo)
        select pg_catalog.gen_random_uuid(),candidata.id,h.id,candidata.habitacion,h.habitacion,alias,motivo
        where not exists(select 1 from private.inventario_vinculaciones_iniciales v where v.estadia_id=candidata.id);
    end if;
  end if;
  perform private.auditar('admin','inventario_ocupacion_'||p_accion,p_checkin_id,
    jsonb_build_object('por',alias,'motivo',motivo,'habitacion_reserva_anterior',candidata.habitacion,'anterior',case when anterior.id is not null then to_jsonb(anterior) end,'nuevo',to_jsonb(nuevo)));
  return json_build_object('ok',true,'id',nuevo.id,'version',nuevo.version);
end;
$guardado$;
revoke all on function public.admin_inventario_ocupaciones_fechadas(text) from public;
grant execute on function public.admin_inventario_ocupaciones_fechadas(text) to anon,authenticated;
revoke all on function public.admin_inventario_ocupacion_guardar(text,bigint,text,bigint,int,date,date,bigint,text) from public;
grant execute on function public.admin_inventario_ocupacion_guardar(text,bigint,text,bigint,int,date,date,bigint,text) to anon,authenticated;
revoke all on function private.inventario_ocupacion_fin(date) from public,anon,authenticated;
revoke all on function private.inventario_ocupacion_impedimento(bigint,date,date,boolean,timestamptz) from public,anon,authenticated;

create function private.inventario_ocupacion_validar_escritura()
returns trigger language plpgsql security definer set search_path='' as $validar$
declare room_id bigint; preparada bigint; code text; d date; fin date; hab text; ingreso boolean:=false; e private.estadias;
  hoy date:=(now() at time zone 'America/Argentina/Buenos_Aires')::date;
begin
  if tg_table_name='reservas_anotadas' then
    if new.cancelada_en is not null or new.estadia_id is not null then return new; end if;
    if tg_op='UPDATE' and (new.habitacion,new.fecha_ingreso,new.noches) is not distinct from (old.habitacion,old.fecha_ingreso,old.noches) then return new; end if;
    hab:=new.habitacion; d:=new.fecha_ingreso; fin:=d+new.noches;
  elsif tg_table_name='estadias' then
    if new.anulada_en is not null or new.salio_en is not null then return new; end if;
    if tg_op='UPDATE' and (new.habitacion,new.noche_operativa,new.llegada_real,new.noches,new.salida_conocida,new.salio_en,new.anulada_en)
      is not distinct from (old.habitacion,old.noche_operativa,old.llegada_real,old.noches,old.salida_conocida,old.salio_en,old.anulada_en) then return new; end if;
    ingreso:=new.llegada_real is not null; hab:=new.habitacion;
    d:=coalesce(new.noche_operativa,(new.llegada_real at time zone 'America/Argentina/Buenos_Aires')::date,hoy);
    fin:=coalesce(new.salida_conocida,d+new.noches);
    if tg_op='UPDATE' then fin:=fin+private.estadia_noches_extra(new.id); end if;
  elsif tg_table_name='inventario_vinculaciones_iniciales' then
    select * into e from private.estadias where id=new.estadia_id;
    if e.anulada_en is not null or e.salio_en is not null then return new; end if;
    room_id:=new.habitacion_id; ingreso:=true;
    d:=coalesce(private.estadia_llegada(e.id),hoy); fin:=private.estadia_salida(e.id);
  else
    if tg_table_name='checkins' then
      if new.quitado_en is not null or new.estadia_id is null then return new; end if;
      if tg_op='UPDATE' and (new.estadia_id,new.quitado_en) is not distinct from (old.estadia_id,old.quitado_en) then return new; end if;
      ingreso:=true;
    else
      if new.anulada_en is not null then return new; end if;
      if tg_op='UPDATE' and (new.noches,new.anulada_en) is not distinct from (old.noches,old.anulada_en) then return new; end if;
    end if;
    select * into e from private.estadias where id=new.estadia_id;
    if e.id is null or e.anulada_en is not null or e.salio_en is not null then return new; end if;
    hab:=e.habitacion;
    if ingreso then
      d:=coalesce(private.estadia_llegada(e.id),hoy); fin:=private.estadia_salida(e.id);
    else
      d:=private.estadia_salida(e.id); fin:=d+new.noches;
    end if;
    select v.habitacion_id into room_id from private.inventario_vinculaciones_iniciales v where v.estadia_id=e.id;
  end if;
  if room_id is null then
    select id into room_id from private.habitaciones_fisicas where habitacion_key=upper(private.habitacion_normal(hab));
  end if;
  -- Only the explicitly prepared reservation may complete its normal check-in
  -- while this entry is still valid. All other reservations see the guard.
  if (tg_table_name='estadias' and tg_op='INSERT') and exists(
    select 1 from private.inventario_ocupaciones_fechadas o where o.habitacion_id=room_id
      and o.id::text=current_setting('app.inventario_preparar_ocupacion',true)
  ) then return new; end if;
  if tg_table_name='estadias' then preparada:=new.id;
  elsif tg_table_name='checkins' then preparada:=e.id;
  end if;
  if preparada is not null and exists(
    select 1 from private.inventario_ocupaciones_fechadas o where o.reserva_preparada_id=preparada
      and o.habitacion_id=room_id and o.estadia_id is null and o.limpiada_en is null and o.anulada_en is null
      and o.terminada_en is null and o.desde<=hoy and now()<private.inventario_ocupacion_fin(o.hasta)
      and d>=o.desde and fin<=o.hasta and not exists(
        select 1 from private.inventario_ocupaciones_fechadas otra
        where otra.habitacion_id=o.habitacion_id and otra.id<>o.id and otra.estadia_id is null and otra.limpiada_en is null and otra.anulada_en is null
          and otra.desde<=hoy and (otra.terminada_en is not null or private.inventario_ocupacion_fin(otra.hasta)<=now())
      )
  ) then
    -- The exception is for this range only. Honor blocks added after preparation.
    perform private.habitacion_bloquear((select h.habitacion_key from private.habitaciones_fisicas h where h.id=room_id));
    if exists(select 1 from private.habitaciones_fisicas h where h.id=room_id and h.estado_operativo='fuera_servicio')
      or exists(select 1 from private.habitaciones_mantenimiento m
        where m.habitacion_id=room_id and m.resuelto_en is null and m.bloquea_oferta) then
      raise exception using errcode='P0001',message='inventario_ocupacion_ingreso_bloqueado';
    end if;
    return new;
  end if;
  code:=private.inventario_ocupacion_impedimento(room_id,d,fin,ingreso,now());
  if code is not null then raise exception using errcode='P0001',message=code; end if;
  return new;
end;
$validar$;
revoke all on function private.inventario_ocupacion_validar_escritura() from public,anon,authenticated;
create trigger inventario_fechado_anotadas before insert or update of habitacion,fecha_ingreso,noches,cancelada_en on private.reservas_anotadas for each row execute function private.inventario_ocupacion_validar_escritura();
create trigger inventario_fechado_estadias before insert or update of habitacion,noche_operativa,llegada_real,noches,salida_conocida,salio_en,anulada_en on private.estadias for each row execute function private.inventario_ocupacion_validar_escritura();
create trigger inventario_fechado_checkins before insert or update of estadia_id,quitado_en on private.checkins for each row execute function private.inventario_ocupacion_validar_escritura();
create trigger inventario_fechado_extensiones before insert or update of noches,anulada_en on private.estadia_extensiones for each row execute function private.inventario_ocupacion_validar_escritura();
create trigger inventario_fechado_vinculacion before insert or update of habitacion_id on private.inventario_vinculaciones_iniciales for each row execute function private.inventario_ocupacion_validar_escritura();

create function private.inventario_ocupacion_validar_estado()
returns trigger language plpgsql security definer set search_path='' as $estado$
begin
  if new.estado_operativo is distinct from old.estado_operativo
    and new.estado_operativo in ('lista','ocupada','falta_limpiar')
    and exists(select 1 from private.inventario_ocupaciones_fechadas o
      where o.habitacion_id=new.id and o.estadia_id is null and o.limpiada_en is null and o.anulada_en is null
        and o.desde<=(now() at time zone 'America/Argentina/Buenos_Aires')::date) then
    raise exception using errcode='P0001',message='inventario_ocupada_por_fechas';
  end if;
  return new;
end;
$estado$;
revoke all on function private.inventario_ocupacion_validar_estado() from public,anon,authenticated;
create trigger inventario_fechado_estado before update of estado_operativo on private.habitaciones_fisicas
  for each row execute function private.inventario_ocupacion_validar_estado();

-- The owner can explicitly enter an actual reservation after recording the
-- occupancy. This is a separate action that uses the normal quick reservation.
create function public.admin_inventario_ocupacion_preparar_reserva(
  p_clave text,p_id bigint,p_version int,p_formulario jsonb
) returns json language plpgsql security definer set search_path='' as $preparar$
declare
  auth text; actor jsonb; h private.habitaciones_fisicas; o private.inventario_ocupaciones_fechadas;
  r json; id_reserva bigint; noches int; hoy date:=(now() at time zone 'America/Argentina/Buenos_Aires')::date;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce(actor->>'rol','')<>'admin' then return json_build_object('ok',false,'error','sin_permiso'); end if;
  if not exists(select 1 from private.checkin_config where id=1 and activo) then
    return json_build_object('ok',false,'error','no_disponible');
  end if;
  if exists(select 1 from private.inventario_config where id=1 and habilitado) then
    return json_build_object('ok',false,'error','inventario_ocupacion_preparar_piloto');
  end if;
  begin
    lock table private.estadias,private.checkins,private.reservas_anotadas,private.estadia_extensiones,
      private.inventario_vinculaciones_iniciales,private.habitaciones_fisicas,private.habitaciones_limpiezas,
      private.habitaciones_mantenimiento,private.inventario_ocupaciones_fechadas in share row exclusive mode nowait;
  exception when lock_not_available then
    return json_build_object('ok',false,'error','inventario_reintentar_actividad');
  end;
  select * into o from private.inventario_ocupaciones_fechadas where id=p_id for update;
  if not found or o.version is distinct from p_version or o.estadia_id is not null or o.limpiada_en is not null or o.anulada_en is not null or o.terminada_en is not null then
    return json_build_object('ok',false,'error','inventario_config_cambio_concurrente');
  end if;
  if o.desde>hoy or now()>=private.inventario_ocupacion_fin(o.hasta) then
    return json_build_object('ok',false,'error','inventario_ocupacion_checkin_incompatible');
  end if;
  if exists(select 1 from private.estadias where id=o.reserva_preparada_id and anulada_en is null) then
    return json_build_object('ok',false,'error','inventario_ocupacion_reserva_preparada');
  end if;
  select * into h from private.habitaciones_fisicas where id=o.habitacion_id;
  if h.estado_operativo='fuera_servicio' or exists(select 1 from private.habitaciones_mantenimiento m
      where m.habitacion_id=h.id and m.resuelto_en is null and m.bloquea_oferta) then
    return json_build_object('ok',false,'error','inventario_mantenimiento_abierto');
  end if;
  if exists(select 1 from private.inventario_ocupaciones_fechadas otra
    where otra.habitacion_id=h.id and otra.id<>o.id and otra.estadia_id is null and otra.limpiada_en is null and otra.anulada_en is null
      and otra.desde<=hoy and (otra.terminada_en is not null or private.inventario_ocupacion_fin(otra.hasta)<=now())) then
    return json_build_object('ok',false,'error','inventario_ocupacion_limpieza_pendiente');
  end if;
  noches:=(p_formulario->>'noches')::int;
  if noches is null or o.desde+noches<>o.hasta or upper(private.habitacion_normal(p_formulario->>'habitacion')) is distinct from h.habitacion_key then
    return json_build_object('ok',false,'error','inventario_ocupacion_reserva_fechas');
  end if;
  perform set_config('app.inventario_preparar_ocupacion',o.id::text,true);
  r:=private.estadia_crear(actor,h.habitacion,(p_formulario->>'monto')::numeric,p_formulario->>'moneda',
      (p_formulario->>'medioPago')::int,(p_formulario->>'fecha')::date,(p_formulario->>'pagoHotel')::numeric,
      (p_formulario->>'fechaSena')::date,noches,(p_formulario->>'canal')::int,(p_formulario->>'categoria')::int,
      (p_formulario->>'huespedes')::int);
  perform set_config('app.inventario_preparar_ocupacion','',true);
  if r->>'ok' is distinct from 'true' then return r; end if;
  id_reserva:=(r->>'id')::bigint;
  update private.inventario_ocupaciones_fechadas set reserva_preparada_id=id_reserva,version=version+1 where id=o.id;
  update private.estadias set noche_operativa=o.desde where id=id_reserva;
  perform private.auditar('admin','inventario_ocupacion_preparar_reserva',null,
    jsonb_build_object('por',actor->>'alias','ocupacion',o.id,'estadia',id_reserva));
  return r;
exception when invalid_text_representation or datetime_field_overflow or numeric_value_out_of_range then
  return json_build_object('ok',false,'error','datos_invalidos');
end;
$preparar$;
revoke all on function public.admin_inventario_ocupacion_preparar_reserva(text,bigint,int,jsonb) from public;
grant execute on function public.admin_inventario_ocupacion_preparar_reserva(text,bigint,int,jsonb) to anon,authenticated;
commit;
