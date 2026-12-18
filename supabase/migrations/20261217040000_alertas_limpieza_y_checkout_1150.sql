-- Aviso de limpieza en recambio del día y control de salidas 11:50.
-- Opt-in mediante salidas_recordatorios_config + inventario_config. Sin checkout automático.
begin;

create table if not exists private.alertas_operativas_enviadas (
  fecha_local date not null,
  tipo text not null check (tipo in ('reserva_limpieza','salida_1150')),
  referencia_id bigint not null,
  habitacion text not null,
  creado_en timestamptz not null default now(),
  primary key (fecha_local,tipo,referencia_id)
);
alter table private.alertas_operativas_enviadas enable row level security;
revoke all on private.alertas_operativas_enviadas from public,anon,authenticated;
comment on table private.alertas_operativas_enviadas is 'Dedupe privado de avisos room-only; no contiene datos de huéspedes.';

-- Destino directo de los avisos de limpieza para recepción; conserva los demás destinos.
create or replace function private.push_enviar(p_tipo text, p_titulo text, p_cuerpo text, p_tag text, p_roles text[], p_excluir bigint default null, p_solo bigint default null)
returns void language plpgsql security definer set search_path = '' as $$
declare cfg private.push_config; v_subs jsonb; v_n int; v_cola bigint;
begin
  select * into cfg from private.push_config where id=1;
  select coalesce(jsonb_agg(jsonb_build_object('endpoint',s.endpoint,'p256dh',s.p256dh,'auth',s.auth,'rol',s.rol,
    'url',case when p_tipo='salidas_diarias' then '#/recepcion/salidas'
      when p_tipo='habitaciones_limpieza' and s.rol='recepcion' then '#/recepcion/habitaciones'
      when s.rol='admin' then '#/admin' when p_tipo='anotada' then '#/recepcion/reservas' else '#/recepcion' end)),'[]'::jsonb),count(*)::int
    into v_subs,v_n from private.push_suscripciones s
    join private.sesiones x on x.token_hash=s.sesion_hash and x.revocada_en is null and x.vence>now()
   where (p_solo is not null and s.id=p_solo)
      or (p_solo is null and s.rol=any(p_roles) and s.usuario_id is distinct from p_excluir);
  if v_n=0 then return; end if;
  delete from private.push_cola where creado<now()-interval '3 days';
  delete from private.push_suscripciones where visto<now()-interval '45 days';
  insert into private.push_cola(tipo,titulo,cuerpo,destinos) values(p_tipo,left(p_titulo,100),left(p_cuerpo,250),v_n) returning id into v_cola;
  if cfg.url is not null and cfg.secreto is not null
     and exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='net' and p.proname='http_post') then
    execute 'select net.http_post(url := $1, headers := $2, body := $3, timeout_milliseconds := 10000)'
      using cfg.url,jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||cfg.secreto),
        jsonb_build_object('titulo',left(p_titulo,100),'cuerpo',left(p_cuerpo,250),'tag',p_tag,'tipo',p_tipo,'suscripciones',v_subs);
    update private.push_cola set enviado=true where id=v_cola;
  end if;
exception when others then null;
end; $$;
revoke all on function private.push_enviar(text,text,text,text,text[],bigint,bigint) from public,anon,authenticated;

-- Aviso posterior al guardado, pero dentro de la misma transacción: si la reserva
-- no se guarda, el evento tampoco. Solo fecha de ingreso HOY y habitación pendiente
-- de limpieza. Puede ser un checkout de ayer aún sin limpiar; una reserva futura no dispara.
create or replace function private.alerta_reserva_habitacion_limpieza()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_hoy date; v_habitacion text; v_key text; v_hid bigint; v_insertado int;
begin
  if not coalesce((select habilitado from private.salidas_recordatorios_config where id=1),false)
     or not coalesce((select habilitado from private.inventario_config where id=1),false) then return new; end if;
  v_hoy := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
  if new.cancelada_en is not null or new.estadia_id is not null or new.fecha_ingreso is distinct from v_hoy then return new; end if;
  v_habitacion := nullif(btrim(new.habitacion),'');
  if v_habitacion is null then return new; end if;
  v_key := upper(private.habitacion_normal(v_habitacion));
  select h.id into v_hid from private.habitaciones_fisicas h
   where h.habitacion_key=v_key and h.estado_operativo='falta_limpiar';
  if v_hid is null then return new; end if;
  insert into private.alertas_operativas_enviadas(fecha_local,tipo,referencia_id,habitacion)
    values(v_hoy,'reserva_limpieza',new.id,v_habitacion) on conflict do nothing;
  get diagnostics v_insertado=row_count;
  if v_insertado=1 then
    perform private.push_enviar('habitaciones_limpieza','Limpieza pendiente',
      format('La habitación %s tiene una reserva para hoy y sigue pendiente de limpieza. Revisá Estado de habitaciones.',v_habitacion),
      'limpieza-reserva-'||v_hoy::text||'-'||new.id::text,array['recepcion']);
  end if;
  return new;
