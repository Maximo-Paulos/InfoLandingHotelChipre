-- Calendario físico con el piloto apagado. La frontera es la FK asignada por
-- un alta nueva, nunca una fecha de corte, un check-in viejo o un backfill.
begin;
alter table private.reservas_anotadas add column calendario_habitacion_id bigint references private.habitaciones_fisicas(id);
alter table private.estadias add column calendario_habitacion_id bigint references private.habitaciones_fisicas(id),
  add column calendario_ingreso_en timestamptz;
create index calendario_estadias_hab on private.estadias(calendario_habitacion_id) where anulada_en is null;
create index calendario_anotadas_hab on private.reservas_anotadas(calendario_habitacion_id) where cancelada_en is null and estadia_id is null;

-- Sólo entregas comprobadas. Una reserva sin ingreso consume noches pero
-- no ocupa físicamente el cuarto. Conservar la constancia aunque se retire
-- un formulario de huésped. La salida efectiva y la limpieza son independientes.
create view private.calendario_entregas as
  select v.estadia_id,v.habitacion_id,v.habitacion_anterior,v.vinculado_en,false as calendario
  from private.inventario_vinculaciones_iniciales v
  union all
  select e.id,e.calendario_habitacion_id,e.habitacion,e.calendario_ingreso_en,true
  from private.estadias e where e.calendario_habitacion_id is not null and e.calendario_ingreso_en is not null
    and not exists(select from private.inventario_vinculaciones_iniciales v where v.estadia_id=e.id);
revoke all on private.calendario_entregas from public,anon,authenticated;

create function private.calendario_estado(p_h bigint,p_excluir bigint default null)
returns text language sql stable set search_path='' as $estado$
  select case
    when h.estado_operativo='fuera_servicio' or exists(select from private.habitaciones_mantenimiento m
      where m.habitacion_id=h.id and m.resuelto_en is null and m.bloquea_oferta) then 'fuera_servicio'
    when exists(select from private.calendario_entregas v join private.estadias e on e.id=v.estadia_id
      where v.habitacion_id=h.id and e.anulada_en is null and e.salio_en is null and e.id is distinct from p_excluir)
      then 'ocupada'
    when h.estado_operativo='falta_limpiar' or exists(
      select from (
        select e.id,e.salio_en from private.calendario_entregas v join private.estadias e on e.id=v.estadia_id
        where v.habitacion_id=h.id and e.anulada_en is null and e.salio_en is not null order by e.salio_en desc,e.id desc limit 1
      ) u where not exists(select from private.habitaciones_limpiezas l where l.habitacion_id=h.id
        and l.estadia_id=u.id and l.salida_verificada_en=u.salio_en and l.limpiada_en>=u.salio_en)
    ) then 'falta_limpiar'
    else coalesce((select case when o.terminada_en is not null or private.inventario_ocupacion_fin(o.hasta)<=now()
        then 'falta_limpiar' else 'ocupada' end
      from private.inventario_ocupaciones_fechadas o where o.habitacion_id=h.id
        and o.estadia_id is null and o.anulada_en is null and o.limpiada_en is null
        and o.desde<=(now() at time zone 'America/Argentina/Buenos_Aires')::date
      order by o.desde,o.id limit 1),h.estado_operativo)
    end
  from private.habitaciones_fisicas h where h.id=p_h
$estado$;

-- Exclusión de la propia anotada al iniciar la llegada, de la propia estadía
-- al ingresar/extender y del propio período al modificar una carga manual.
create function private.calendario_conflicto(p_h bigint,d date,fin date,p_e bigint,p_a bigint,p_ingreso boolean,
  p_periodo bigint default null,p_manual boolean default false)
