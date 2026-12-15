-- Media jornada aislada y desactivada por defecto. No modifica estadías ya cargadas.
begin;

alter table private.estadia_extensiones
  add column if not exists tipo text not null default 'noche',
  add column if not exists salida_hora time,
  add column if not exists reemplazada_en timestamptz,
  add column if not exists reemplazada_por bigint references private.estadia_extensiones(id),
  add column if not exists credito_jornada_id bigint references private.estadia_extensiones(id),
  add column if not exists salida_hora_anterior time;
alter table private.estadia_extensiones drop constraint if exists estadia_extensiones_noches_check;
alter table private.estadia_extensiones add constraint estadia_extensiones_noches_check check (noches between 0 and 60);
alter table private.estadia_extensiones drop constraint if exists estadia_extensiones_tipo_noches_check;
alter table private.estadia_extensiones add constraint estadia_extensiones_tipo_noches_check
  check ((tipo='noche' and noches between 1 and 60) or (tipo='media_jornada' and noches=0));
alter table private.estadia_extensiones drop constraint if exists estadia_extensiones_salida_hora_check;
alter table private.estadia_extensiones add constraint estadia_extensiones_salida_hora_check
  check ((tipo='media_jornada' and salida_hora between time '10:01' and time '23:59') or (tipo='noche' and (salida_hora is null or salida_hora=time '10:00')));
create unique index if not exists estadia_media_jornada_vigente_uidx
  on private.estadia_extensiones(estadia_id,salida_anterior)
  where tipo='media_jornada' and anulada_en is null and reemplazada_en is null;

create table if not exists private.media_jornada_config (
  id smallint primary key check (id=1), habilitada boolean not null default false,
  cambiado_en timestamptz not null default now(), cambiado_por text
);
insert into private.media_jornada_config(id,habilitada) values(1,false) on conflict(id) do nothing;
alter table private.media_jornada_config enable row level security;
revoke all on private.media_jornada_config from public,anon,authenticated;

create or replace function private.media_jornada_hoy()
returns date language sql stable security definer set search_path = '' as $$
  select (now() at time zone 'America/Argentina/Buenos_Aires')::date;
$$;
revoke all on function private.media_jornada_hoy() from public,anon,authenticated;

-- El upgrade queda disponible hasta las 10:00 del día siguiente al checkout de media jornada.
-- Recibe el reloj local como argumento para probar el borde exacto sin alterar el reloj del servidor.
create or replace function private.media_jornada_upgrade_vigente(p_salida date,p_ahora timestamp without time zone)
returns boolean language sql immutable security definer set search_path = '' as $$
  select p_salida is not null and p_ahora < (p_salida + 1 + time '10:00');
$$;
revoke all on function private.media_jornada_upgrade_vigente(date,timestamp without time zone) from public,anon,authenticated;

-- El reloj del checkout se deriva de la reserva actual, no altera noches ni fechas base.
create or replace function private.estadia_hora_salida(p_id bigint)
returns time language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select x.salida_hora from private.estadia_extensiones x
      where x.estadia_id=e.id and x.anulada_en is null and x.reemplazada_en is null
        and x.salida_hora is not null and x.salida_anterior+x.noches=private.estadia_salida(e.id)
      order by x.id desc limit 1),
    case when e.noches=1 and private.estadia_noches_extra(e.id)=0 then time '10:00' else null end)
    from private.estadias e where e.id=p_id;
$$;
revoke all on function private.estadia_hora_salida(bigint) from public,anon,authenticated;

-- Cobros de la media jornada reemplazada se acreditan a la extensión de noche
-- enlazada, sin copiar ni reasignar el movimiento de caja.
create or replace function private.extension_cobrado(p_id bigint)
returns numeric language sql stable security definer set search_path = '' as $$
  select coalesce((select sum(c.monto) from private.estadia_cobros c where c.extension_id=p_id and c.anulado_en is null),0)
    + coalesce((select sum(c.monto) from private.estadia_extensiones e
      join private.estadia_cobros c on c.extension_id=e.credito_jornada_id and c.anulado_en is null
      where e.id=p_id and e.credito_jornada_id is not null),0);
