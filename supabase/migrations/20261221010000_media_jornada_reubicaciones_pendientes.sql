-- Half-day extensions use the same narrowly-scoped owner reallocation flow as
-- overnight extensions when they collide only with incoming annotated bookings.
-- The extension and pending rows remain in the caller's transaction; no booking,
-- guest, check-in, payment, date, maintenance or room assignment is changed here.
begin;

create or replace function private.inventario_extension_intervalo_solo_anotadas(
  p_estadia_id bigint, p_desde timestamptz, p_hasta timestamptz
)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare
  e private.estadias;
  o record;
  v_ini timestamptz;
  v_fin timestamptz;
  v_anotada boolean := false;
begin
  if p_desde is null or p_hasta is null or p_hasta <= p_desde then return false; end if;
  select * into e from private.estadias where id=p_estadia_id;
  if not found or e.anulada_en is not null or e.salio_en is not null then return false; end if;

  -- At least one collision must be an unlinked, dated reservation. Unknown
  -- annotations fail closed because their interval cannot be proven not to overlap.
  for o in
    select a.fecha_ingreso,a.noches
    from private.reservas_anotadas a
    where a.cancelada_en is null and a.estadia_id is null
      and upper(private.habitacion_normal(a.habitacion))=upper(private.habitacion_normal(e.habitacion))
  loop
    if o.fecha_ingreso is null or o.noches is null or o.noches not between 1 and 365 then return false; end if;
    v_ini := (o.fecha_ingreso + time '14:00') at time zone 'America/Argentina/Buenos_Aires';
    v_fin := (o.fecha_ingreso + o.noches + time '10:00') at time zone 'America/Argentina/Buenos_Aires';
    if v_ini < p_hasta and p_desde < v_fin then v_anotada := true; end if;
  end loop;
  if not v_anotada then return false; end if;

  -- A different active stay, unknown interval, or other non-annotation collision
  -- still blocks the exception. Use effective exit helpers so previous extensions
  -- remain part of the interval without double-counting them.
  for o in
    select x.id,x.salio_en,private.estadia_llegada(x.id) llegada,private.estadia_salida(x.id) salida
    from private.estadias x
    where x.id<>e.id and x.anulada_en is null
      and upper(private.habitacion_normal(x.habitacion))=upper(private.habitacion_normal(e.habitacion))
  loop
    if o.llegada is null or (o.salio_en is null and o.salida is null) then return false; end if;
    v_ini := (o.llegada + time '14:00') at time zone 'America/Argentina/Buenos_Aires';
    v_fin := case when o.salio_en is not null then o.salio_en
      else (o.salida + coalesce(private.estadia_hora_salida(o.id),time '10:00')) at time zone 'America/Argentina/Buenos_Aires' end;
    if v_ini < p_hasta and p_desde < v_fin then return false; end if;
  end loop;
  return true;
end;
$$;
revoke all on function private.inventario_extension_intervalo_solo_anotadas(bigint,timestamptz,timestamptz) from public,anon,authenticated;

create or replace function private.inventario_extension_solo_anotadas(p_estadia_id bigint,p_desde date,p_noches int)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare v_ini timestamptz; v_fin timestamptz;
begin
  if p_desde is null or p_noches is null or p_noches not between 1 and 60 then return false; end if;
  v_ini := (p_desde + time '14:00') at time zone 'America/Argentina/Buenos_Aires';
  v_fin := (p_desde + p_noches + time '10:00') at time zone 'America/Argentina/Buenos_Aires';
  return private.inventario_extension_intervalo_solo_anotadas(p_estadia_id,v_ini,v_fin);
end;
$$;
revoke all on function private.inventario_extension_solo_anotadas(bigint,date,int) from public,anon,authenticated;

