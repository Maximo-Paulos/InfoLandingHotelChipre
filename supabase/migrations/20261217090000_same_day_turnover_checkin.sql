-- Keep an owner-authorized same-day checkout/rebooking linked through its later check-in.
-- Additive only: no legacy reservations, rooms, guests, payments, or cleaning rows are changed.
begin;

alter table private.reservas_anotadas
  add column if not exists recambio_checkout_estadia_id bigint;
do $$ begin
  if not exists (select 1 from pg_constraint where conname='reservas_anotadas_recambio_checkout_fk'
    and conrelid='private.reservas_anotadas'::regclass) then
    alter table private.reservas_anotadas add constraint reservas_anotadas_recambio_checkout_fk
      foreign key (recambio_checkout_estadia_id) references private.estadias(id) on delete set null;
  end if;
end $$;
create unique index if not exists reservas_anotadas_recambio_checkout_uq
  on private.reservas_anotadas(recambio_checkout_estadia_id) where recambio_checkout_estadia_id is not null;
comment on column private.reservas_anotadas.recambio_checkout_estadia_id is
  'Checkout real que originó este recambio dueño-only; permite revalidar el mismo día después de limpieza sin ignorar otras reservas.';

create or replace function private.inventario_validar_intervalo(
  p_habitacion text,p_desde date,p_hasta date,
  p_excluir_estadia bigint default null,p_excluir_anotada bigint default null,
  p_permitir_ocupada boolean default false,p_reserva_futura boolean default false
) returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  cfg private.inventario_config; h private.habitaciones_fisicas;
  v_key text:=upper(private.habitacion_normal(p_habitacion));
  v_desde timestamptz; v_hasta timestamptz; v_otro_desde timestamptz; v_otro_hasta timestamptz;
  v_excluir_transitorio text:=nullif(current_setting('app.inventario_recambio_excluir',true),'');
  o record; ultimo record;