$$;
revoke all on function private.extension_cobrado(bigint) from public,anon,authenticated;

create or replace function private.extensiones_json(p_id bigint)
returns json language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(json_build_object(
    'id',x.id,'noches',x.noches,'tipo',x.tipo,'salida_hora',x.salida_hora,'salida_hora_anterior',x.salida_hora_anterior,
    'monto',x.monto,'moneda',x.moneda,'cobertura',x.cobertura,
    'precio_noche',case when x.tipo='noche' and x.monto>0 and x.noches>0 then round(x.monto/x.noches,2) else null end,
    'salida_anterior',x.salida_anterior,'salida_nueva',x.salida_anterior+x.noches,'por',x.cargado_por,'creado',x.creado,'nota',x.nota,
    'anulada',x.anulada_en is not null,'anulada_por',x.anulada_por,'anulada_en',x.anulada_en,
    'reemplazada',x.reemplazada_en is not null,'reemplazada_por',x.reemplazada_por,'credito_jornada_id',x.credito_jornada_id,
    'cobrado',private.extension_cobrado(x.id),'saldo',case when x.anulada_en is null and x.reemplazada_en is null then x.monto-private.extension_cobrado(x.id) else 0 end,
    'estado_cobro',case x.cobertura when 'cubierta' then 'cubierta' when 'factura_aparte' then 'factura_aparte'
      when 'cobro' then case when private.extension_cobrado(x.id)>=x.monto then 'cobrada' when private.extension_cobrado(x.id)>0 then 'parcial' else 'pendiente' end end,
    'cobros',coalesce((select json_agg(json_build_object('id',c.id,'monto',c.monto,'moneda',c.moneda,'medio_pago',m.nombre,'medio_pago_id',c.medio_pago_id,
      'cobrado_en',c.cobrado_en,'registrado_en',c.creado,'por',c.cargado_por,'nota',c.nota,'anulado',c.anulado_en is not null,'anulado_por',c.anulado_por) order by c.cobrado_en,c.id)
      from private.estadia_cobros c join private.medios_pago m on m.id=c.medio_pago_id where c.extension_id=x.id),'[]'::json)
  ) order by x.id),'[]'::json) from private.estadia_extensiones x where x.estadia_id=p_id;
$$;
revoke all on function private.extensiones_json(bigint) from public,anon,authenticated;

create or replace function private.salida_json(p_id bigint)
returns json language sql stable security definer set search_path = '' as $$
  select json_build_object(
    'id',e.id,'numero',e.numero,'habitacion',e.habitacion,'titular',e.titular,
    'llegada',l.llegada,'llegada_fuente',private.estadia_llegada_fuente(e.id),'llegada_real',e.llegada_real,'llegada_real_por',e.cargado_por,'noche_operativa',e.noche_operativa,
    'noches',e.noches,'noches_extra',private.estadia_noches_extra(e.id),
    'noches_total',case when e.noches is null then null else e.noches+private.estadia_noches_extra(e.id) end,
    'salida',private.estadia_salida(e.id),'salida_fuente',private.estadia_salida_fuente(e.id),
    'salida_hora',private.estadia_hora_salida(e.id),'dias_para',private.estadia_salida(e.id)-(now() at time zone 'America/Argentina/Buenos_Aires')::date,
    'esperados',e.huespedes_esperados,'con_checkin',g.cant,'ingresaron',g.nombres,
    'monto',e.monto,'moneda',e.moneda,'pago_hotel',e.pago_hotel,
    'canal',ca.nombre,'canal_cobra',ca.cobra,'categoria',cg.nombre,'medio_pago_id',e.medio_pago_id,'medio_pago',m.nombre,
    'monto_extensiones',coalesce(x.monto,0),'cobrado_extensiones',coalesce(x.cobrado,0),'saldo_extensiones',coalesce(x.monto,0)-coalesce(x.cobrado,0),
    'extensiones',private.extensiones_json(e.id),
    'salio_en',e.salio_en,'salio_por',e.salio_por,'completado_en',e.completado_en,'completado_por',e.completado_por)
  from private.estadias e join private.medios_pago m on m.id=e.medio_pago_id
  left join private.catalogo ca on ca.id=e.canal_id left join private.catalogo cg on cg.id=e.categoria_id
  cross join lateral(select private.estadia_llegada(e.id) llegada) l
  cross join lateral(select count(*)::int cant,coalesce(json_agg(coalesce(nullif(btrim(concat_ws(' ',c.datos->>'nombre',c.datos->>'apellido')),''),'Sin nombre') order by c.id),'[]'::json) nombres
    from private.checkins_activos c where c.estadia_id=e.id) g
  left join lateral(select sum(x2.monto) monto,sum(private.extension_cobrado(x2.id)) cobrado from private.estadia_extensiones x2
    where x2.estadia_id=e.id and x2.anulada_en is null and x2.reemplazada_en is null and x2.cobertura='cobro') x on true where e.id=p_id;
