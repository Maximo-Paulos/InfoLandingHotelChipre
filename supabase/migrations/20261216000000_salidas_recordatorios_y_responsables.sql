-- Avisos cercanos a la salida y asignación «Yo me ocupo».
-- Opt-in, sin PII en push y sin tocar reservas ni cobros.
begin;

create table if not exists private.salidas_recordatorios_config (
  id smallint primary key check (id=1),
  habilitado boolean not null default false,
  cambiado_en timestamptz not null default now(),
  cambiado_por text
);
insert into private.salidas_recordatorios_config(id,habilitado) values (1,false) on conflict (id) do nothing;
alter table private.salidas_recordatorios_config enable row level security;
revoke all on private.salidas_recordatorios_config from public,anon,authenticated;

-- La clave incluye el horario previsto vigente. Si cambia la salida, el reclamo anterior
-- queda como historial auditable pero deja de silenciar los avisos del horario nuevo.
create table if not exists private.salidas_responsables (
  estadia_id bigint primary key references private.estadias(id),
  salida_prevista timestamptz not null,
  usuario_id bigint not null,
  alias text not null,
  rol text not null check (rol in ('admin','recepcion')),
  tomado_en timestamptz not null default now(),
  liberado_en timestamptz,
  liberado_por text
);
alter table private.salidas_responsables enable row level security;
revoke all on private.salidas_responsables from public,anon,authenticated;

-- Un registro por minuto y etapa, incluso si el scheduler reintenta la misma ejecución.
create table if not exists private.salidas_recordatorios_enviados (
  fecha_local date not null,
  minuto_local time not null,
  etapa text not null check (etapa in ('30','15','0','reaviso')),
  cantidad int not null check (cantidad>0),
  creado_en timestamptz not null default now(),
  primary key(fecha_local,minuto_local,etapa)
);
alter table private.salidas_recordatorios_enviados enable row level security;
revoke all on private.salidas_recordatorios_enviados from public,anon,authenticated;

create or replace function private.salidas_checkout_local(p_id bigint)
returns timestamp without time zone language sql stable security definer set search_path = '' as $$
  select case when private.estadia_salida(p_id) is null then null
    else private.estadia_salida(p_id)+coalesce(private.estadia_hora_salida(p_id),time '10:00') end
$$;
revoke all on function private.salidas_checkout_local(bigint) from public,anon,authenticated;

-- Una vez que cambia la salida o se cierra/anula la estadía, un reclamo anterior
-- se libera de forma definitiva: no vuelve a activarse si luego se restaura la hora vieja.
create or replace function private.salidas_responsable_invalidar(p_estadia_id bigint,p_forzar boolean default false)
returns void language plpgsql security definer set search_path = '' as $$
declare v_actual timestamptz;
begin
  v_actual:=private.salidas_checkout_local(p_estadia_id) at time zone 'America/Argentina/Buenos_Aires';
  update private.salidas_responsables set liberado_en=now(),liberado_por='Sistema (salida cambió)'
    where estadia_id=p_estadia_id and liberado_en is null
      and (p_forzar or salida_prevista is distinct from v_actual);
  if found then
    perform private.auditar('sistema','salida_responsable_liberar',p_estadia_id,
      jsonb_build_object('alias','Sistema','rol','sistema','motivo','salida_cambio_o_cierre','salida_actual',v_actual));
  end if;
end; $$;
revoke all on function private.salidas_responsable_invalidar(bigint,boolean) from public,anon,authenticated;

create or replace function private.salidas_responsable_estadia_trigger()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform private.salidas_responsable_invalidar(new.id,new.salio_en is not null or new.anulada_en is not null);
  return new;
end; $$;
revoke all on function private.salidas_responsable_estadia_trigger() from public,anon,authenticated;
drop trigger if exists salidas_responsable_estadia_actualizar on private.estadias;
create trigger salidas_responsable_estadia_actualizar after update of noche_operativa,noches,llegada_real,salio_en,anulada_en on private.estadias
  for each row execute function private.salidas_responsable_estadia_trigger();

create or replace function private.salidas_responsable_extension_trigger()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform private.salidas_responsable_invalidar(case when tg_op='DELETE' then old.estadia_id else new.estadia_id end,false);
  return case when tg_op='DELETE' then old else new end;