returns text language plpgsql volatile set search_path='' as $conflicto$
declare estado text; clave text;
begin
  select h.habitacion_key into clave from private.habitaciones_fisicas h where h.id=p_h;
  if clave is null then return 'habitacion_desconocida'; end if;
  if d is null or fin is null or fin<=d then return 'intervalo_invalido'; end if;
  estado:=private.calendario_estado(p_h,p_e);
  if estado='fuera_servicio' then return 'fuera_servicio'; end if;
  if p_ingreso and estado<>'lista' then
    return case estado when 'falta_limpiar' then 'limpieza_pendiente' when 'ocupada' then 'estado_no_disponible' else 'estado_desconocido' end;
  end if;
  if exists(select from private.inventario_ocupaciones_fechadas o where o.habitacion_id=p_h
    and o.estadia_id is null and o.limpiada_en is null and o.anulada_en is null and o.terminada_en is null
    and o.id is distinct from p_periodo and o.desde<fin and d<o.hasta) then return 'ocupada_por_fechas'; end if;
  -- Las anotadas pendientes con fechas reales siguen siendo compromisos.
  if exists(select from private.reservas_anotadas a where a.estadia_id is null and a.cancelada_en is null
    and a.id is distinct from p_a and (a.calendario_habitacion_id=p_h or
      (a.calendario_habitacion_id is null and upper(private.habitacion_normal(a.habitacion))=clave))
    and a.fecha_ingreso<fin and d<a.fecha_ingreso+a.noches) then return 'reserva_conflicto'; end if;
  if exists(select from private.estadias e left join private.inventario_vinculaciones_iniciales v on v.estadia_id=e.id
    where e.anulada_en is null and e.salio_en is null and e.id is distinct from p_e
      and coalesce(v.habitacion_id,e.calendario_habitacion_id)=p_h
      and ((p_manual and (v.estadia_id is not null or e.calendario_ingreso_en is not null))
        or (coalesce(e.noche_operativa,private.estadia_llegada(e.id))<fin and
          coalesce(private.estadia_salida(e.id),'infinity'::date)>d))) then return 'reserva_conflicto'; end if;
  return 'ok';
end;
$conflicto$;
revoke all on function private.calendario_estado(bigint,bigint),private.calendario_conflicto(bigint,date,date,bigint,bigint,boolean,bigint,boolean) from public,anon,authenticated;

-- La consulta de opciones es orientativa. Cada modificación vuelve a leer
-- disponibilidad después de tomar el mismo bloqueo por cuarto.
create function private.calendario_exigir(p_h bigint,d date,fin date,p_e bigint,p_a bigint,p_ingreso boolean)
returns void language plpgsql volatile set search_path='' as $exigir$
declare resultado text;
begin
  perform 1 from private.habitaciones_fisicas where id=p_h for update;
  if not found then raise exception 'inventario_habitacion_desconocida'; end if;
  resultado:=private.calendario_conflicto(p_h,d,fin,p_e,p_a,p_ingreso);
  if resultado<>'ok' then raise exception using errcode='P0001',message='inventario_'||resultado; end if;
end;
$exigir$;
revoke all on function private.calendario_exigir(bigint,date,date,bigint,bigint,boolean) from public,anon,authenticated;

create function private.calendario_reservar()
returns trigger language plpgsql security definer set search_path='' as $reserva$
declare
  h bigint; d date; fin date; aid bigint; eid bigint; a private.reservas_anotadas;
  hoy date:=(now() at time zone 'America/Argentina/Buenos_Aires')::date;
  llegada timestamp; ingreso boolean:=false;
begin
  if exists(select from private.inventario_config where id=1 and habilitado) then return new; end if;
  if tg_table_name='reservas_anotadas' then
    if new.cancelada_en is not null or new.estadia_id is not null then return new; end if;
    if tg_op='UPDATE' and (new.habitacion,new.fecha_ingreso,new.noches,new.cancelada_en,new.estadia_id)
      is not distinct from (old.habitacion,old.fecha_ingreso,old.noches,old.cancelada_en,old.estadia_id) then return new; end if;
    aid:=new.id; d:=new.fecha_ingreso; fin:=d+new.noches;
  else
    if new.anulada_en is not null or new.salio_en is not null then return new; end if;
    -- Transición pendiente de #51. Sigue respaldada por su período hasta
    -- convertirlo, sin reservar esas noches por segunda vez.
    if nullif(current_setting('app.inventario_preparar_ocupacion',true),'') is not null
      or exists(select from private.inventario_ocupaciones_fechadas o where o.reserva_preparada_id=new.id
        and o.anulada_en is null and o.estadia_id is null) then return new; end if;
    if tg_op='UPDATE' then
      if (new.habitacion,new.noche_operativa,new.llegada_real,new.noches,new.salida_conocida,new.salio_en,new.anulada_en)
        is not distinct from (old.habitacion,old.noche_operativa,old.llegada_real,old.noches,old.salida_conocida,old.salio_en,old.anulada_en) then return new; end if;
      if old.calendario_habitacion_id is null then return new; end if;
      ingreso:=old.calendario_ingreso_en is not null and (old.salio_en is not null or old.anulada_en is not null
        or upper(private.habitacion_normal(old.habitacion))<>upper(private.habitacion_normal(new.habitacion)));
      d:=coalesce(new.noche_operativa,private.estadia_llegada(new.id));
    else
      -- La anotada y la estadía comparten número al iniciar el check-in,
      -- incluso en el alta manual. Nunca excluir otra reserva por texto.
      select * into a from private.reservas_anotadas where numero=new.numero and cancelada_en is null and estadia_id is null;
      if a.id is not null then
        if upper(private.habitacion_normal(a.habitacion)) is distinct from upper(private.habitacion_normal(new.habitacion)) then
          raise exception 'inventario_habitacion_invalida'; end if;
        aid:=a.id; d:=a.fecha_ingreso;
      else
        llegada:=nullif(current_setting('app.inventario_llegada_real',true),'')::timestamptz at time zone 'America/Argentina/Buenos_Aires';
        d:=coalesce(new.noche_operativa,llegada::date-case when llegada::time<time '05:00' then 1 else 0 end,hoy);
      end if;
      ingreso:=true;
    end if;
    eid:=new.id;
    fin:=coalesce(d+new.noches,new.salida_conocida)+private.estadia_noches_extra(eid);
  end if;
  select id into h from private.habitaciones_fisicas where habitacion_key=upper(private.habitacion_normal(new.habitacion));
  perform private.calendario_exigir(h,d,fin,eid,aid,ingreso);
  new.calendario_habitacion_id:=h;
  return new;