begin
  select * into cfg from private.inventario_config where id=1;
  if not found or not cfg.habilitado then return 'inventario_apagado'; end if;
  if v_key is null or not private.habitacion_ok(p_habitacion) then return 'habitacion_invalida'; end if;
  if p_desde is null or p_hasta is null or p_hasta<=p_desde then return 'intervalo_invalido'; end if;
  if cfg.cobertura_desde is null or cfg.cobertura_hasta_exclusiva is null or p_desde<cfg.cobertura_desde or p_hasta>cfg.cobertura_hasta_exclusiva then return 'cobertura_desconocida'; end if;
  perform private.habitacion_bloquear(v_key);
  select * into h from private.habitaciones_fisicas where habitacion_key=v_key;
  if not found then return 'habitacion_desconocida'; end if;
  if h.estado_operativo='por_verificar' then return 'estado_desconocido'; end if;
  if h.estado_operativo='fuera_servicio' and not (p_reserva_futura and h.estado_origen='mantenimiento_auto'
    and exists(select 1 from private.habitaciones_mantenimiento m where m.habitacion_id=h.id and m.resuelto_en is null and m.bloquea_oferta and m.origen='captura_operativa' and m.termina is not null)
    and not exists(select 1 from private.habitaciones_mantenimiento m where m.habitacion_id=h.id and m.resuelto_en is null and m.bloquea_oferta and (m.origen is distinct from 'captura_operativa' or m.termina is null))) then return 'fuera_servicio'; end if;
  if not p_reserva_futura then
    if h.estado_operativo='falta_limpiar' then return 'limpieza_pendiente'; end if;
    if h.estado_operativo='ocupada' and not p_permitir_ocupada then return 'habitacion_ocupada'; end if;
    if h.estado_operativo not in ('lista','ocupada') then return 'estado_no_disponible'; end if;
  elsif h.estado_operativo not in ('lista','ocupada','falta_limpiar','fuera_servicio') then return 'estado_no_disponible'; end if;
  v_desde:=(p_desde+time '14:00') at time zone 'America/Argentina/Buenos_Aires';
  v_hasta:=(p_hasta+time '10:00') at time zone 'America/Argentina/Buenos_Aires';
  if not p_reserva_futura and exists(select 1 from private.habitaciones_mantenimiento m where m.habitacion_id=h.id and m.resuelto_en is null and m.bloquea_oferta and m.inicia<=now()) then return 'mantenimiento'; end if;
  if exists(select 1 from private.habitaciones_mantenimiento m where m.habitacion_id=h.id and m.resuelto_en is null and m.bloquea_oferta
    and m.inicia<v_hasta and coalesce(m.termina,'infinity'::timestamptz)>v_desde) then return 'mantenimiento'; end if;
  select e.id,e.salio_en into ultimo from private.estadias e where e.anulada_en is null and e.salio_en is not null
    and upper(private.habitacion_normal(e.habitacion))=v_key order by e.salio_en desc,e.id desc limit 1;
  if not p_reserva_futura and found and not exists(select 1 from private.habitaciones_limpiezas l where l.estadia_id=ultimo.id and l.salida_verificada_en=ultimo.salio_en and l.limpiada_en>=ultimo.salio_en)
    and not (cfg.inspeccion_inicial_desde is not null and ultimo.salio_en<cfg.inspeccion_inicial_desde and h.estado_operativo='lista' and h.estado_desde>ultimo.salio_en
      and (h.estado_origen='inspeccion_inicial' or exists(select 1 from private.habitaciones_eventos he where he.habitacion_id=h.id and he.tipo='estado' and he.rol='admin'
        and he.nuevo->>'estado'='lista' and he.ocurrido_en>=cfg.inspeccion_inicial_desde and he.ocurrido_en>ultimo.salio_en))) then return 'limpieza_pendiente'; end if;
  for o in select e.id,e.salio_en,coalesce(e.noche_operativa,a.fecha_ingreso,(e.llegada_real at time zone 'America/Argentina/Buenos_Aires')::date) llegada,private.estadia_salida(e.id) salida
    from private.estadias e left join private.reservas_anotadas a on a.estadia_id=e.id
    where e.id is distinct from p_excluir_estadia and (v_excluir_transitorio is null or v_excluir_transitorio !~ '^[0-9]+$' or e.id is distinct from v_excluir_transitorio::bigint)
      and e.anulada_en is null and not (p_reserva_futura and nullif(current_setting('app.inventario_checkout_stage',true),'') ~ '^[0-9]+$'
        and e.id=nullif(current_setting('app.inventario_checkout_stage',true),'')::bigint and e.salio_en is not null
        and (e.salio_en at time zone 'America/Argentina/Buenos_Aires')::date=p_desde)
      and upper(private.habitacion_normal(e.habitacion))=v_key loop
    if o.llegada is null or (o.salida is null and o.salio_en is null) then return 'fecha_desconocida'; end if;
    v_otro_desde:=(o.llegada+time '14:00') at time zone 'America/Argentina/Buenos_Aires';
    v_otro_hasta:=case when o.salio_en is not null then o.salio_en else (o.salida+time '10:00') at time zone 'America/Argentina/Buenos_Aires' end;
    if v_otro_desde<v_hasta and v_desde<v_otro_hasta then return 'reserva_conflicto'; end if;
  end loop;
  for o in select a.id,a.fecha_ingreso,a.noches from private.reservas_anotadas a where a.id is distinct from p_excluir_anotada
    and a.cancelada_en is null and a.estadia_id is null and upper(private.habitacion_normal(a.habitacion))=v_key loop
    if o.fecha_ingreso is null or o.noches is null or o.noches<=0 then return 'fecha_desconocida'; end if;
    v_otro_desde:=(o.fecha_ingreso+time '14:00') at time zone 'America/Argentina/Buenos_Aires';
    v_otro_hasta:=(o.fecha_ingreso+o.noches+time '10:00') at time zone 'America/Argentina/Buenos_Aires';
    if v_otro_desde<v_hasta and v_desde<v_otro_hasta then return 'reserva_conflicto'; end if;
  end loop;
  return 'ok';
end;
$$;
revoke all on function private.inventario_validar_intervalo(text,date,date,bigint,bigint,boolean,boolean) from public,anon,authenticated;

create or replace function private.anotada_recambio_vincular_checkout()
returns trigger language plpgsql security definer set search_path = '' as $$
declare raw_id text; checkout_id bigint; e private.estadias;
begin
  raw_id:=nullif(current_setting('app.inventario_checkout_stage',true),'');
  if raw_id is null then return new; end if;
  if raw_id !~ '^[0-9]+$' then raise exception using errcode='P0001',message='inventario_recambio_checkout_invalido'; end if;
  checkout_id:=raw_id::bigint;
  select * into e from private.estadias where id=checkout_id and salio_en is not null and anulada_en is null;
  if not found or new.fecha_ingreso is distinct from (e.salio_en at time zone 'America/Argentina/Buenos_Aires')::date
    or upper(private.habitacion_normal(new.habitacion)) is distinct from upper(private.habitacion_normal(e.habitacion)) then
    raise exception using errcode='P0001',message='inventario_recambio_checkout_invalido';
  end if;
  new.recambio_checkout_estadia_id:=checkout_id;
  return new;