$$;
revoke all on function private.salida_json(bigint) from public,anon,authenticated;

-- Rango explícito de otras estadías/anotadas, sin nombres. Reservas legadas con fechas insuficientes fallan cerradas.
drop function if exists private.media_jornada_conflicto(text,timestamptz,timestamptz,bigint);
create or replace function private.media_jornada_conflicto(p_habitacion text,p_desde timestamptz,p_hasta timestamptz,p_excluir bigint,p_excluir_anotada bigint default null)
returns text language plpgsql stable security definer set search_path = '' as $$
declare o record; v_ini timestamptz; v_fin timestamptz; v_key text:=upper(private.habitacion_normal(p_habitacion));
begin
  for o in
    select e.id,e.salio_en,coalesce(e.noche_operativa,a.fecha_ingreso,(e.llegada_real at time zone 'America/Argentina/Buenos_Aires')::date) llegada,
      private.estadia_salida(e.id) salida
    from private.estadias e left join private.reservas_anotadas a on a.estadia_id=e.id
    where e.id is distinct from p_excluir and e.anulada_en is null
      and upper(private.habitacion_normal(e.habitacion))=v_key
  loop
    if o.llegada is null or (o.salio_en is null and o.salida is null) then return 'jornada_fecha_desconocida'; end if;
    v_ini:=(o.llegada+time '14:00') at time zone 'America/Argentina/Buenos_Aires';
    v_fin:=coalesce(o.salio_en,(o.salida+coalesce(private.estadia_hora_salida(o.id),time '10:00')) at time zone 'America/Argentina/Buenos_Aires');
    if v_ini<p_hasta and p_desde<v_fin then return 'jornada_reserva_conflicto'; end if;
  end loop;
  for o in select a.fecha_ingreso,a.noches from private.reservas_anotadas a
    where a.id is distinct from p_excluir_anotada and a.cancelada_en is null and a.estadia_id is null and upper(private.habitacion_normal(a.habitacion))=v_key
  loop
    if o.fecha_ingreso is null or o.noches is null or o.noches<=0 then return 'jornada_fecha_desconocida'; end if;
    v_ini:=(o.fecha_ingreso+time '14:00') at time zone 'America/Argentina/Buenos_Aires';
    v_fin:=(o.fecha_ingreso+o.noches+time '10:00') at time zone 'America/Argentina/Buenos_Aires';
    if v_ini<p_hasta and p_desde<v_fin then return 'jornada_reserva_conflicto'; end if;
  end loop;
  return 'ok';
end;
$$;
revoke all on function private.media_jornada_conflicto(text,timestamptz,timestamptz,bigint,bigint) from public,anon,authenticated;