end;
$reserva$;
create trigger calendario_anotada before insert or update of habitacion,fecha_ingreso,noches,cancelada_en,estadia_id on private.reservas_anotadas
  for each row execute function private.calendario_reservar();
create trigger calendario_estadia before insert or update of habitacion,noche_operativa,llegada_real,noches,salida_conocida,salio_en,anulada_en on private.estadias
  for each row execute function private.calendario_reservar();
revoke all on function private.calendario_reservar() from public,anon,authenticated;

create function private.calendario_entregar()
returns trigger language plpgsql security definer set search_path='' as $entrega$
declare e private.estadias; h bigint; d date; fin date;
begin
  if exists(select from private.inventario_config where id=1 and habilitado) then return new; end if;
  if tg_table_name='checkins' then
    if new.estadia_id is null or new.quitado_en is not null then return new; end if;
    if tg_op='UPDATE' and (new.estadia_id,new.quitado_en) is not distinct from (old.estadia_id,old.quitado_en) then return new; end if;
  elsif tg_table_name='estadia_extensiones' then
    if new.anulada_en is not null then return new; end if;
    if tg_op='UPDATE' and (new.noches,new.anulada_en) is not distinct from (old.noches,old.anulada_en) then return new; end if;
  end if;
  select * into e from private.estadias where id=new.estadia_id for update;
  if e.id is null or e.salio_en is not null or e.anulada_en is not null then return new; end if;
  select habitacion_id into h from private.inventario_vinculaciones_iniciales where estadia_id=e.id;
  h:=coalesce(h,e.calendario_habitacion_id);
  d:=coalesce(e.noche_operativa,private.estadia_llegada(e.id)); fin:=private.estadia_salida(e.id);
  if tg_table_name='estadia_extensiones' then
    if h is not null and new.noches>0 then
      if tg_op='UPDATE' and old.anulada_en is null then fin:=fin-old.noches; end if;
      perform private.calendario_exigir(h,fin,fin+new.noches,e.id,null,false);
    end if;
  elsif tg_table_name='inventario_vinculaciones_iniciales' then
    if e.calendario_habitacion_id is not null then raise exception 'inventario_reserva_conflicto'; end if;
    if h is distinct from new.habitacion_id then
      if exists(select from private.calendario_entregas v join private.estadias x on x.id=v.estadia_id
        where v.calendario and v.habitacion_id=new.habitacion_id and x.anulada_en is null and x.salio_en is null)
        or exists(select from private.estadias x where x.calendario_habitacion_id=new.habitacion_id
        and x.anulada_en is null and x.salio_en is null and coalesce(x.noche_operativa,private.estadia_llegada(x.id))<fin
        and private.estadia_salida(x.id)>d) then raise exception 'inventario_reserva_conflicto'; end if;
    end if;
  else
    if exists(select from private.inventario_ocupaciones_fechadas o where o.reserva_preparada_id=e.id
      and o.estadia_id is null and o.anulada_en is null) then return new; end if;
    if h is null then
      -- Un huésped adicional de una estadía antigua no reconstruye el padrón.
      if exists(select from private.checkins_activos c where c.estadia_id=e.id and c.id<>new.id) then return new; end if;
      select id into h from private.habitaciones_fisicas where habitacion_key=upper(private.habitacion_normal(e.habitacion));
    end if;
    if h is distinct from (select id from private.habitaciones_fisicas where habitacion_key=upper(private.habitacion_normal(new.habitacion))) then
      raise exception 'inventario_habitacion_invalida'; end if;
    perform private.calendario_exigir(h,d,fin,e.id,null,true);
    if e.calendario_ingreso_en is null and not exists(select from private.inventario_vinculaciones_iniciales where estadia_id=e.id) then
      update private.estadias set calendario_habitacion_id=h,calendario_ingreso_en=now() where id=e.id;
    end if;
  end if;
  return new;