end; $$;
revoke all on function private.salidas_responsable_extension_trigger() from public,anon,authenticated;
drop trigger if exists salidas_responsable_extension_cambio on private.estadia_extensiones;
create trigger salidas_responsable_extension_cambio after insert or delete or update of salida_anterior,salida_hora,reemplazada_en,anulada_en on private.estadia_extensiones
  for each row execute function private.salidas_responsable_extension_trigger();

create or replace function public.recepcion_salidas_responsables(p_clave text)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; a jsonb; cfg private.checkin_config; v_dueno boolean; v_hoy date; v_dias int;
begin
  r:=private.comprobar_recepcion(p_clave);
  if r<>'ok' then return json_build_object('ok',false,'error',r); end if;
  a:=private.actor(p_clave); v_dueno:=coalesce((a->>'dueno')::boolean,false);
  select * into cfg from private.checkin_config where id=1;
  v_hoy:=(now() at time zone 'America/Argentina/Buenos_Aires')::date;
  v_dias:=case when v_dueno then 60 else cfg.dias_recepcion end;
  return json_build_object('ok',true,'responsables',coalesce((
    select json_agg(json_build_object('estadia_id',x.estadia_id,'alias',x.alias,'rol',x.rol,
      'tomado_en',x.tomado_en,'propia',x.usuario_id=coalesce((a->>'id')::bigint,-1)) order by x.estadia_id)
    from private.salidas_responsables x join private.estadias e on e.id=x.estadia_id
    where x.liberado_en is null and x.salida_prevista=(private.salidas_checkout_local(e.id) at time zone 'America/Argentina/Buenos_Aires')
      and e.anulada_en is null and e.salio_en is null
      and exists(select 1 from private.checkins_activos c where c.estadia_id=e.id)
      and private.estadia_salida(e.id) between v_hoy-v_dias and v_hoy+v_dias
  ),'[]'::json));
end; $$;
revoke all on function public.recepcion_salidas_responsables(text) from public;
grant execute on function public.recepcion_salidas_responsables(text) to anon,authenticated;

create or replace function public.recepcion_salida_ocupar(p_clave text,p_estadia_id bigint,p_reasignar boolean default false)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; a jsonb; e private.estadias; v_salida timestamp without time zone; v_ts timestamptz; prev private.salidas_responsables; v_owner boolean; v_alias text; v_uid bigint; v_rol text;
begin
  r:=private.comprobar_recepcion(p_clave); if r<>'ok' then return json_build_object('ok',false,'error',r); end if;
  a:=private.actor(p_clave); v_owner:=coalesce((a->>'dueno')::boolean,false); v_alias:=coalesce(a->>'alias','Recepción'); v_uid:=coalesce((a->>'id')::bigint,-1); v_rol:=coalesce(a->>'rol','recepcion');
  select * into e from private.estadias where id=p_estadia_id for update;
  if not found or e.anulada_en is not null then return json_build_object('ok',false,'error','no_existe'); end if;
  if e.salio_en is not null or not exists(select 1 from private.checkins_activos c where c.estadia_id=e.id) then return json_build_object('ok',false,'error','salida_no_pendiente'); end if;
  v_salida:=private.salidas_checkout_local(e.id); if v_salida is null then return json_build_object('ok',false,'error','salida_desconocida'); end if;
  v_ts:=v_salida at time zone 'America/Argentina/Buenos_Aires';
  select * into prev from private.salidas_responsables where estadia_id=e.id for update;
  if found and prev.salida_prevista=v_ts and prev.liberado_en is null then
    if prev.usuario_id=v_uid then return json_build_object('ok',true,'duplicado',true,'alias',prev.alias,'propia',true); end if;
    if not (v_owner and coalesce(p_reasignar,false)) then return json_build_object('ok',false,'error','salida_ya_asignada','alias',prev.alias); end if;
  end if;
  insert into private.salidas_responsables(estadia_id,salida_prevista,usuario_id,alias,rol,tomado_en,liberado_en,liberado_por)
    values(e.id,v_ts,v_uid,v_alias,v_rol,now(),null,null)
    on conflict(estadia_id) do update set salida_prevista=excluded.salida_prevista,usuario_id=excluded.usuario_id,alias=excluded.alias,rol=excluded.rol,tomado_en=now(),liberado_en=null,liberado_por=null;
  perform private.auditar(v_rol,'salida_responsable',e.id,jsonb_build_object('alias',v_alias,'salida_prevista',v_ts,'anterior',case when prev.estadia_id is not null and prev.salida_prevista=v_ts and prev.liberado_en is null then prev.alias end,'nuevo',v_alias,'rol',v_rol));
  return json_build_object('ok',true,'alias',v_alias,'propia',true,'reasignada',prev.estadia_id is not null and prev.salida_prevista=v_ts and prev.liberado_en is null and prev.usuario_id<>v_uid);