-- Con el piloto activado, los inserts ordinarios toman el mismo lock de habitación para evitar una carrera
-- entre una reserva nueva y la extensión. Si el piloto está apagado, el flujo viejo sigue igual.
create or replace function private.media_jornada_bloquear_reserva()
returns trigger language plpgsql security definer set search_path = '' as $$
declare c private.media_jornada_config; v_ini date; v_noches int; v_desde timestamptz; v_hasta timestamptz; v_err text; v_id bigint; v_anotada bigint;
begin
  select * into c from private.media_jornada_config where id=1;
  if not coalesce(c.habilitada,false) then return new; end if;
  perform private.habitacion_bloquear(new.habitacion);
  if tg_table_name='estadias' then
    v_id:=case when tg_op='UPDATE' then new.id else null end;
    v_ini:=coalesce(new.noche_operativa,(new.llegada_real at time zone 'America/Argentina/Buenos_Aires')::date);
    v_noches:=new.noches;
    if new.anulada_en is not null then return new; end if;
  else
    v_id:=new.estadia_id; v_anotada:=case when tg_op='UPDATE' then new.id else null end;
    v_ini:=new.fecha_ingreso; v_noches:=new.noches;
    if new.cancelada_en is not null or new.estadia_id is not null then return new; end if;
  end if;
  -- La creación rápida hace INSERT y fija noche_operativa en una actualización
  -- siguiente dentro de la misma transacción. Se valida en esa segunda escritura.
  -- Una edición posterior sin intervalo verificable falla cerrada.
  if v_ini is null or v_noches is null then
    if tg_op='INSERT' then return new; end if;
    raise exception using errcode='P0001',message='jornada_fecha_desconocida';
  end if;
  v_desde:=(v_ini+time '14:00') at time zone 'America/Argentina/Buenos_Aires';
  v_hasta:=(v_ini+v_noches+time '10:00') at time zone 'America/Argentina/Buenos_Aires';
  v_err:=private.media_jornada_conflicto(new.habitacion,v_desde,v_hasta,v_id,v_anotada);
  if v_err<>'ok' then raise exception using errcode='P0001',message=v_err; end if;
  return new;
end; $$;
revoke all on function private.media_jornada_bloquear_reserva() from public,anon,authenticated;
drop trigger if exists estadias_media_jornada_lock on private.estadias;
create trigger estadias_media_jornada_lock before insert or update of habitacion,noche_operativa,llegada_real,noches,salida_conocida,anulada_en on private.estadias
  for each row execute function private.media_jornada_bloquear_reserva();
drop trigger if exists anotadas_media_jornada_lock on private.reservas_anotadas;
create trigger anotadas_media_jornada_lock before insert or update of habitacion,fecha_ingreso,noches,cancelada_en on private.reservas_anotadas
  for each row execute function private.media_jornada_bloquear_reserva();

-- El validador de inventario es opt-in: cuando el piloto no está habilitado, la
-- extensión ordinaria conserva el comportamiento anterior. Con inventario
-- activo se mantiene la validación vigente de días completos.
create or replace function private.inventario_validar_extension()
returns trigger language plpgsql security definer set search_path = '' as $$
declare e private.estadias; cfg private.inventario_config; v_salida date; v_resultado text; h private.habitaciones_fisicas; v_desde timestamptz; v_hasta timestamptz;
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
  v_resultado:=private.inventario_validar_intervalo(e.habitacion,v_salida,v_salida+new.noches,e.id,null,true,false);
  if v_resultado<>'ok' then raise exception using errcode='P0001',message='inventario_'||v_resultado; end if;
  return new;
end; $$;
revoke all on function private.inventario_validar_extension() from public,anon,authenticated;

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
  if v_error<>'ok' then raise exception using errcode='P0001',message=v_error; end if;
  return new;
end; $$;
revoke all on function private.media_jornada_validar_extension() from public,anon,authenticated;
drop trigger if exists estadia_media_jornada_validar on private.estadia_extensiones;
create trigger estadia_media_jornada_validar before insert on private.estadia_extensiones
  for each row execute function private.media_jornada_validar_extension();

