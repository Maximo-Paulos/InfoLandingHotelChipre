-- Owner-only same-day room turnover. Checkout + new annotated booking are one transaction.
-- Excludes only the just-checkout'd stay, on the same physical room/date, after a real salio_en exists.
begin;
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
       and not (p_reserva_futura
         and nullif(current_setting('app.inventario_checkout_stage',true),'') ~ '^[0-9]+$'
         and e.id = nullif(current_setting('app.inventario_checkout_stage',true),'')::bigint
         and e.salio_en is not null
         and (e.salio_en at time zone 'America/Argentina/Buenos_Aires')::date = p_desde)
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

create or replace function public.admin_estadia_checkout_y_anotar(
 p_clave text,p_estadia_id bigint,p_motivo text,
 p_titular text,p_ingreso date,p_habitacion text,p_noches int,p_categoria int,p_canal int,p_huespedes int,
 p_efectivo numeric,p_transferencia numeric default null,p_usd numeric default null,p_sena numeric default 0,p_fecha_sena date default null,p_nota text default null)
returns json language plpgsql security definer set search_path = '' as $$
declare auth text; a jsonb; e private.estadias; room text; v jsonb; sale jsonb; book jsonb; who text; cfg private.inventario_config;
begin
 auth:=private.comprobar_clave(p_clave); if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
 a:=private.actor(p_clave); if coalesce((a->>'dueno')::boolean,false) is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
 select * into cfg from private.inventario_config where id=1;
 if not found or not coalesce(cfg.habilitado,false) then return json_build_object('ok',false,'error','inventario_apagado'); end if;
 if p_motivo is null or length(btrim(p_motivo)) not between 5 and 300 then return json_build_object('ok',false,'error','motivo_obligatorio'); end if;
 select * into e from private.estadias where id=p_estadia_id for update;
 if not found or e.anulada_en is not null or e.salio_en is not null then return json_build_object('ok',false,'error','salida_no_disponible'); end if;
 if not exists(select 1 from private.checkins_activos c where c.estadia_id=e.id) then return json_build_object('ok',false,'error','salida_sin_huespedes'); end if;
 if private.estadia_salida(e.id) is distinct from (now() at time zone 'America/Argentina/Buenos_Aires')::date then return json_build_object('ok',false,'error','salida_no_es_hoy'); end if;
 room:=private.habitacion_normal(e.habitacion);
 if room is null or upper(private.habitacion_normal(p_habitacion)) is distinct from upper(room) then return json_build_object('ok',false,'error','habitacion_no_coincide'); end if;
 if p_ingreso is distinct from (now() at time zone 'America/Argentina/Buenos_Aires')::date then return json_build_object('ok',false,'error','llegada_no_es_hoy'); end if;
 perform private.habitacion_bloquear(upper(room));
 -- Validate form first; overlap/block checks run after true checkout under the room lock.
 v:=private.anotada_validar(p_titular,p_ingreso,room,p_noches,p_categoria,p_canal,p_huespedes,p_efectivo,p_transferencia,p_usd,p_sena,p_fecha_sena,p_nota,null);
 if not coalesce((v->>'ok')::boolean,false) then return json_build_object('ok',false,'error','datos_invalidos','campos',v->'campos'); end if;
 who:=coalesce(nullif(a->>'alias',''),'Dueño');
 sale:=private.recepcion_salida_marcar_core(p_clave,e.id,true,p_motivo);
 if not coalesce((sale->>'ok')::boolean,false) then raise exception using errcode='P0001',message='checkout_no_registrado'; end if;
 perform set_config('app.inventario_checkout_stage',e.id::text,true);
 book:=private.anotada_guardar(who,true,null,p_titular,p_ingreso,room,p_noches,p_categoria,p_canal,p_huespedes,p_efectivo,p_transferencia,p_usd,p_sena,p_fecha_sena,p_nota);
 perform set_config('app.inventario_checkout_stage','',true);
 if not coalesce((book->>'ok')::boolean,false) then raise exception using errcode='P0001',message='reserva_no_creada'; end if;
 perform private.auditar('admin','recambio_checkout_reserva_pendiente',e.id,jsonb_build_object('por',who,'motivo',left(btrim(p_motivo),300),'habitacion',room,'salida_real',true,'reserva_anotada',book->'id','checkin_nuevo',false));
 return json_build_object('ok',true,'checkout_registrado',true,'estadia_id',e.id,'habitacion',room,'reserva_anotada_id',book->'id','estado_nueva_reserva','pendiente_de_limpieza','checkin_realizado',false);
end; $$;
revoke all on function public.admin_estadia_checkout_y_anotar(text,bigint,text,text,date,text,int,int,int,int,numeric,numeric,numeric,numeric,date,text) from public;
grant execute on function public.admin_estadia_checkout_y_anotar(text,bigint,text,text,date,text,int,int,int,int,numeric,numeric,numeric,numeric,date,text) to anon,authenticated;
commit;