end;
$$;
revoke all on function private.anotada_recambio_vincular_checkout() from public,anon,authenticated;
drop trigger if exists anotada_recambio_vincular_checkout on private.reservas_anotadas;
create trigger anotada_recambio_vincular_checkout before insert on private.reservas_anotadas
for each row execute function private.anotada_recambio_vincular_checkout();

-- During a real annotated check-in, its ID is held only inside the authenticated RPC transaction.
-- The BEFORE trigger records the agreed operational date at insert without backfilling old rows.
create or replace function private.inventario_validar_reserva()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  cfg private.inventario_config;
  v_desde date;
  v_hasta date;
  v_extra int:=0;
  v_resultado text;
  v_excluir bigint:=null;
  v_excluir_anotada bigint:=null;
  v_anotada_id bigint:=null;
  v_checkout_id bigint:=null;
  v_llegada_real timestamptz:=null;
  v_previo_exclusion text:=null;
  v_anotada private.reservas_anotadas;
  v_permitir_ocupada boolean:=false;
begin
  select * into cfg from private.inventario_config where id=1;
  if not found or not cfg.habilitado then return new; end if;
  if tg_table_name='estadias' then
    if new.anulada_en is not null then return new; end if;
    if tg_op='UPDATE' and upper(private.habitacion_normal(new.habitacion)) is distinct from upper(private.habitacion_normal(old.habitacion))
      and coalesce(current_setting('app.inventario_owner_move',true),'')<>'yes' then
      raise exception using errcode='P0001',message='inventario_reubicacion_atomica_no_disponible';
    end if;
    if tg_op='INSERT' and new.noche_operativa is null then
      if nullif(current_setting('app.inventario_anotada_id',true),'') ~ '^[0-9]+$' then
        v_anotada_id:=current_setting('app.inventario_anotada_id',true)::bigint;
        select * into v_anotada from private.reservas_anotadas a
          where a.id=v_anotada_id and a.cancelada_en is null and a.estadia_id is null;
        if found then
          new.noche_operativa:=v_anotada.fecha_ingreso;
          v_excluir_anotada:=v_anotada.id;
          v_checkout_id:=v_anotada.recambio_checkout_estadia_id;
        end if;
      end if;
      if new.noche_operativa is null then
        if nullif(current_setting('app.inventario_llegada_real',true),'') is not null then
          v_llegada_real:=current_setting('app.inventario_llegada_real',true)::timestamptz;
        else
          v_llegada_real:=new.llegada_real;
        end if;
        if v_llegada_real is not null then
          new.noche_operativa:=(v_llegada_real at time zone 'America/Argentina/Buenos_Aires')::date
            - case when (v_llegada_real at time zone 'America/Argentina/Buenos_Aires')::time < time '05:00' then 1 else 0 end;
        elsif nullif(current_setting('app.inventario_noche_operativa',true),'') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
          new.noche_operativa:=current_setting('app.inventario_noche_operativa',true)::date;
        else
          raise exception using errcode='P0001',message='inventario_fecha_desconocida';
        end if;
      end if;
    end if;
    select coalesce(new.noche_operativa,a.fecha_ingreso,(new.llegada_real at time zone 'America/Argentina/Buenos_Aires')::date)
      into v_desde from (select 1) seed left join private.reservas_anotadas a on a.estadia_id=new.id;
    if tg_op='UPDATE' then
      v_excluir:=new.id;
      v_extra:=private.estadia_noches_extra(new.id);
      v_permitir_ocupada:=upper(private.habitacion_normal(new.habitacion))=upper(private.habitacion_normal(old.habitacion));
      select * into v_anotada from private.reservas_anotadas a
        where a.estadia_id=new.id and a.cancelada_en is null order by a.id limit 1;
      if found then
        v_checkout_id:=v_anotada.recambio_checkout_estadia_id;
      end if;
    elsif v_anotada_id is null and nullif(current_setting('app.inventario_anotada_id',true),'') ~ '^[0-9]+$' then
      v_anotada_id:=current_setting('app.inventario_anotada_id',true)::bigint;
      select * into v_anotada from private.reservas_anotadas a
        where a.id=v_anotada_id and a.cancelada_en is null and a.estadia_id is null;
      if found then
        v_excluir_anotada:=v_anotada.id;
        v_checkout_id:=v_anotada.recambio_checkout_estadia_id;
        v_desde:=coalesce(v_desde,v_anotada.fecha_ingreso);
      end if;
    end if;
    v_hasta:=coalesce(v_desde+new.noches+v_extra,new.salida_conocida+v_extra);
    if v_desde is null or v_hasta is null then
      raise exception using errcode='P0001',message='inventario_fecha_desconocida';
    end if;
    -- Exclude only the exact source checkout linked by the owner-only atomic recambio,
    -- and only after its timestamped cleaning receipt is present.
    if v_checkout_id is not null and v_anotada.id is not null
      and upper(private.habitacion_normal(new.habitacion))=upper(private.habitacion_normal(v_anotada.habitacion))
      and v_anotada.fecha_ingreso=v_desde
      and exists(select 1 from private.estadias prior
        join private.habitaciones_fisicas h on h.habitacion_key=upper(private.habitacion_normal(prior.habitacion))
        join private.habitaciones_limpiezas l on l.habitacion_id=h.id and l.estadia_id=prior.id
         and l.salida_verificada_en=prior.salio_en and l.limpiada_en>=prior.salio_en
        where prior.id=v_checkout_id and prior.salio_en is not null and prior.anulada_en is null
          and upper(private.habitacion_normal(prior.habitacion))=upper(private.habitacion_normal(new.habitacion))
          and (prior.salio_en at time zone 'America/Argentina/Buenos_Aires')::date=v_desde) then
      if tg_op='UPDATE' then
        v_excluir:=v_checkout_id;
        v_previo_exclusion:=current_setting('app.inventario_recambio_excluir',true);
        perform set_config('app.inventario_recambio_excluir',new.id::text,true);
      else
        v_excluir:=v_checkout_id;
      end if;
    end if;
    v_resultado:=private.inventario_validar_intervalo(new.habitacion,v_desde,v_hasta,v_excluir,v_excluir_anotada,v_permitir_ocupada,false);
    if v_previo_exclusion is not null then perform set_config('app.inventario_recambio_excluir',v_previo_exclusion,true);
    elsif tg_op='UPDATE' and v_checkout_id is not null then perform set_config('app.inventario_recambio_excluir','',true); end if;
  else
    if new.cancelada_en is not null then return new; end if;
    if new.estadia_id is not null then return new; end if;
    v_desde:=new.fecha_ingreso;
    v_hasta:=new.fecha_ingreso+new.noches;
    if tg_op='UPDATE' then v_excluir:=new.id; end if;
    v_resultado:=private.inventario_validar_intervalo(new.habitacion,v_desde,v_hasta,null,v_excluir,false,true);
  end if;
  if v_resultado<>'ok' then raise exception using errcode='P0001',message='inventario_'||v_resultado; end if;
  return new;