end; $$;
revoke all on function public.recepcion_salida_ocupar(text,bigint,boolean) from public;
grant execute on function public.recepcion_salida_ocupar(text,bigint,boolean) to anon,authenticated;

create or replace function public.recepcion_salida_liberar(p_clave text,p_estadia_id bigint)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; a jsonb; x private.salidas_responsables; v_uid bigint; v_owner boolean; v_alias text;
begin
  r:=private.comprobar_recepcion(p_clave); if r<>'ok' then return json_build_object('ok',false,'error',r); end if;
  a:=private.actor(p_clave); v_uid:=coalesce((a->>'id')::bigint,-1); v_owner:=coalesce((a->>'dueno')::boolean,false); v_alias:=coalesce(a->>'alias','Recepción');
  select * into x from private.salidas_responsables where estadia_id=p_estadia_id and liberado_en is null for update;
  if not found then return json_build_object('ok',false,'error','salida_sin_responsable'); end if;
  if x.usuario_id<>v_uid and not v_owner then return json_build_object('ok',false,'error','sin_permiso'); end if;
  update private.salidas_responsables set liberado_en=now(),liberado_por=v_alias where estadia_id=p_estadia_id;
  perform private.auditar(case when v_owner then 'admin' else 'recepcion' end,'salida_responsable_liberar',p_estadia_id,jsonb_build_object('alias',v_alias,'anterior',x.alias,'por',v_alias,'rol',case when v_owner then 'admin' else 'recepcion' end));
  return json_build_object('ok',true);
end; $$;
revoke all on function public.recepcion_salida_liberar(text,bigint) from public;
grant execute on function public.recepcion_salida_liberar(text,bigint) to anon,authenticated;

create or replace function public.admin_salidas_recordatorios_config(p_clave text,p_habilitado boolean)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; a jsonb; v_job bigint;
begin
  r:=private.comprobar_clave(p_clave); if r<>'ok' then return json_build_object('ok',false,'error',r); end if;
  a:=private.actor(p_clave); if not coalesce((a->>'dueno')::boolean,false) then return json_build_object('ok',false,'error','sin_permiso'); end if;
  if to_regnamespace('cron') is null then return json_build_object('ok',false,'error','programador_no_disponible'); end if;
  if p_habilitado then
    execute 'select jobid from cron.job where jobname=$1 order by jobid limit 1' into v_job using 'hotel-chipre-salidas-recordatorios';
    if v_job is null then
      execute 'select cron.schedule($1,$2,$3)' into v_job using 'hotel-chipre-salidas-recordatorios','* * * * *','select private.push_salidas_recordatorios();';
    end if;
  else
    execute 'select jobid from cron.job where jobname=$1 order by jobid limit 1' into v_job using 'hotel-chipre-salidas-recordatorios';
    if v_job is not null then execute 'select cron.unschedule($1)' using v_job; end if;
  end if;
  update private.salidas_recordatorios_config set habilitado=p_habilitado,cambiado_en=now(),cambiado_por=a->>'alias' where id=1;
  return json_build_object('ok',true,'habilitado',p_habilitado);
exception when others then return json_build_object('ok',false,'error','programador_no_disponible');
end; $$;
revoke all on function public.admin_salidas_recordatorios_config(text,boolean) from public;
grant execute on function public.admin_salidas_recordatorios_config(text,boolean) to anon,authenticated;

-- Llamada por pg_cron una vez por minuto. Agrupa por etapa, vuelve a calcular
-- cada ejecución y solo usa push_enviar, que ya maneja la cola y el transporte.
create or replace function private.push_salidas_recordatorios(p_ahora timestamptz default now())
returns json language plpgsql security definer set search_path = '' as $$
declare v_local timestamp without time zone; v_fecha date; v_minuto time; x record; n int; v_insertado int; v_etapa text; v_cuerpo text; v_tag text;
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
  return json_build_object('ok',true,'fecha',v_fecha,'minuto',v_minuto,'motivo','procesado');
end; $$;
revoke all on function private.push_salidas_recordatorios(timestamptz) from public,anon,authenticated;

commit;