-- Si el dueño deshace o restaura la noche que reemplazó una media jornada,
-- la línea original vuelve (o deja de estar) vigente sin borrar sus cobros.
create or replace function private.media_jornada_revertir_reemplazo()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.credito_jornada_id is null or new.anulada_en is not distinct from old.anulada_en then return new; end if;
  if new.anulada_en is not null then
    update private.estadia_extensiones set reemplazada_en=null,reemplazada_por=null
      where id=new.credito_jornada_id and reemplazada_por=new.id and anulada_en is null;
  else
    update private.estadia_extensiones set reemplazada_en=now(),reemplazada_por=new.id
      where id=new.credito_jornada_id and anulada_en is null and reemplazada_en is null;
  end if;
  return new;
end; $$;
revoke all on function private.media_jornada_revertir_reemplazo() from public,anon,authenticated;
drop trigger if exists media_jornada_revertir_reemplazo on private.estadia_extensiones;
create trigger media_jornada_revertir_reemplazo after update of anulada_en on private.estadia_extensiones
  for each row when (old.tipo='noche' and new.credito_jornada_id is not null)
  execute function private.media_jornada_revertir_reemplazo();

create or replace function private.media_jornada_proteger_convertida()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.tipo='media_jornada' and old.reemplazada_en is not null and new.anulada_en is distinct from old.anulada_en then
    raise exception using errcode='P0001',message='media_jornada_convertida';
  end if;
  return new;
end; $$;
revoke all on function private.media_jornada_proteger_convertida() from public,anon,authenticated;
drop trigger if exists media_jornada_proteger_convertida on private.estadia_extensiones;
create trigger media_jornada_proteger_convertida before update of anulada_en on private.estadia_extensiones
  for each row execute function private.media_jornada_proteger_convertida();

create or replace function private.media_jornada_bloquear_cobro_reemplazado()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists(select 1 from private.estadia_extensiones x where x.id=new.extension_id and x.tipo='media_jornada' and x.reemplazada_en is not null) then
    raise exception using errcode='P0001',message='media_jornada_convertida';
  end if;
  return new;
end; $$;
revoke all on function private.media_jornada_bloquear_cobro_reemplazado() from public,anon,authenticated;
drop trigger if exists media_jornada_bloquear_cobro_reemplazado on private.estadia_cobros;
create trigger media_jornada_bloquear_cobro_reemplazado before insert on private.estadia_cobros
  for each row execute function private.media_jornada_bloquear_cobro_reemplazado();

create or replace function public.admin_media_jornada_config(p_clave text,p_habilitada boolean default null)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; a jsonb; c private.media_jornada_config; who text;
begin
  r:=private.comprobar_clave(p_clave); if r<>'ok' then return json_build_object('ok',false,'error',r); end if;
  a:=private.actor(p_clave); if coalesce((a->>'dueno')::boolean,false) is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  if p_habilitada is not null then
    who:=coalesce(nullif(a->>'alias',''),'Dueño');
    update private.media_jornada_config set habilitada=p_habilitada,cambiado_en=now(),cambiado_por=who where id=1;
    perform private.auditar('admin','media_jornada_config',null,jsonb_build_object('habilitada',p_habilitada,'por',who));
  end if;
  select * into c from private.media_jornada_config where id=1;
  return json_build_object('ok',true,'habilitada',c.habilitada,'cambiado_en',c.cambiado_en,'cambiado_por',c.cambiado_por);
end; $$;
revoke all on function public.admin_media_jornada_config(text,boolean) from public;
grant execute on function public.admin_media_jornada_config(text,boolean) to anon,authenticated;