end;
$$;
revoke all on function private.inventario_validar_reserva() from public,anon,authenticated;

-- The original creation APIs remain intact. Private GUCs only bridge trusted, nested calls during one request.
create or replace function private.estadia_crear_con_llegada(
  p_actor jsonb,p_habitacion text,p_monto numeric,p_moneda text,p_medio_pago int,p_fecha date,p_pago_hotel numeric,
  p_fecha_sena date,p_noches int,p_canal int,p_categoria int,p_huespedes int,p_llegada_real timestamptz
)
returns json language plpgsql security definer set search_path = '' as $$
declare v json; llegada_local timestamp without time zone; previo text;
begin
  if p_llegada_real is null or p_llegada_real>now()+interval '1 minute' then
    return json_build_object('ok',false,'error','datos_invalidos','campos',json_build_array('llegada_real'));
  end if;
  llegada_local:=p_llegada_real at time zone 'America/Argentina/Buenos_Aires';
  previo:=current_setting('app.inventario_llegada_real',true);
  perform set_config('app.inventario_llegada_real',p_llegada_real::text,true);
  v:=private.estadia_crear(p_actor,p_habitacion,p_monto,p_moneda,p_medio_pago,p_fecha,p_pago_hotel,p_fecha_sena,p_noches,p_canal,p_categoria,p_huespedes);
  perform set_config('app.inventario_llegada_real',coalesce(previo,''),true);
  if coalesce((v->>'ok')::boolean,false) then
    update private.estadias set llegada_real=p_llegada_real,
      noche_operativa=llegada_local::date-case when llegada_local::time<time '05:00' then 1 else 0 end
      where id=(v->>'id')::bigint;
  end if;
  return v;