create or replace function private.media_jornada_validar_extension()
returns trigger language plpgsql security definer set search_path = '' as $$
declare c private.media_jornada_config; inv private.inventario_config; e private.estadias; v_desde timestamptz; v_hasta timestamptz; v_error text;
begin
  select * into c from private.media_jornada_config where id=1;
  if not coalesce(c.habilitada,false) then return new; end if;
  select * into inv from private.inventario_config where id=1;
  select * into e from private.estadias where id=new.estadia_id for update;
  if not found or e.anulada_en is not null or e.salio_en is not null then raise exception using errcode='P0001',message='jornada_estadia_cerrada'; end if;
  if new.salida_anterior is null then raise exception using errcode='P0001',message='jornada_fecha_desconocida'; end if;
  perform private.habitacion_bloquear(e.habitacion);
  if new.tipo='media_jornada' then
    if new.salida_anterior<>private.media_jornada_hoy() then raise exception using errcode='P0001',message='jornada_solo_checkout_hoy'; end if;
    v_desde := (new.salida_anterior + coalesce(new.salida_hora_anterior,time '10:00')) at time zone 'America/Argentina/Buenos_Aires';
    v_hasta := (new.salida_anterior + new.salida_hora) at time zone 'America/Argentina/Buenos_Aires';
  else
    v_desde := (new.salida_anterior + coalesce(private.estadia_hora_salida(e.id),time '10:00')) at time zone 'America/Argentina/Buenos_Aires';
    v_hasta := (new.salida_anterior + new.noches + time '10:00') at time zone 'America/Argentina/Buenos_Aires';
  end if;
  v_error := private.media_jornada_conflicto(e.habitacion,v_desde,v_hasta,e.id);
  if v_error='jornada_reserva_conflicto'
     and coalesce(inv.habilitado,false)
     and private.inventario_extension_intervalo_solo_anotadas(e.id,v_desde,v_hasta) then return new; end if;
  if v_error<>'ok' then raise exception using errcode='P0001',message=v_error; end if;
  return new;
end;
$$;
revoke all on function private.media_jornada_validar_extension() from public,anon,authenticated;

-- The public media-day RPC performs an early conflict check before inserting the
-- extension. Keep its existing validation and actor/audit contract, adding only
-- the same opt-in, incoming-annotation-only exception used by its trigger.
create or replace function public.recepcion_media_jornada(p_clave text,p_id bigint,p_hora text,p_monto numeric,p_moneda text,p_nota text default null)
returns json language plpgsql security definer set search_path = '' as $$
declare
  r text; a jsonb; e private.estadias; c private.media_jornada_config; inv private.inventario_config;
  v_salida date; v_hora time; v_moneda text; v_monto numeric; v_cobertura text:='cobro';
  v_quien text; v_err text; v_id bigint; v_desde timestamptz; v_hasta timestamptz;
  v_hoy date:=private.media_jornada_hoy();
begin
  r:=private.comprobar_recepcion(p_clave); if r<>'ok' then return json_build_object('ok',false,'error',r); end if;
  a:=private.actor(p_clave); select * into c from private.media_jornada_config where id=1;
  if not coalesce(c.habilitada,false) then return json_build_object('ok',false,'error','media_jornada_apagada'); end if;
  if p_hora is null or p_hora !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then return json_build_object('ok',false,'error','jornada_hora_invalida'); end if;
  v_hora:=p_hora::time; v_moneda:=upper(coalesce(p_moneda,''));
  if v_hora<=time '10:00' or v_moneda not in ('ARS','USD') or (p_nota is not null and (length(p_nota)>200 or p_nota~'[[:cntrl:]]')) then
    return json_build_object('ok',false,'error','datos_invalidos'); end if;
  select * into e from private.estadias where id=p_id for update;
  if not found or e.anulada_en is not null then return json_build_object('ok',false,'error','no_existe'); end if;
  if e.salio_en is not null then return json_build_object('ok',false,'error','ya_salio'); end if;
  if not exists(select 1 from private.checkins_activos where estadia_id=e.id) then return json_build_object('ok',false,'error','sin_huespedes'); end if;
  v_salida:=private.estadia_salida(e.id); if v_salida is null then return json_build_object('ok',false,'error','salida_desconocida'); end if;
  if v_salida<>v_hoy then return json_build_object('ok',false,'error','jornada_solo_checkout_hoy'); end if;
  if exists(select 1 from private.estadia_extensiones x where x.estadia_id=e.id and x.tipo='media_jornada' and x.salida_anterior=v_salida and x.anulada_en is null and x.reemplazada_en is null) then return json_build_object('ok',false,'error','media_jornada_ya_registrada'); end if;
  if exists(select 1 from private.catalogo ca where ca.id=e.canal_id and not ca.cobra) then v_cobertura:='factura_aparte'; v_monto:=0;
  else v_monto:=round(coalesce(p_monto,0),2); if p_monto is null or v_monto<=0 or v_monto>=1e12 then return json_build_object('ok',false,'error','monto_invalido'); end if; end if;
  perform private.habitacion_bloquear(e.habitacion);
  v_desde:=(v_salida+coalesce(private.estadia_hora_salida(e.id),time '10:00')) at time zone 'America/Argentina/Buenos_Aires';
  v_hasta:=(v_salida+v_hora) at time zone 'America/Argentina/Buenos_Aires';
  v_err:=private.media_jornada_conflicto(e.habitacion,v_desde,v_hasta,e.id);
  if v_err='jornada_reserva_conflicto' then
    select * into inv from private.inventario_config where id=1;
    if not coalesce(inv.habilitado,false)
       or not private.inventario_extension_intervalo_solo_anotadas(e.id,v_desde,v_hasta) then
      return json_build_object('ok',false,'error',v_err);
    end if;
  elsif v_err<>'ok' then return json_build_object('ok',false,'error',v_err);
  end if;
  v_quien:=coalesce(nullif(a->>'alias',''),'Equipo');
  insert into private.estadia_extensiones(estadia_id,noches,monto,moneda,cobertura,cargado_por,nota,salida_anterior,tipo,salida_hora,salida_hora_anterior)
   values(e.id,0,v_monto,v_moneda,v_cobertura,v_quien,nullif(btrim(p_nota),''),v_salida,'media_jornada',v_hora,coalesce(private.estadia_hora_salida(e.id),time '10:00')) returning id into v_id;
  perform private.auditar(case when coalesce((a->>'dueno')::boolean,false) then 'admin' else 'recepcion' end,'reserva_media_jornada',null,
    jsonb_build_object('estadia',e.id,'numero',e.numero,'extension',v_id,'salida_anterior',v_salida,'hora_anterior',coalesce(private.estadia_hora_salida(e.id),time '10:00'),'salida_nueva',v_salida,'hora_nueva',v_hora,'tarifa',v_monto,'moneda',v_moneda,'cobertura',v_cobertura,'por',v_quien));
  return json_build_object('ok',true,'id',v_id,'salida',v_salida,'salida_hora',v_hora,'monto',v_monto,'moneda',v_moneda,'cobertura',v_cobertura,'cobrado',0,'saldo',v_monto);