create or replace function public.recepcion_media_jornada_estado(p_clave text,p_id bigint default null)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; c private.media_jornada_config; j json;
begin
  r:=private.comprobar_recepcion(p_clave); if r<>'ok' then return json_build_object('ok',false,'error',r); end if;
  select * into c from private.media_jornada_config where id=1;
  if p_id is not null then
    select json_build_object('id',x.id,'monto',x.monto,'moneda',x.moneda,'cobertura',x.cobertura,
      'cobrado',private.extension_cobrado(x.id),'saldo',x.monto-private.extension_cobrado(x.id),
      'salida',x.salida_anterior,'salida_hora',x.salida_hora)
    into j from private.estadia_extensiones x where x.estadia_id=p_id and x.tipo='media_jornada'
      and x.salida_anterior=private.media_jornada_hoy() and x.anulada_en is null and x.reemplazada_en is null
    order by x.id desc limit 1;
  end if;
  return json_build_object('ok',true,'habilitada',coalesce(c.habilitada,false),'jornada',j);
end; $$;
revoke all on function public.recepcion_media_jornada_estado(text,bigint) from public;
grant execute on function public.recepcion_media_jornada_estado(text,bigint) to anon,authenticated;

create or replace function public.recepcion_media_jornada(p_clave text,p_id bigint,p_hora text,p_monto numeric,p_moneda text,p_nota text default null)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; a jsonb; e private.estadias; c private.media_jornada_config; v_salida date; v_hora time; v_moneda text; v_monto numeric; v_cobertura text:='cobro'; v_quien text; v_err text; v_id bigint; v_hoy date:=private.media_jornada_hoy();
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
  -- La jornada queda pendiente; el método válido se selecciona al registrar cada cobro desde Salidas.
  if exists(select 1 from private.catalogo ca where ca.id=e.canal_id and not ca.cobra) then v_cobertura:='factura_aparte'; v_monto:=0;
  else v_monto:=round(coalesce(p_monto,0),2); if p_monto is null or v_monto<=0 or v_monto>=1e12 then return json_build_object('ok',false,'error','monto_invalido'); end if; end if;
  perform private.habitacion_bloquear(e.habitacion);
  v_err:=private.media_jornada_conflicto(e.habitacion,(v_salida+time '10:00') at time zone 'America/Argentina/Buenos_Aires',(v_salida+v_hora) at time zone 'America/Argentina/Buenos_Aires',e.id);
  if v_err<>'ok' then return json_build_object('ok',false,'error',v_err); end if;
  v_quien:=coalesce(nullif(a->>'alias',''),'Equipo');
  insert into private.estadia_extensiones(estadia_id,noches,monto,moneda,cobertura,cargado_por,nota,salida_anterior,tipo,salida_hora,salida_hora_anterior)
   values(e.id,0,v_monto,v_moneda,v_cobertura,v_quien,nullif(btrim(p_nota),''),v_salida,'media_jornada',v_hora,coalesce(private.estadia_hora_salida(e.id),time '10:00')) returning id into v_id;
  perform private.auditar(case when coalesce((a->>'dueno')::boolean,false) then 'admin' else 'recepcion' end,'reserva_media_jornada',null,
    jsonb_build_object('estadia',e.id,'numero',e.numero,'extension',v_id,'salida_anterior',v_salida,'hora_anterior',coalesce(private.estadia_hora_salida(e.id),time '10:00'),'salida_nueva',v_salida,'hora_nueva',v_hora,'tarifa',v_monto,'moneda',v_moneda,'cobertura',v_cobertura,'por',v_quien));
  return json_build_object('ok',true,'id',v_id,'salida',v_salida,'salida_hora',v_hora,'monto',v_monto,'moneda',v_moneda,'cobertura',v_cobertura,'cobrado',0,'saldo',v_monto);
end; $$;
revoke all on function public.recepcion_media_jornada(text,bigint,text,numeric,text,text) from public;
grant execute on function public.recepcion_media_jornada(text,bigint,text,numeric,text,text) to anon,authenticated;