end;
$$;
revoke all on function private.estadia_crear_con_llegada(jsonb,text,numeric,text,int,date,numeric,date,int,int,int,int,timestamptz) from public,anon,authenticated;

-- The no-arrival-parameter API represents an immediate reception start. While inventory is
-- enabled, its operation date is the current Buenos Aires date, never the payment date.
create or replace function public.recepcion_reserva_nueva(p_clave text,p_habitacion text,p_monto numeric,p_moneda text,p_medio_pago int,p_fecha date,p_pago_hotel numeric default null,p_fecha_sena date default null,p_noches int default null,p_canal int default null,p_categoria int default null,p_huespedes int default null)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; cfg private.checkin_config; previo text; v json;
begin
  r:=private.comprobar_recepcion(p_clave);
  if r<>'ok' then return json_build_object('ok',false,'error',r); end if;
  select * into cfg from private.checkin_config where id=1;
  if not cfg.activo then return json_build_object('ok',false,'error','no_disponible'); end if;
  previo:=current_setting('app.inventario_noche_operativa',true);
  perform set_config('app.inventario_noche_operativa',(now() at time zone 'America/Argentina/Buenos_Aires')::date::text,true);
  v:=private.estadia_crear(private.actor(p_clave),p_habitacion,p_monto,p_moneda,p_medio_pago,p_fecha,p_pago_hotel,p_fecha_sena,p_noches,p_canal,p_categoria,p_huespedes);
  perform set_config('app.inventario_noche_operativa',coalesce(previo,''),true);
  return v;
end;
$$;
revoke all on function public.recepcion_reserva_nueva(text,text,numeric,text,int,date,numeric,date,int,int,int,int) from public;
grant execute on function public.recepcion_reserva_nueva(text,text,numeric,text,int,date,numeric,date,int,int,int,int) to anon,authenticated;

create or replace function public.recepcion_llegada_iniciar(p_clave text,p_id bigint,p_habitacion text,p_monto numeric,p_moneda text,p_medio_pago int,p_fecha date,p_pago_hotel numeric default null,p_fecha_sena date default null,p_noches int default null,p_canal int default null,p_categoria int default null,p_huespedes int default null)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; cfg private.checkin_config; a private.reservas_anotadas; v_actor jsonb; v_hoy date:=(now() at time zone 'America/Argentina/Buenos_Aires')::date; res json; previo text;
begin
  r:=private.comprobar_recepcion(p_clave);
  if r<>'ok' then return json_build_object('ok',false,'error',r); end if;
  select * into cfg from private.checkin_config where id=1;
  if not cfg.activo then return json_build_object('ok',false,'error','no_disponible'); end if;
  v_actor:=private.actor(p_clave);
  select * into a from private.reservas_anotadas where id=p_id for update;
  if not found then return json_build_object('ok',false,'error','no_existe'); end if;
  if a.cancelada_en is not null then return json_build_object('ok',false,'error','anotada_cancelada'); end if;
  if a.estadia_id is not null then return json_build_object('ok',false,'error','anotada_ya_empezo'); end if;
  if not coalesce((v_actor->>'dueno')::boolean,false) and a.fecha_ingreso not between v_hoy-cfg.dias_recepcion and v_hoy+cfg.dias_recepcion then
    return json_build_object('ok',false,'error','llegada_fuera_de_fecha');
  end if;
  previo:=current_setting('app.inventario_anotada_id',true);
  perform set_config('app.inventario_anotada_id',a.id::text,true);
  res:=private.estadia_crear(v_actor,p_habitacion,p_monto,p_moneda,p_medio_pago,p_fecha,p_pago_hotel,p_fecha_sena,p_noches,p_canal,p_categoria,p_huespedes,a.titular,a.nota,a.numero);
  perform set_config('app.inventario_anotada_id',coalesce(previo,''),true);
  if not (res->>'ok')::boolean then return res; end if;
  update private.reservas_anotadas set estadia_id=(res->>'id')::bigint where id=a.id;
  perform private.auditar('recepcion','llegada_iniciar',null,jsonb_build_object('anotada',a.id,'estadia',(res->>'id')::bigint,'alias',v_actor->>'alias'));
  return res;
end;
$$;
revoke all on function public.recepcion_llegada_iniciar(text,bigint,text,numeric,text,int,date,numeric,date,int,int,int,int) from public;
grant execute on function public.recepcion_llegada_iniciar(text,bigint,text,numeric,text,int,date,numeric,date,int,int,int,int) to anon,authenticated;

commit;