end; $$;
revoke all on function public.recepcion_media_jornada(text,bigint,text,numeric,text,text) from public;
grant execute on function public.recepcion_media_jornada(text,bigint,text,numeric,text,text) to anon,authenticated;

create or replace function private.inventario_extension_registrar_reubicaciones()
returns trigger language plpgsql security definer set search_path = '' as $$
declare cfg private.inventario_config; e private.estadias; a record; v_n int:=0; v_desde timestamptz; v_hasta timestamptz;
begin
  select * into cfg from private.inventario_config where id=1;
  if not coalesce(cfg.habilitado,false) or new.anulada_en is not null then return new; end if;
  if new.tipo='noche' and new.noches between 1 and 60 then
    v_desde := (new.salida_anterior + coalesce(new.salida_hora_anterior,time '10:00')) at time zone 'America/Argentina/Buenos_Aires';
    v_hasta := (new.salida_anterior + new.noches + time '10:00') at time zone 'America/Argentina/Buenos_Aires';
  elsif new.tipo='media_jornada' and new.salida_hora is not null then
    v_desde := (new.salida_anterior + coalesce(new.salida_hora_anterior,time '10:00')) at time zone 'America/Argentina/Buenos_Aires';
    v_hasta := (new.salida_anterior + new.salida_hora) at time zone 'America/Argentina/Buenos_Aires';
  else return new;
  end if;
  select * into e from private.estadias where id=new.estadia_id;
  if not found or e.anulada_en is not null or e.salio_en is not null then return new; end if;
  perform private.habitacion_bloquear(e.habitacion);
  for a in
    select x.id,x.habitacion,x.fecha_ingreso,x.noches
    from private.reservas_anotadas x
    where x.cancelada_en is null and x.estadia_id is null
      and upper(private.habitacion_normal(x.habitacion))=upper(private.habitacion_normal(e.habitacion))
      and x.fecha_ingreso is not null and x.noches between 1 and 365
      and (x.fecha_ingreso+time '14:00') at time zone 'America/Argentina/Buenos_Aires' < v_hasta
      and v_desde < (x.fecha_ingreso+x.noches+time '10:00') at time zone 'America/Argentina/Buenos_Aires'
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
      jsonb_build_object('extension_id',new.id,'tipo',new.tipo,'cantidad',v_n,'salida_anterior',new.salida_anterior,
        'hora_salida_anterior',new.salida_hora_anterior,
        'salida_nueva',case when new.tipo='media_jornada' then new.salida_anterior else new.salida_anterior+new.noches end,
        'hora_salida_nueva',new.salida_hora,'habitacion',e.habitacion));
  end if;
  return new;