end; $$;
revoke all on function private.alerta_reserva_habitacion_limpieza() from public,anon,authenticated;
drop trigger if exists reservas_anotadas_alerta_limpieza on private.reservas_anotadas;
create trigger reservas_anotadas_alerta_limpieza
after insert or update of habitacion,fecha_ingreso,cancelada_en,estadia_id on private.reservas_anotadas
for each row execute function private.alerta_reserva_habitacion_limpieza();

create or replace function private.push_salidas_sin_registrar_1150(p_ahora timestamptz default now())
returns json language plpgsql security definer set search_path = '' as $$
declare v_local timestamp without time zone; v_fecha date; v_insertados int; v_habitaciones text;
begin
  if not coalesce((select habilitado from private.salidas_recordatorios_config where id=1),false)
     or not coalesce((select habilitado from private.inventario_config where id=1),false) then
    return json_build_object('ok',true,'motivo','apagado');
  end if;
  v_local:=date_trunc('minute',p_ahora at time zone 'America/Argentina/Buenos_Aires');
  -- Catch up if the minutely scheduler missed the exact minute. Daily row-level
  -- dedupe below still guarantees one reminder per pending stay.
  if v_local::time < time '11:50' then return json_build_object('ok',true,'motivo','fuera_de_horario'); end if;
  v_fecha:=v_local::date;
  -- Intencionalmente NO consulta salidas_responsables: el recordatorio de 11:50
  -- es para toda recepción, aun cuando alguien haya tocado «Yo me ocupo».
  insert into private.alertas_operativas_enviadas(fecha_local,tipo,referencia_id,habitacion)
  select v_fecha,'salida_1150',e.id,e.habitacion
    from private.estadias e
   where e.anulada_en is null and e.salio_en is null
     and exists(select 1 from private.checkins_activos c where c.estadia_id=e.id)
     and private.salidas_checkout_local(e.id) is not null
     and private.salidas_checkout_local(e.id)::date=v_fecha
     and private.salidas_checkout_local(e.id)::time=time '10:00'
   on conflict do nothing;
  get diagnostics v_insertados=row_count;
  if v_insertados>0 then
    select string_agg(distinct habitacion,', ' order by habitacion) into v_habitaciones
      from private.alertas_operativas_enviadas where fecha_local=v_fecha and tipo='salida_1150';
    perform private.push_enviar('salidas_diarias','Salida pendiente de registrar',
      format('Salidas pendientes de registrar: hab. %s. Revisá Salidas; no se realizó ningún checkout automático.',left(coalesce(v_habitaciones,''),150)),
      'salida-1150-'||v_fecha::text,array['recepcion']);
  end if;
  return json_build_object('ok',true,'fecha',v_fecha,'avisos',v_insertados,'motivo','procesado');
end; $$;
revoke all on function private.push_salidas_sin_registrar_1150(timestamptz) from public,anon,authenticated;

-- Reemplaza solo la función invocada por el job ya administrado por el dueño.
-- No programa cron ni cambia flags. 11:50 se evalúa aparte del ritmo 30/15/0.
create or replace function private.push_salidas_recordatorios(p_ahora timestamptz default now())
returns json language plpgsql security definer set search_path = '' as $$
declare v_local timestamp without time zone; v_fecha date; v_minuto time; x record; v_insertado int; v_etapa text; v_cuerpo text; v_tag text; v_fallo_1150 boolean:=false;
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
  -- Keep an exception in the separate 11:50 reminder from rolling back the
  -- already-enqueued 30/15/0 notifications in this scheduler transaction.
  begin
    perform private.push_salidas_sin_registrar_1150(p_ahora);
  exception when others then
    v_fallo_1150:=true;
  end;
  return json_build_object('ok',true,'fecha',v_fecha,'minuto',v_minuto,'motivo','procesado','fallo_1150_aislado',v_fallo_1150);
end; $$;
revoke all on function private.push_salidas_recordatorios(timestamptz) from public,anon,authenticated;

commit;
