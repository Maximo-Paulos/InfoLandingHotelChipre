-- Close the one-time initial linking workflow independently from pilot
-- activation/review. Initial-link destinations are advisory only; the existing
-- atomic mapping RPC remains authoritative and revalidates every write.
begin;

alter table private.inventario_config
  add column if not exists vinculacion_inicial_cerrada boolean not null default false;

create or replace function private.inventario_vinculacion_inicial_destino_valido(
  p_estadia_id bigint,p_habitacion_id bigint
) returns boolean language plpgsql stable security definer set search_path = '' as $$
declare
  e private.estadias; h private.habitaciones_fisicas;
  v_inicio date; v_fin date; v_fin_ocupacion date;
  v_inicio_ts timestamptz; v_fin_ts timestamptz; otra record;
  v_origen text; v_ambiguas int;
begin
  select * into e from private.estadias where id=p_estadia_id;
  select * into h from private.habitaciones_fisicas where id=p_habitacion_id;
  if not found or e.id is null or e.anulada_en is not null or e.salio_en is not null
    or h.estado_operativo not in ('por_verificar','lista') then return false; end if;
  if not exists(select 1 from private.checkins_activos c where c.estadia_id=e.id) then return false; end if;
  v_inicio:=private.estadia_llegada(e.id); v_fin:=private.estadia_salida(e.id);
  if v_inicio is null or v_fin is null or v_fin<=v_inicio then return false; end if;
  v_origen:=upper(private.habitacion_normal(e.habitacion));
  if exists(select 1 from private.habitaciones_fisicas x where x.habitacion_key=v_origen) then return false; end if;
  select count(*)::int into v_ambiguas from private.estadias x
    where x.id<>e.id and x.anulada_en is null and x.salio_en is null
      and upper(private.habitacion_normal(x.habitacion))=v_origen
      and exists(select 1 from private.checkins_activos c where c.estadia_id=x.id);
  if v_ambiguas>0 then return false; end if;
  v_fin_ocupacion:=greatest(v_fin,(now() at time zone 'America/Argentina/Buenos_Aires')::date+1);
  v_inicio_ts:=(v_inicio+time '14:00') at time zone 'America/Argentina/Buenos_Aires';
  v_fin_ts:=(v_fin_ocupacion+time '10:00') at time zone 'America/Argentina/Buenos_Aires';

  -- Match the write RPC's conservative rules: any other active stay assigned
  -- to this physical room excludes it from the chooser.
  if exists(select 1 from private.estadias x where x.id<>e.id and x.anulada_en is null
      and x.salio_en is null
      and upper(private.habitacion_normal(x.habitacion))=h.habitacion_key) then return false; end if;
  for otra in
    select x.salio_en,private.estadia_llegada(x.id) llegada
    from private.estadias x where x.id<>e.id and x.anulada_en is null and x.salio_en is not null
      and upper(private.habitacion_normal(x.habitacion))=h.habitacion_key order by x.id
  loop
    if otra.llegada is null then
      if otra.salio_en>v_inicio_ts then return false; end if;
    elsif (otra.llegada+time '14:00') at time zone 'America/Argentina/Buenos_Aires' < v_fin_ts
       and v_inicio_ts < otra.salio_en then return false;
    end if;
  end loop;
  if exists(select 1 from private.reservas_anotadas a where a.cancelada_en is null and a.estadia_id is null
      and upper(private.habitacion_normal(a.habitacion))=h.habitacion_key
      and (a.fecha_ingreso is null or a.noches is null or a.noches<1)) then return false; end if;
  if exists(select 1 from private.reservas_anotadas a where a.cancelada_en is null and a.estadia_id is null
      and upper(private.habitacion_normal(a.habitacion))=h.habitacion_key
      and (a.fecha_ingreso+time '14:00') at time zone 'America/Argentina/Buenos_Aires' < v_fin_ts
      and v_inicio_ts < (a.fecha_ingreso+a.noches+time '10:00') at time zone 'America/Argentina/Buenos_Aires') then return false; end if;
  if exists(select 1 from private.habitaciones_mantenimiento m where m.habitacion_id=h.id
      and m.resuelto_en is null and m.bloquea_oferta and m.inicia<v_fin_ts
      and coalesce(m.termina,'infinity'::timestamptz)>v_inicio_ts) then return false; end if;
  return true;
end;
$$;
revoke all on function private.inventario_vinculacion_inicial_destino_valido(bigint,bigint) from public,anon,authenticated;