end;
$$;
revoke all on function private.inventario_extension_registrar_reubicaciones() from public,anon,authenticated;

create or replace function private.inventario_reubicacion_cancelar_anotada()
returns trigger language plpgsql security definer set search_path = '' as $$
declare p private.inventario_reubicaciones_pendientes; x private.estadia_extensiones; v_desde timestamptz; v_hasta timestamptz;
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
      if found then
        if x.tipo='media_jornada' then
          v_desde := (x.salida_anterior + coalesce(x.salida_hora_anterior,time '10:00')) at time zone 'America/Argentina/Buenos_Aires';
          v_hasta := (x.salida_anterior + x.salida_hora) at time zone 'America/Argentina/Buenos_Aires';
        else
          v_desde := (x.salida_anterior + coalesce(x.salida_hora_anterior,time '10:00')) at time zone 'America/Argentina/Buenos_Aires';
          v_hasta := (x.salida_anterior + x.noches + time '10:00') at time zone 'America/Argentina/Buenos_Aires';
        end if;
        if new.estadia_id is null and new.habitacion=p.habitacion_origen
            and (new.fecha_ingreso+time '14:00') at time zone 'America/Argentina/Buenos_Aires' < v_hasta
            and v_desde < (new.fecha_ingreso+new.noches+time '10:00') at time zone 'America/Argentina/Buenos_Aires' then
          update private.inventario_reubicaciones_pendientes set estado='pendiente',resuelto_en=null,
            actualizado_en=now(),actor=null,motivo=null,habitacion_destino=null,fecha_ingreso=new.fecha_ingreso,noches=new.noches
            where id=p.id;
        end if;
      end if;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.inventario_reubicacion_cancelar_anotada() from public,anon,authenticated;

-- Reconcile owner reallocation tasks when the extension that caused the collision
-- is annulled/restored. A remaining active overlapping extension keeps the task
-- pending; cancelling the last one resolves it as cancelled, without deleting the
-- audit row. A confirmed reallocation is never reversed by extension edits.
create or replace function private.inventario_extension_reubicaciones_reconciliar()
returns trigger language plpgsql security definer set search_path = '' as $$
declare p record; v_extension_id bigint;
begin
  if old.anulada_en is not distinct from new.anulada_en then return new; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('inventario-reubicacion-extension:'||new.estadia_id::text,0));
  for p in
    select q.id,q.estado,q.extension_id,q.habitacion_origen,q.reserva_anotada_id,
      q.fecha_ingreso as fecha_ingreso_pendiente,q.noches as noches_pendientes,
      a.habitacion,a.fecha_ingreso,a.noches,a.estadia_id,a.cancelada_en
    from private.inventario_reubicaciones_pendientes q
    join private.reservas_anotadas a on a.id=q.reserva_anotada_id
    where q.estadia_id=new.estadia_id and q.estado in ('pendiente','cancelada')
    order by q.id
    for update of q,a
  loop
    if p.cancelada_en is not null or p.estadia_id is not null
       or upper(private.habitacion_normal(p.habitacion)) is distinct from upper(private.habitacion_normal(p.habitacion_origen))
       or p.fecha_ingreso is null or p.noches is null or p.noches not between 1 and 365 then
      continue;
    end if;
    select x.id into v_extension_id
      from private.estadia_extensiones x
      where x.estadia_id=new.estadia_id and x.anulada_en is null and x.reemplazada_en is null
        and x.salida_anterior is not null
        and (
          (x.tipo='media_jornada' and x.salida_hora is not null
            and (x.salida_anterior+coalesce(x.salida_hora_anterior,time '10:00')) at time zone 'America/Argentina/Buenos_Aires'
              < (p.fecha_ingreso+p.noches+time '10:00') at time zone 'America/Argentina/Buenos_Aires'
            and (p.fecha_ingreso+time '14:00') at time zone 'America/Argentina/Buenos_Aires'
              < (x.salida_anterior+x.salida_hora) at time zone 'America/Argentina/Buenos_Aires')
          or (x.tipo='noche' and x.noches between 1 and 60
            and (x.salida_anterior+coalesce(x.salida_hora_anterior,time '10:00')) at time zone 'America/Argentina/Buenos_Aires'
              < (p.fecha_ingreso+p.noches+time '10:00') at time zone 'America/Argentina/Buenos_Aires'
            and (p.fecha_ingreso+time '14:00') at time zone 'America/Argentina/Buenos_Aires'
              < (x.salida_anterior+x.noches+time '10:00') at time zone 'America/Argentina/Buenos_Aires')
        )
      order by x.id desc limit 1;
    if v_extension_id is null then
      if p.estado='pendiente' then
        update private.inventario_reubicaciones_pendientes set estado='cancelada',resuelto_en=now(),
          actualizado_en=now(),actor='Sistema',motivo='Ya no queda una extensión activa que cruce esta reserva entrante'
          where id=p.id;
      end if;
    elsif p.estado='cancelada' then
      update private.inventario_reubicaciones_pendientes set estado='pendiente',extension_id=v_extension_id,
        fecha_ingreso=p.fecha_ingreso,noches=p.noches,resuelto_en=null,actualizado_en=now(),actor=null,
        motivo=null,habitacion_destino=null where id=p.id;
    elsif p.extension_id is distinct from v_extension_id or p.fecha_ingreso_pendiente is distinct from p.fecha_ingreso
       or p.noches_pendientes is distinct from p.noches then
      update private.inventario_reubicaciones_pendientes set extension_id=v_extension_id,
        fecha_ingreso=p.fecha_ingreso,noches=p.noches,actualizado_en=now() where id=p.id;
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function private.inventario_extension_reubicaciones_reconciliar() from public,anon,authenticated;
drop trigger if exists extension_inventario_reubicaciones_reconciliar on private.estadia_extensiones;
create trigger extension_inventario_reubicaciones_reconciliar after update of anulada_en on private.estadia_extensiones
  for each row execute function private.inventario_extension_reubicaciones_reconciliar();