end;
$entrega$;
revoke all on function private.calendario_entregar() from public,anon,authenticated;
create trigger calendario_ingreso before insert or update of estadia_id,quitado_en on private.checkins
  for each row execute function private.calendario_entregar();
create trigger calendario_extension before insert or update of noches,anulada_en on private.estadia_extensiones
  for each row execute function private.calendario_entregar();
create trigger calendario_vinculo before insert or update of habitacion_id on private.inventario_vinculaciones_iniciales
  for each row execute function private.calendario_entregar();

create or replace function public.inventario_selector_habitaciones(
  p_clave text,p_desde date,p_noches int,p_excluir_estadia bigint default null,
  p_excluir_anotada bigint default null,p_reserva_futura boolean default true
)
returns json language plpgsql security definer set search_path = '' as $$
declare actor jsonb; auth text; cfg private.inventario_config;
begin
  actor:=private.actor_operaciones(p_clave); auth:=actor->>'_auth_error';
  if auth is not null then return json_build_object('ok',false,'error',auth); end if;
  if coalesce(actor->>'rol','') not in ('admin','recepcion') then return json_build_object('ok',false,'error','sin_permiso'); end if;
  select * into cfg from private.inventario_config where id=1;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  if not cfg.habilitado then
    if p_desde is null or p_noches is null or p_noches not between 1 and 365 then
      return json_build_object('ok',false,'error','inventario_intervalo_invalido'); end if;
    return json_build_object('ok',true,'habilitado',false,'calendario',true,'habitaciones',(
      select coalesce(json_agg(json_build_object('id',h.id,'habitacion',h.habitacion,'estado',private.calendario_estado(h.id),
        'categoria_referencia',c.nombre,'disponible',x.estado='ok','motivo',x.estado)
        order by length(h.habitacion_key),h.habitacion_key),'[]'::json)
      from private.habitaciones_fisicas h left join private.catalogo c on c.id=h.categoria_referencia_id and c.tipo='categoria'
      cross join lateral (select private.calendario_conflicto(h.id,p_desde,p_desde+p_noches,p_excluir_estadia,p_excluir_anotada,not p_reserva_futura) estado) x
    ));
  end if;
  if p_desde is null or p_noches is null or p_noches not between 1 and 365 then return json_build_object('ok',false,'error','inventario_intervalo_invalido'); end if;
  return json_build_object('ok',true,'habilitado',true,'habitaciones',(
    select coalesce(json_agg(json_build_object('id',h.id,'habitacion',h.habitacion,'estado',h.estado_operativo,
      'categoria_referencia',c.nombre,'disponible',x.estado='ok','motivo',x.estado)
      order by (x.estado='ok') desc,h.habitacion_key),'[]'::json)
    from private.habitaciones_fisicas h left join private.catalogo c on c.id=h.categoria_referencia_id and c.tipo='categoria'
    cross join lateral (select private.inventario_validar_intervalo(h.habitacion,p_desde,p_desde+p_noches,p_excluir_estadia,p_excluir_anotada,false,p_reserva_futura) estado) x
  ));
end; $$;
revoke all on function public.inventario_selector_habitaciones(text,date,int,bigint,bigint,boolean) from public;
grant execute on function public.inventario_selector_habitaciones(text,date,int,bigint,bigint,boolean) to anon,authenticated;