create or replace function public.admin_inventario_vinculaciones_iniciales(p_clave text)
returns json language plpgsql security definer set search_path = '' as $$
declare auth text; actor jsonb; cfg private.inventario_config;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce((actor->>'dueno')::boolean,false) is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  select * into cfg from private.inventario_config where id=1;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  if cfg.habilitado or cfg.reservas_revisadas or cfg.vinculacion_inicial_cerrada then
    return json_build_object('ok',true,'abierto',false,'cerrada',true,'candidatas','[]'::json);
  end if;
  return json_build_object('ok',true,'abierto',true,'cerrada',false,'candidatas',(
    select coalesce(json_agg(json_build_object(
      'estadia_id',e.id,
      'habitacion_origen',e.habitacion,
      'llegada',private.estadia_llegada(e.id),
      'llegada_real',e.llegada_real,
      'salida_prevista',private.estadia_salida(e.id),
      'checkins',(select count(*)::int from private.checkins_activos c where c.estadia_id=e.id),
      'origen_ambiguo',(select count(*) from private.estadias x where x.anulada_en is null and x.salio_en is null
        and upper(private.habitacion_normal(x.habitacion))=upper(private.habitacion_normal(e.habitacion))
        and exists(select 1 from private.checkins_activos c where c.estadia_id=x.id))>1,
      'fechas_verificables',private.estadia_llegada(e.id) is not null and private.estadia_salida(e.id)>private.estadia_llegada(e.id),
      'destinos',coalesce((select json_agg(json_build_object('id',h.id,'habitacion',h.habitacion,'estado',h.estado_operativo)
        order by (h.estado_operativo='lista') desc,h.habitacion_key)
        from private.habitaciones_fisicas h where private.inventario_vinculacion_inicial_destino_valido(e.id,h.id)),'[]'::json)
    ) order by e.id),'[]'::json)
    from private.estadias e
    where e.anulada_en is null and e.salio_en is null
      and exists(select 1 from private.checkins_activos c where c.estadia_id=e.id)
      and not exists(select 1 from private.habitaciones_fisicas h
        where h.habitacion_key=upper(private.habitacion_normal(e.habitacion)))
  ));
end;
$$;
revoke all on function public.admin_inventario_vinculaciones_iniciales(text) from public;
grant execute on function public.admin_inventario_vinculaciones_iniciales(text) to anon,authenticated;

create or replace function public.admin_inventario_vinculacion_inicial_cerrar(p_clave text)
returns json language plpgsql security definer set search_path = '' as $$
declare auth text; actor jsonb; cfg private.inventario_config; v_alias text; v_pendientes int;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce((actor->>'dueno')::boolean,false) is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  v_alias:=coalesce(nullif(actor->>'alias',''),'Dueño');
  select * into cfg from private.inventario_config where id=1 for update;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  if cfg.vinculacion_inicial_cerrada or cfg.reservas_revisadas then
    return json_build_object('ok',true,'cerrada',true,'idempotente',true,'piloto_apagado',not cfg.habilitado);
  end if;
  if cfg.habilitado then return json_build_object('ok',false,'error','inventario_activo'); end if;
  begin
    lock table private.estadias,private.checkins,private.reservas_anotadas,
      private.estadia_extensiones,private.habitaciones_limpiezas,
      private.habitaciones_mantenimiento,private.habitaciones_fisicas
      in share row exclusive mode nowait;
  exception when lock_not_available then
    return json_build_object('ok',false,'error','inventario_reintentar_actividad');
  end;
  select count(*)::int into v_pendientes
  from private.estadias e
  where e.anulada_en is null and e.salio_en is null
    and exists(select 1 from private.checkins_activos c where c.estadia_id=e.id)
    and not exists(select 1 from private.habitaciones_fisicas h
      where h.habitacion_key=upper(private.habitacion_normal(e.habitacion)));
  if v_pendientes>0 then
    return json_build_object('ok',false,'error','inventario_vinculaciones_pendientes','pendientes',v_pendientes);
  end if;
  update private.inventario_config set vinculacion_inicial_cerrada=true,
    actualizado_en=now(),actualizado_por=v_alias where id=1;
  perform private.auditar('admin','inventario_vinculacion_inicial_cerrar',null,
    jsonb_build_object('alias',v_alias,'rol','admin','pendientes',0,'piloto_apagado',true));
  return json_build_object('ok',true,'cerrada',true,'idempotente',false,'piloto_apagado',true);
end;
$$;
revoke all on function public.admin_inventario_vinculacion_inicial_cerrar(text) from public;
grant execute on function public.admin_inventario_vinculacion_inicial_cerrar(text) to anon,authenticated;

-- The older mapping RPC predates the explicit close flag. This guard makes a
-- late/stale call fail in the same transaction, rolling back its preceding
-- updates to estadias/checkins/reservas_anotadas.
create or replace function private.inventario_vinculacion_inicial_guardar_abierta()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if coalesce((select vinculacion_inicial_cerrada from private.inventario_config where id=1),false) then
    raise exception using errcode='P0001',message='inventario_vinculacion_inicial_cerrada';
  end if;
  return new;
end;
$$;
revoke all on function private.inventario_vinculacion_inicial_guardar_abierta() from public,anon,authenticated;
drop trigger if exists inventario_vinculacion_inicial_solo_abierta on private.inventario_vinculaciones_iniciales;
create trigger inventario_vinculacion_inicial_solo_abierta before insert on private.inventario_vinculaciones_iniciales
for each row execute function private.inventario_vinculacion_inicial_guardar_abierta();

comment on column private.inventario_config.vinculacion_inicial_cerrada is
  'Owner-only one-time mapping workflow closed without enabling inventory or reminders; does not assert full reservation coverage.';
comment on function public.admin_inventario_vinculacion_inicial_cerrar(text) is
  'Owner-only explicit close of initial stay-to-room mapping. Refuses while an active checked-in stay lacks an exact physical-room match. Does not enable inventory or notifications.';

commit;