-- Do not let the owner disable the pilot while incoming bookings would become
-- invisible to the reallocation screen. Direct table writes are guarded too.
create or replace function private.inventario_no_apagar_con_reubicaciones()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.habilitado and not new.habilitado and exists(
    select 1 from private.inventario_reubicaciones_pendientes where estado='pendiente'
  ) then
    raise exception using errcode='P0001',message='inventario_reubicaciones_pendientes';
  end if;
  return new;
end;
$$;
revoke all on function private.inventario_no_apagar_con_reubicaciones() from public,anon,authenticated;
drop trigger if exists inventario_no_apagar_con_reubicaciones on private.inventario_config;
create trigger inventario_no_apagar_con_reubicaciones before update of habilitado on private.inventario_config
  for each row execute function private.inventario_no_apagar_con_reubicaciones();

-- Preserve visibility if a prior/manual state ever left the pilot off with
-- pending work. Destinations are still empty while off because availability
-- cannot be validated; the owner can see what must be recovered and re-enable.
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
  return json_build_object('ok',true,'habilitado',coalesce(cfg.habilitado,false),'pendientes',coalesce((
    select json_agg(json_build_object('id',p.id,'reserva_anotada_id',a.id,'habitacion_origen',p.habitacion_origen,
      'fecha_ingreso',a.fecha_ingreso,'noches',a.noches,'extension_id',p.extension_id,
      'destinos',case when cfg.habilitado then coalesce((select json_agg(json_build_object('habitacion',h.habitacion,'estado',h.estado_operativo)
        order by (h.estado_operativo='lista') desc,h.habitacion_key)
        from private.habitaciones_fisicas h
        where h.estado_operativo in ('lista','falta_limpiar','ocupada')
          and private.inventario_validar_intervalo(h.habitacion,a.fecha_ingreso,a.fecha_ingreso+a.noches,null,a.id,false,true)='ok'
          and not exists(select 1 from private.habitaciones_mantenimiento m where m.habitacion_id=h.id
            and m.resuelto_en is null and m.bloquea_oferta
            and m.inicia < ((a.fecha_ingreso+a.noches+time '10:00') at time zone 'America/Argentina/Buenos_Aires')
            and coalesce(m.termina,'infinity'::timestamptz) > ((a.fecha_ingreso+time '14:00') at time zone 'America/Argentina/Buenos_Aires'))),'[]'::json)
        else '[]'::json end)
      order by a.fecha_ingreso,p.id)
    from private.inventario_reubicaciones_pendientes p
    join private.reservas_anotadas a on a.id=p.reserva_anotada_id
    where p.estado='pendiente' and a.cancelada_en is null and a.estadia_id is null),'[]'::json));
end;
$$;
revoke all on function public.admin_inventario_reubicaciones_pendientes(text) from public;
grant execute on function public.admin_inventario_reubicaciones_pendientes(text) to anon,authenticated;