create or replace function public.recepcion_media_jornada_noche(p_clave text,p_jornada_id bigint,p_precio_noche numeric,p_moneda text,p_nota text default null)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; a jsonb; x private.estadia_extensiones; e private.estadias; v_moneda text; v_pagado numeric; v_diferencia numeric; v_ext json; v_cobertura text:='cobro'; v_extension_id bigint; v_salida date;
begin
  r:=private.comprobar_recepcion(p_clave); if r<>'ok' then return json_build_object('ok',false,'error',r); end if;
  a:=private.actor(p_clave);
  select * into x from private.estadia_extensiones where id=p_jornada_id for update;
  if not found or x.tipo<>'media_jornada' or x.anulada_en is not null or x.reemplazada_en is not null then return json_build_object('ok',false,'error','media_jornada_no_activa'); end if;
  select * into e from private.estadias where id=x.estadia_id for update;
  if not found or e.salio_en is not null or e.anulada_en is not null then return json_build_object('ok',false,'error','estadia_cerrada'); end if;
  if not private.media_jornada_upgrade_vigente(x.salida_anterior,now() at time zone 'America/Argentina/Buenos_Aires') then return json_build_object('ok',false,'error','media_jornada_vencida'); end if;
  v_moneda:=upper(coalesce(p_moneda,'')); if v_moneda<>x.moneda then return json_build_object('ok',false,'error','moneda_jornada_distinta'); end if;
  if exists(select 1 from private.catalogo ca where ca.id=e.canal_id and not ca.cobra) then v_pagado:=0; v_diferencia:=0;
  else
    if p_precio_noche is null or p_precio_noche<=0 or p_precio_noche>=1e12 then return json_build_object('ok',false,'error','monto_invalido'); end if;
    v_pagado:=private.extension_cobrado(x.id); v_diferencia:=greatest(round(p_precio_noche,2)-v_pagado,0);
  end if;
  v_salida:=private.estadia_salida(e.id);
  -- La RPC ordinaria fuerza «factura_aparte» según el canal de la reserva y no inserta un cobro.
  -- En este llamado se pasa la cobertura válida «cobro» porque la función base valida su entrada antes de aplicar esa regla.
  v_ext:=public.recepcion_estadia_extender_moneda(p_clave,e.id,1,coalesce(p_precio_noche,0),v_moneda,e.medio_pago_id,p_nota,v_cobertura,false,null);
  if coalesce((v_ext->>'ok')::boolean,false) is not true then return v_ext; end if;
  v_extension_id:=(v_ext->>'id')::bigint;
  update private.estadia_extensiones set credito_jornada_id=x.id,salida_hora_anterior=x.salida_hora,salida_hora=time '10:00'
    where id=v_extension_id;
  update private.estadia_extensiones set reemplazada_en=now(),reemplazada_por=v_extension_id where id=x.id;
  perform private.auditar(case when coalesce((a->>'dueno')::boolean,false) then 'admin' else 'recepcion' end,'reserva_media_jornada_a_noche',null,
    jsonb_build_object('estadia',e.id,'numero',e.numero,'media_jornada',x.id,'extension',v_extension_id,'tarifa_noche',p_precio_noche,'media_jornada_pagada',v_pagado,'diferencia_pendiente',v_diferencia,'moneda',v_moneda,'salida_anterior',v_salida,'salida_nueva',v_salida+1,'por',coalesce(a->>'alias','Equipo')));
  return json_build_object('ok',true,'extension',v_ext,'media_jornada_pagada',v_pagado,'tarifa_noche',p_precio_noche,'diferencia_pendiente',v_diferencia,'salida_hora','10:00','moneda',v_moneda);
end; $$;
revoke all on function public.recepcion_media_jornada_noche(text,bigint,numeric,text,text) from public;
grant execute on function public.recepcion_media_jornada_noche(text,bigint,numeric,text,text) to anon,authenticated;

-- El esquema nuevo queda apagado hasta que el dueño lo habilite deliberadamente.
commit;