create or replace function public.admin_inventario_ocupacion_guardar(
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
    if exists(select from private.estadias e where e.id=anterior.reserva_preparada_id and e.salio_en is null and e.anulada_en is null) then
      return json_build_object('ok',false,'error','inventario_ocupacion_reserva_conservar'); end if;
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
    if private.calendario_conflicto(h.id,d,fin,coalesce(candidata.id,anterior.reserva_preparada_id),null,false,anterior.id,true)<>'ok'
      or (p_accion='crear' and d=hoy and private.calendario_estado(h.id)='falta_limpiar') then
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

create or replace function public.admin_inventario_tablero_datos(p_clave text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  auth text;
  actor jsonb;
  cfg private.inventario_config;
begin
  auth := private.comprobar_clave(p_clave);
  if auth <> 'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor := private.actor(p_clave);
  if coalesce(actor->>'rol','')<>'admin' then
    return json_build_object('ok',false,'error','sin_permiso');
  end if;
  select * into cfg from private.inventario_config where id=1;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;

  return json_build_object(
    'ok',true,
    'abierto',not cfg.habilitado and not cfg.reservas_revisadas and not cfg.vinculacion_inicial_cerrada,
    'piloto_apagado',not cfg.habilitado,
    'habitaciones',(select coalesce(json_agg(json_build_object(
      'id',h.id,'habitacion',h.habitacion,'estado',h.estado_operativo,'categoria_referencia',(select nombre from private.catalogo where id=h.categoria_referencia_id and tipo='categoria'),
      'estado_desde',h.estado_desde,'estado_por',h.estado_por,'actualizado',h.actualizado
    ) order by h.habitacion_key),'[]'::json) from private.habitaciones_fisicas h),
    'vinculadas',(select coalesce(json_agg(json_build_object(
      'estadia_id',e.id,'numero',e.numero,'calendario',v.calendario,'habitacion',h.habitacion,'habitacion_reserva',e.habitacion,'habitacion_anterior',v.habitacion_anterior,
      'llegada',private.estadia_llegada(e.id),'llegada_real',e.llegada_real,
      'salida_prevista',private.estadia_salida(e.id),'salio_en',e.salio_en,
      'checkins',(select count(*)::int from private.checkins_activos c where c.estadia_id=e.id),
      'limpiada_en',(select max(l.limpiada_en) from private.habitaciones_limpiezas l
        where l.estadia_id=e.id and l.habitacion_id=v.habitacion_id
          and e.salio_en is not null and l.salida_verificada_en=e.salio_en and l.limpiada_en>=e.salio_en),
      'vinculado_en',v.vinculado_en
    ) order by v.vinculado_en desc),'[]'::json)
      from private.calendario_entregas v
      join private.estadias e on e.id=v.estadia_id
      join private.habitaciones_fisicas h on h.id=v.habitacion_id
      where e.anulada_en is null),
    'candidatas','[]'::json,'calendario',true
  );
end;
$$;

-- Physical links, including inconsistent legacy text, are authoritative for state and cleaning.
create or replace function public.admin_inventario_tablero_estado_guardar(
  p_clave text,p_habitacion_id bigint,p_estado text,p_motivo text
) returns json language plpgsql security definer set search_path = '' as $$
declare
  auth text; actor jsonb; v_alias text; h private.habitaciones_fisicas;
  ultima private.estadias; v_limpieza boolean; v_limpieza_registrada boolean:=false;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce(actor->>'rol','')<>'admin' then
    return json_build_object('ok',false,'error','sin_permiso');
  end if;
  v_alias:=coalesce(nullif(actor->>'alias',''),'Dueño');
  if p_estado is null or p_estado not in ('lista','falta_limpiar','fuera_servicio') then
    return json_build_object('ok',false,'error',case when p_estado='ocupada'
      then 'inventario_ocupada_requiere_checkin' else 'estado_invalido' end);
  end if;
  if p_motivo is null or length(btrim(p_motivo)) not between 5 and 300 or p_motivo ~ '[[:cntrl:]]' then
    return json_build_object('ok',false,'error','motivo_obligatorio');
  end if;
  select * into h from private.habitaciones_fisicas where id=p_habitacion_id;
  if not found then return json_build_object('ok',false,'error','habitacion_no_existe'); end if;
  perform private.habitacion_bloquear(h.habitacion_key);
  begin
    lock table private.estadias,private.checkins,private.inventario_vinculaciones_iniciales,
      private.habitaciones_fisicas,private.habitaciones_limpiezas,private.habitaciones_mantenimiento
      in share row exclusive mode nowait;
  exception when lock_not_available then
    return json_build_object('ok',false,'error','inventario_reintentar_actividad');
  end;
  select * into h from private.habitaciones_fisicas where id=p_habitacion_id for update;
  if not found then return json_build_object('ok',false,'error','habitacion_no_existe'); end if;

  if exists(select 1
      from private.calendario_entregas v
      join private.estadias e on e.id=v.estadia_id
      where e.anulada_en is null and e.salio_en is null
        and v.habitacion_id=h.id
        and (v.calendario or exists(select 1 from private.checkins_activos c where c.estadia_id=e.id))) then
    return json_build_object('ok',false,'error','inventario_checkin_real_requiere_salida');
  end if;
  if p_estado<>'fuera_servicio' and exists(select 1 from private.habitaciones_mantenimiento m
      where m.habitacion_id=h.id and m.resuelto_en is null and m.bloquea_oferta) then
    return json_build_object('ok',false,'error','inventario_mantenimiento_abierto');
  end if;

  perform set_config('app.inventario_actor',v_alias,true);
  perform set_config('app.inventario_rol','admin',true);
  perform set_config('app.inventario_motivo',btrim(p_motivo),true);
  if p_estado='lista' then
    select e.* into ultima
    from private.calendario_entregas v
    join private.estadias e on e.id=v.estadia_id
    where e.anulada_en is null and e.salio_en is not null
      and v.habitacion_id=h.id
    order by e.salio_en desc,e.id desc limit 1;
    if found then
      select exists(select 1 from private.habitaciones_limpiezas l
        where l.estadia_id=ultima.id and l.habitacion_id=h.id
          and l.salida_verificada_en=ultima.salio_en and l.limpiada_en>=ultima.salio_en)
        into v_limpieza;
      if not v_limpieza then
        insert into private.habitaciones_limpiezas
          (habitacion_id,estadia_id,salida_verificada_en,limpiada_en,limpiada_por,nota)
        values(h.id,ultima.id,ultima.salio_en,greatest(now(),ultima.salio_en),v_alias,btrim(p_motivo));
        v_limpieza_registrada:=true;
      end if;
    end if;
  end if;
  update private.habitaciones_fisicas set estado_operativo=p_estado,
    estado_origen=case when p_estado='fuera_servicio' then 'bloqueo_dueno' else null end,
    estado_desde=now(),estado_por=v_alias,actualizado=now(),actualizado_por=v_alias
    where id=h.id;
  perform private.auditar('admin','inventario_tablero_estado_guardar',null,
    jsonb_build_object('habitacion_id',h.id,'habitacion',h.habitacion,
      'anterior',h.estado_operativo,'nuevo',p_estado,'motivo',btrim(p_motivo),'por',v_alias));
  return json_build_object('ok',true,'id',h.id,'estado',p_estado,'limpieza_registrada',v_limpieza_registrada);
end;
$$;

create or replace function public.admin_inventario_tablero_config_guardar(
  p_clave text,p_cambios jsonb
) returns json language plpgsql security definer set search_path = '' as $$
declare
  auth text; actor jsonb; v_alias text; cfg private.inventario_config;
  item jsonb; room private.habitaciones_fisicas; stay_id bigint; room_id bigint;
  state text; reason text; revision timestamptz; solicitud uuid; r json;
  v_detail text; v_changed integer:=0; v_linked integer:=0;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce(actor->>'rol','')<>'admin' then
    return json_build_object('ok',false,'error','sin_permiso');
  end if;
  v_alias:=coalesce(nullif(actor->>'alias',''),'Dueño');
  if p_cambios is null or jsonb_typeof(p_cambios)<>'array' or jsonb_array_length(p_cambios)>100 then
    return json_build_object('ok',false,'error','inventario_config_lista_invalida');
  end if;
  select * into cfg from private.inventario_config where id=1 for update;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  if cfg.habilitado or cfg.reservas_revisadas then
    return json_build_object('ok',false,'error','inventario_configuracion_cerrada');
  end if;
  if cfg.vinculacion_inicial_cerrada then
    return json_build_object('ok',false,'error','inventario_configuracion_cerrada');
  end if;
  begin
    lock table private.estadias,private.checkins,private.reservas_anotadas,
      private.estadia_extensiones,private.inventario_vinculaciones_iniciales,
      private.habitaciones_fisicas,private.habitaciones_limpiezas,
      private.habitaciones_mantenimiento in share row exclusive mode nowait;
  exception when lock_not_available then
    return json_build_object('ok',false,'error','inventario_reintentar_actividad');
  end;

  -- Validate JSON types and casts before using them in sort/group expressions.
  -- This keeps malformed input on the normal error path and prevents numeric
  -- spellings such as "01" and "1" from naming the same room twice.
  for item in select value from jsonb_array_elements(p_cambios) loop
    if jsonb_typeof(item) is distinct from 'object' then
      return json_build_object('ok',false,'error','inventario_config_lista_invalida');
    end if;
    begin
      room_id:=nullif(item->>'habitacion_id','')::bigint;
      state:=item->>'estado';
      reason:=btrim(coalesce(item->>'motivo',''));
      revision:=nullif(item->>'actualizado','')::timestamptz;
      stay_id:=null;
      solicitud:=null;
      if state='ocupada' then
        stay_id:=nullif(item->>'estadia_id','')::bigint;
        solicitud:=nullif(item->>'solicitud','')::uuid;
      end if;
    exception when others then
      return json_build_object('ok',false,'error','inventario_config_lista_invalida');
    end;
    if room_id is null or room_id<=0 or state is null
      or state not in ('lista','ocupada','falta_limpiar','fuera_servicio')
      or revision is null or length(reason) not between 5 and 300 or reason ~ '[[:cntrl:]]' then
      return json_build_object('ok',false,'error','inventario_config_lista_invalida');
    end if;
    if state='ocupada' and (stay_id is null or solicitud is null) then
      return json_build_object('ok',false,'error','inventario_config_checkin_obligatorio');
    end if;
  end loop;

  if jsonb_array_length(p_cambios)>0 and (
    select count(*)<>count(distinct (x->>'habitacion_id')::bigint)
      from jsonb_array_elements(p_cambios) x) then
    return json_build_object('ok',false,'error','inventario_config_habitacion_repetida');
  end if;
  if jsonb_array_length(p_cambios)>0 and (
    select count(*)<>count(distinct nullif(x->>'estadia_id','')::bigint)
      from jsonb_array_elements(p_cambios) x where x->>'estado'='ocupada') then
    return json_build_object('ok',false,'error','inventario_config_checkin_repetido');
  end if;

  -- Validate the whole batch before any state, link or close write.
  for item in select value from jsonb_array_elements(p_cambios) order by (value->>'habitacion_id')::bigint loop
    begin
      room_id:=(item->>'habitacion_id')::bigint;
      state:=item->>'estado';
      reason:=btrim(coalesce(item->>'motivo',''));
      revision:=nullif(item->>'actualizado','')::timestamptz;
    exception when others then
      return json_build_object('ok',false,'error','inventario_config_lista_invalida');
    end;
    if room_id is null or state not in ('lista','ocupada','falta_limpiar','fuera_servicio')
      or revision is null or length(reason) not between 5 and 300 or reason ~ '[[:cntrl:]]' then
      return json_build_object('ok',false,'error','inventario_config_lista_invalida');
    end if;
    select * into room from private.habitaciones_fisicas where id=room_id for update;
    if not found then return json_build_object('ok',false,'error','habitacion_no_existe'); end if;
    if room.actualizado is distinct from revision then
      return json_build_object('ok',false,'error','inventario_config_cambio_concurrente','habitacion',room.habitacion);
    end if;
    if state='ocupada' then
      begin stay_id:=nullif(item->>'estadia_id','')::bigint;
      exception when others then return json_build_object('ok',false,'error','inventario_config_checkin_obligatorio'); end;
      if stay_id is null or not private.inventario_vinculacion_inicial_destino_valido(stay_id,room_id) then
        return json_build_object('ok',false,'error','inventario_config_checkin_no_disponible','habitacion',room.habitacion);
      end if;
      if exists(select 1 from private.inventario_vinculaciones_iniciales v where v.estadia_id=stay_id) then
        return json_build_object('ok',false,'error','inventario_inicial_ya_vinculada','habitacion',room.habitacion);
      end if;
    else
      if exists(select 1 from private.calendario_entregas v
        join private.estadias e on e.id=v.estadia_id
        where e.anulada_en is null and e.salio_en is null
          and v.habitacion_id=room.id
          and (v.calendario or exists(select 1 from private.checkins_activos c where c.estadia_id=e.id))) then
        return json_build_object('ok',false,'error','inventario_checkin_real_requiere_salida','habitacion',room.habitacion);
      end if;
      if state<>'fuera_servicio' and exists(select 1 from private.habitaciones_mantenimiento m
        where m.habitacion_id=room.id and m.resuelto_en is null and m.bloquea_oferta) then
        return json_build_object('ok',false,'error','inventario_mantenimiento_abierto','habitacion',room.habitacion);
      end if;
    end if;
  end loop;

  -- All writes run inside a subtransaction. Any unexpected rejected RPC rolls
  -- back prior writes in this batch, including links and the configuration close.
  begin
    for item in select value from jsonb_array_elements(p_cambios) order by (value->>'habitacion_id')::bigint loop
      room_id:=(item->>'habitacion_id')::bigint;
      state:=item->>'estado';
      reason:=btrim(item->>'motivo');
      if state='ocupada' then
        r:=public.admin_inventario_vincular_estadia_inicial(
          p_clave,nullif(item->>'solicitud','')::uuid,(item->>'estadia_id')::bigint,
          (select h.habitacion from private.habitaciones_fisicas h where h.id=room_id),reason);
        if coalesce((r->>'ok')::boolean,false) is not true then
          raise exception using errcode='P0001',message='inventario_config_rpc_rechazada',detail=r::text;
        end if;
        v_linked:=v_linked+1;
      else
        r:=public.admin_inventario_tablero_estado_guardar(p_clave,room_id,state,reason);
        if coalesce((r->>'ok')::boolean,false) is not true then
          raise exception using errcode='P0001',message='inventario_config_rpc_rechazada',detail=r::text;
        end if;
      end if;
      v_changed:=v_changed+1;
    end loop;
    update private.inventario_config set vinculacion_inicial_cerrada=true,
      actualizado_en=now(),actualizado_por=v_alias where id=1;
    perform private.auditar('admin','inventario_tablero_config_guardar',null,
      jsonb_build_object('actor',v_alias,'rol','admin','habitaciones_actualizadas',v_changed,
        'vinculos',v_linked,'por_verificar_preservadas',true,'piloto_apagado',not cfg.habilitado));
  exception when others then
    get stacked diagnostics v_detail = pg_exception_detail;
    if sqlerrm='inventario_config_rpc_rechazada' and v_detail is not null then
      return (v_detail::jsonb)||jsonb_build_object('batch_revertido',true);
    end if;
    return json_build_object('ok',false,'error','inventario_config_no_guardada','batch_revertido',true);
  end;
  return json_build_object('ok',true,'cerrada',true,'habitaciones_actualizadas',v_changed,
    'vinculos',v_linked,'por_verificar_preservadas',true,'piloto_apagado',not cfg.habilitado);
end;
$$;

create or replace function public.admin_inventario_tablero_config_guardar_checkins(p_clave text,p_cambios jsonb)
returns json language plpgsql security definer set search_path='' as $$
declare auth text; actor jsonb; cfg private.inventario_config; item jsonb; cid bigint; eid bigint;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce(actor->>'rol','')<>'admin' then return json_build_object('ok',false,'error','sin_permiso'); end if;
  if p_cambios is null or jsonb_typeof(p_cambios)<>'array' then return json_build_object('ok',false,'error','inventario_config_lista_invalida'); end if;
  select * into cfg from private.inventario_config where id=1 for update;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  begin
    lock table private.checkins in share row exclusive mode nowait;
  exception when lock_not_available then return json_build_object('ok',false,'error','inventario_reintentar_actividad'); end;
  for item in select value from jsonb_array_elements(p_cambios) loop
    if item->>'estado'='ocupada' then
      begin cid:=nullif(item->>'checkin_id','')::bigint; eid:=nullif(item->>'estadia_id','')::bigint;
      exception when others then return json_build_object('ok',false,'error','inventario_config_checkin_obligatorio'); end;
      if cid is null or eid is null or not exists(
        select 1 from private.checkins c where c.id=cid and c.estadia_id=eid and c.quitado_en is null
      ) then return json_build_object('ok',false,'error','inventario_config_checkin_no_disponible'); end if;
    end if;
  end loop;
  return public.admin_inventario_tablero_config_guardar(p_clave,p_cambios);
end;
$$;
revoke all on function public.admin_inventario_tablero_config_guardar_checkins(text,jsonb) from public;
grant execute on function public.admin_inventario_tablero_config_guardar_checkins(text,jsonb) to anon,authenticated;

create or replace function public.admin_inventario_ocupaciones_fechadas(p_clave text)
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
      'checkin_preparado',(select min(c.id) from private.checkins_activos c where c.estadia_id=o.reserva_preparada_id),
      'reserva_preparada_abierta',exists(select 1 from private.estadias e
        where e.id=o.reserva_preparada_id and e.anulada_en is null and e.salio_en is null),
      'estado',case when o.terminada_en is not null then 'falta_limpiar'
        else private.inventario_ocupacion_estado(o.desde,o.hasta,now()) end
    ) order by o.desde,o.id),'[]'::json) from private.inventario_ocupaciones_fechadas o
    where o.estadia_id is null and o.limpiada_en is null and o.anulada_en is null));
end;
$lectura$;
commit;