-- The owner-only manual check-in for an annotated booking must pass its exact
-- annotation ID to the inventory trigger, just like the reception path. Without
-- this context the trigger cannot derive the agreed operational night and fails
-- with inventario_fecha_desconocida before it can give the cleaning prompt.
create or replace function public.admin_checkin_manual_anotada(
  p_clave text,p_anotada bigint,p_huespedes jsonb,p_forma text default 'efectivo',p_medio_pago int default null
) returns json language plpgsql security definer set search_path = '' as $$
declare r text; v_quien text; a private.reservas_anotadas; e private.estadias; v jsonb; vv jsonb;
  v_hoy date:=(now() at time zone 'America/Argentina/Buenos_Aires')::date;
  v_monto numeric; v_pago numeric; v_medio int:=p_medio_pago; v_id bigint; v_ids bigint[]; v_previo_anotada text;
begin
  r:=private.comprobar_clave(p_clave);
  if r<>'ok' then return json_build_object('ok',false,'error',r); end if;
  v_quien:=coalesce(private.actor(p_clave)->>'alias','Dueño');
  if p_forma is null or p_forma not in ('efectivo','transferencia') then return json_build_object('ok',false,'error','datos_invalidos','campos',jsonb_build_array('forma')); end if;
  v:=private.huespedes_manual_validar(p_huespedes);
  if not (v->>'ok')::boolean then return json_build_object('ok',false,'error','datos_invalidos','indice',v->'indice','campos',v->'campos'); end if;
  select * into a from private.reservas_anotadas where id=p_anotada for update;
  if not found then return json_build_object('ok',false,'error','no_existe'); end if;
  if a.cancelada_en is not null then return json_build_object('ok',false,'error','anotada_cancelada'); end if;
  if a.estadia_id is not null then return json_build_object('ok',false,'error','anotada_ya_empezo'); end if;
  v_monto:=case when p_forma='transferencia' then coalesce(a.precio_transferencia,a.precio_efectivo) else a.precio_efectivo end;
  v_pago:=greatest(0,v_monto-coalesce(a.sena,0));
  if v_medio is null then select id into v_medio from private.medios_pago where es_base; end if;
  vv:=private.estadia_validar(a.habitacion,v_monto,'ARS',v_medio,v_hoy,v_pago,
    case when coalesce(a.sena,0)>0 and v_pago<v_monto then a.fecha_sena else null end,
    a.noches,a.canal_id,a.categoria_id,greatest(a.huespedes_esperados,jsonb_array_length(v->'lista')));
  if not (vv->>'ok')::boolean then return json_build_object('ok',false,'error','datos_invalidos','campos',vv->'campos'); end if;
  v_previo_anotada:=current_setting('app.inventario_anotada_id',true);
  perform set_config('app.inventario_anotada_id',a.id::text,true);
  insert into private.estadias(habitacion,monto,moneda,medio_pago_id,fecha_cobro,cargado_por,pago_hotel,fecha_sena,
    noches,canal_id,categoria_id,huespedes_esperados,titular,nota,numero)
  values(vv->>'habitacion',(vv->>'monto')::numeric,vv->>'moneda',(vv->>'medio')::int,v_hoy,v_quien,
    (vv->>'pago')::numeric,(vv->>'fecha_sena')::date,(vv->>'noches')::int,(vv->>'canal')::int,
    (vv->>'categoria')::int,(vv->>'huespedes')::int,a.titular,a.nota,a.numero)
  returning id into v_id;
  update private.reservas_anotadas set estadia_id=v_id where id=a.id;
  perform set_config('app.inventario_anotada_id',coalesce(v_previo_anotada,''),true);
  select * into e from private.estadias where id=v_id;
  v_ids:=private.huespedes_manual_guardar(v_quien,e,v->'lista');
  perform private.auditar('admin','checkin_manual',null,jsonb_build_object('anotada',a.id,'estadia',e.id,'numero',e.numero,
    'huespedes',cardinality(v_ids),'ids',to_jsonb(v_ids),'forma',p_forma,'por',v_quien));
  return json_build_object('ok',true,'ids',to_json(v_ids),'estadia',e.id,'numero',e.numero);
end;
$$;
revoke all on function public.admin_checkin_manual_anotada(text,bigint,jsonb,text,int) from public,anon,authenticated;
grant execute on function public.admin_checkin_manual_anotada(text,bigint,jsonb,text,int) to anon,authenticated;

commit;
