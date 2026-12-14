-- Reubicación de una reserva entrante y extensión de la estadía vigente: una operación dueña y atómica.
-- Requiere que el piloto de inventario esté explícitamente habilitado y reconciliado.
begin;

create table if not exists private.inventario_operaciones (
  solicitud_id uuid primary key,
  actor text not null,
  payload_hash text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  resultado jsonb,
  creado timestamptz not null default now()
);
alter table private.inventario_operaciones enable row level security;
revoke all on private.inventario_operaciones from public, anon, authenticated;

create or replace function private.inventario_crear_extension(
  p_actor text, p_estadia_id bigint, p_noches int, p_monto numeric, p_medio_pago int,
  p_nota text, p_cobertura text, p_cobrar boolean, p_cobrado_en timestamptz, p_moneda text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  e private.estadias;
  ca private.catalogo;
  v_salida date;
  v_cobertura text := coalesce(p_cobertura,'cobro');
  v_monto numeric := 0;
  v_medio int;
  v_moneda text;
  v_cobrado timestamptz;
  v_nota text := nullif(btrim(coalesce(p_nota,'')),'');
  v_err text[] := array[]::text[];
  v_id bigint;
  v_cobro bigint;
  v_total int;
  v_result jsonb;
begin
  select * into e from private.estadias where id=p_estadia_id for update;
  if not found then return jsonb_build_object('ok',false,'error','no_existe'); end if;
  if e.anulada_en is not null then return jsonb_build_object('ok',false,'error','reserva_anulada'); end if;
  if e.salio_en is not null then return jsonb_build_object('ok',false,'error','ya_salio'); end if;
  v_moneda := coalesce(nullif(upper(btrim(p_moneda)),''), e.moneda);
  if v_moneda not in ('ARS','USD') then return jsonb_build_object('ok',false,'error','datos_invalidos','campos',jsonb_build_array('moneda')); end if;
  if not exists(select 1 from private.checkins_activos c where c.estadia_id=e.id) then return jsonb_build_object('ok',false,'error','sin_huespedes'); end if;
  v_salida := private.estadia_salida(e.id);
  if v_salida is null then return jsonb_build_object('ok',false,'error','salida_desconocida'); end if;
  v_total := coalesce(e.noches,0)+private.estadia_noches_extra(e.id)+coalesce(p_noches,0);
  if p_noches is null or p_noches not between 1 and 60 or v_total>365 then v_err:=array_append(v_err,'noches'); end if;
  if v_nota is not null and (length(v_nota)>200 or v_nota ~ '[[:cntrl:]]') then v_err:=array_append(v_err,'nota'); end if;
  if v_cobertura not in ('cobro','cubierta') then v_err:=array_append(v_err,'cobertura'); end if;
  select * into ca from private.catalogo where id=e.canal_id;
  if found and not ca.cobra then
    v_cobertura:='factura_aparte';
  elsif v_cobertura='cubierta' then
    if coalesce(p_monto,0)<>0 then v_err:=array_append(v_err,'monto'); end if;
  else
    v_monto:=round(coalesce(p_monto,0),2);
    if p_monto is null or v_monto<=0 or v_monto>=1e12 then v_err:=array_append(v_err,'monto'); end if;
  end if;
  if v_cobertura='cobro' and coalesce(p_cobrar,true) then
    v_medio:=coalesce(p_medio_pago,e.medio_pago_id);
    if not exists(select 1 from private.medios_pago m where m.id=v_medio and (m.activo or m.id=e.medio_pago_id)) then v_err:=array_append(v_err,'medio_pago'); end if;
    if p_cobrado_en is not null and (p_cobrado_en>now()+interval '5 minutes' or p_cobrado_en<now()-interval '400 days') then v_err:=array_append(v_err,'cobrado_en'); end if;
    v_cobrado:=coalesce(p_cobrado_en,now());
  end if;
  if array_length(v_err,1) is not null then return jsonb_build_object('ok',false,'error','datos_invalidos','campos',to_jsonb(v_err)); end if;
  insert into private.estadia_extensiones(estadia_id,noches,monto,moneda,cobertura,cargado_por,nota,salida_anterior)
    values(e.id,p_noches,v_monto,v_moneda,v_cobertura,coalesce(nullif(btrim(p_actor),''),'Dueño'),v_nota,v_salida) returning id into v_id;
  if v_cobertura='cobro' and coalesce(p_cobrar,true) then
    insert into private.estadia_cobros(extension_id,estadia_id,monto,moneda,medio_pago_id,cobrado_en,cargado_por)
      values(v_id,e.id,v_monto,v_moneda,v_medio,v_cobrado,coalesce(nullif(btrim(p_actor),''),'Dueño')) returning id into v_cobro;
  end if;
  perform private.auditar('admin','reserva_extender',null,jsonb_build_object('estadia',e.id,'numero',e.numero,'extension',v_id,
    'noches',p_noches,'monto',v_monto,'moneda',v_moneda,'cobertura',v_cobertura,'cobro',v_cobro,
    'salida_anterior',v_salida,'salida_nueva',v_salida+p_noches,'por',coalesce(nullif(btrim(p_actor),''),'Dueño')));
  v_result:=jsonb_build_object('ok',true,'id',v_id,'numero',e.numero,'cobertura',v_cobertura,'salida',v_salida+p_noches,
    'noches_extra',private.estadia_noches_extra(e.id),'noches_total',case when e.noches is null then null else e.noches+private.estadia_noches_extra(e.id) end,
    'monto',v_monto,'moneda',v_moneda,'cobrado',private.extension_cobrado(v_id),'saldo',v_monto-private.extension_cobrado(v_id),'cobro',v_cobro);
  return v_result;
end;
$$;
revoke all on function private.inventario_crear_extension(text,bigint,int,numeric,int,text,text,boolean,timestamptz,text) from public, anon, authenticated;

create or replace function private.inventario_estadia_extender_reubicar(
  p_actor text, p_estadia_id bigint, p_anotada_id bigint, p_habitacion_destino text,
  p_noches int, p_monto numeric, p_medio_pago int, p_nota text, p_cobertura text,
  p_cobrar boolean, p_cobrado_en timestamptz, p_motivo text, p_moneda text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  e private.estadias;
  a private.reservas_anotadas;
  cfg private.inventario_config;
  v_actor text := coalesce(nullif(btrim(p_actor), ''), 'Dueño');
  v_destino text := private.habitacion_normal(p_habitacion_destino);
  v_actual text;
  v_salida date;
  v_hasta date;
  v_conflict_end date;
  v_ext json;
  v_error text;
  v_hoy date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
  v_extension_id bigint;
  v_cobro_id bigint;
begin
  select * into cfg from private.inventario_config where id=1;
  if not found or not cfg.habilitado then return jsonb_build_object('ok',false,'error','inventario_apagado'); end if;
  if p_motivo is null or length(btrim(p_motivo)) not between 8 and 300 or p_motivo ~ '[[:cntrl:]]' then
    return jsonb_build_object('ok',false,'error','motivo_obligatorio');
  end if;
  if not private.habitacion_ok(v_destino) or p_noches is null or p_noches not between 1 and 60 then
    return jsonb_build_object('ok',false,'error','datos_invalidos');
  end if;

  select * into e from private.estadias where id=p_estadia_id for update;
  if not found then return jsonb_build_object('ok',false,'error','estadia_no_existe'); end if;
  select * into a from private.reservas_anotadas where id=p_anotada_id for update;
  if not found then return jsonb_build_object('ok',false,'error','anotada_no_existe'); end if;
  if e.anulada_en is not null or e.salio_en is not null then return jsonb_build_object('ok',false,'error','estadia_cerrada'); end if;
  if a.cancelada_en is not null or a.estadia_id is not null then return jsonb_build_object('ok',false,'error','anotada_no_disponible'); end if;
  if not exists (select 1 from private.checkins_activos c where c.estadia_id=e.id) then
    return jsonb_build_object('ok',false,'error','sin_huespedes');
  end if;
  v_actual := private.habitacion_normal(e.habitacion);
  if v_actual is null or upper(private.habitacion_normal(a.habitacion)) <> upper(v_actual) then
    return jsonb_build_object('ok',false,'error','anotada_no_es_conflicto');
  end if;
  if v_destino is null or upper(v_destino)=upper(v_actual) then return jsonb_build_object('ok',false,'error','destino_invalido'); end if;
  v_salida := private.estadia_salida(e.id);
  if v_salida is null then return jsonb_build_object('ok',false,'error','salida_desconocida'); end if;
  if not (a.fecha_ingreso < v_salida + p_noches and v_salida < a.fecha_ingreso + a.noches) then
    return jsonb_build_object('ok',false,'error','anotada_no_es_conflicto');
  end if;
  v_hasta := v_salida + p_noches;
  v_conflict_end := least(a.fecha_ingreso + a.noches, v_hasta);
  if greatest(a.fecha_ingreso,v_salida) >= v_conflict_end then
    return jsonb_build_object('ok',false,'error','anotada_no_es_conflicto');
  end if;
  if coalesce(e.noches,0) + private.estadia_noches_extra(e.id) + p_noches > 365 then
    return jsonb_build_object('ok',false,'error','limite_noches');
  end if;

  -- Locks en orden estable serializan tanto nuevas reservas como otras operaciones que toman el mismo lock.
  if upper(v_actual) < upper(v_destino) then
    perform private.habitacion_bloquear(v_actual); perform private.habitacion_bloquear(v_destino);
  else
    perform private.habitacion_bloquear(v_destino); perform private.habitacion_bloquear(v_actual);
  end if;

  -- Primer cambio: mover solo la asignación física; el trigger valida el intervalo completo en destino.
  update private.reservas_anotadas
     set habitacion=v_destino, editado_en=now(), editado_por=v_actor
   where id=a.id;

  -- La RPC vigente conserva todos los controles de extensión/cobro y su historial original.
  v_ext := private.inventario_crear_extension(v_actor,e.id,p_noches,p_monto,p_medio_pago,p_nota,
                                                  p_cobertura,p_cobrar,p_cobrado_en,p_moneda);
  if coalesce((v_ext->>'ok')::boolean,false) is not true then
    raise exception using errcode='P0001', message='extension_rechazada:' || coalesce(v_ext->>'error','desconocido');
  end if;
  v_extension_id := (v_ext->>'id')::bigint;
  v_cobro_id := nullif(v_ext->>'cobro','')::bigint;

  if not exists(select 1 from private.habitaciones_fisicas where habitacion_key=upper(v_actual))
     or not exists(select 1 from private.habitaciones_fisicas where habitacion_key=upper(v_destino)) then
    raise exception using errcode='P0001',message='inventario_habitacion_desconocida';
  end if;
  insert into private.habitaciones_eventos (habitacion_id,tipo,actor,rol,motivo,anterior,nuevo)
  select id,'reserva',v_actor,'admin',btrim(p_motivo),
         jsonb_build_object('reserva_anotada',a.id,'habitacion',a.habitacion),
         jsonb_build_object('reserva_anotada',a.id,'habitacion',v_destino,'estadía_extendida',e.id,'extension',v_extension_id)
    from private.habitaciones_fisicas where habitacion_key=upper(v_actual);
  insert into private.habitaciones_eventos (habitacion_id,tipo,actor,rol,motivo,anterior,nuevo)
  select id,'reserva',v_actor,'admin',btrim(p_motivo),
         jsonb_build_object('reserva_anotada',a.id,'habitacion',a.habitacion),
         jsonb_build_object('reserva_anotada',a.id,'habitacion',v_destino,'estadía_extendida',e.id,'extension',v_extension_id)
    from private.habitaciones_fisicas where habitacion_key=upper(v_destino);
  perform private.auditar('admin','inventario_reubicar_extender',null,
    jsonb_build_object('estadia',e.id,'anotada',a.id,'habitacion_anterior',a.habitacion,
      'habitacion_nueva',v_destino,'salida_anterior',v_salida,'salida_nueva',v_ext->'salida',
      'extension',v_extension_id,'cobro',v_cobro_id,'motivo',btrim(p_motivo),'por',v_actor));
  return jsonb_build_object('ok',true,'estadia',e.id,'anotada',a.id,'habitacion_anterior',a.habitacion,
    'habitacion_nueva',v_destino,'extension',v_ext);
exception
  when serialization_failure or deadlock_detected or lock_not_available then
    raise; -- No cachear fallas transitorias: la solicitud UUID debe poder reintentarse.
  when others then
  get stacked diagnostics v_error = message_text;
  return jsonb_build_object('ok',false,'error',case
    when v_error in ('inventario_reserva_conflicto','inventario_habitacion_desconocida','inventario_habitacion_invalida',
      'inventario_estado_desconocido','inventario_estado_no_disponible','inventario_fuera_servicio','inventario_limpieza_pendiente',
      'inventario_mantenimiento','inventario_fecha_desconocida','inventario_cobertura_desconocida','inventario_intervalo_invalido',
      'inventario_reubicacion_atomica_no_disponible','inventario_estadia_no_existe','inventario_estadia_cerrada','inventario_salida_desconocida') then v_error
    when v_error like 'extension_rechazada:%' then substring(v_error from 21)
    else 'operacion_no_completada' end);
end;
$$;
revoke all on function private.inventario_estadia_extender_reubicar(text,bigint,bigint,text,int,numeric,int,text,text,boolean,timestamptz,text,text) from public, anon, authenticated;

create or replace function public.admin_estadia_extender_reubicar(
  p_clave text, p_solicitud uuid, p_estadia_id bigint, p_anotada_id bigint, p_habitacion_destino text,
  p_noches int, p_monto numeric, p_medio_pago int default null, p_nota text default null,
  p_cobertura text default 'cobro', p_cobrar boolean default true, p_cobrado_en timestamptz default null,
  p_motivo text default null, p_moneda text default null
) returns json language plpgsql security definer set search_path = '' as $$
declare
  r text;
  v_actor jsonb;
  v_hash text;
  op private.inventario_operaciones;
  v_result jsonb;
begin
  r := private.comprobar_clave(p_clave);
  if r <> 'ok' then return json_build_object('ok',false,'error',r); end if;
  v_actor := private.actor(p_clave);
  if coalesce((v_actor->>'dueno')::boolean,false) is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  if p_solicitud is null then return json_build_object('ok',false,'error','solicitud_requerida'); end if;
  v_hash := encode(extensions.digest(jsonb_build_object('estadia',p_estadia_id,'anotada',p_anotada_id,
    'destino',private.habitacion_normal(p_habitacion_destino),'noches',p_noches,'monto',p_monto,
    'medio',p_medio_pago,'nota',p_nota,'cobertura',p_cobertura,'cobrar',p_cobrar,
    'cobrado_en',p_cobrado_en,'motivo',p_motivo,'moneda',coalesce(nullif(upper(btrim(p_moneda)),''),''))::text,'sha256'),'hex');
  insert into private.inventario_operaciones (solicitud_id,actor,payload_hash)
    values (p_solicitud,v_actor->>'alias',v_hash) on conflict (solicitud_id) do nothing;
  select * into op from private.inventario_operaciones where solicitud_id=p_solicitud for update;
  if op.payload_hash <> v_hash then return json_build_object('ok',false,'error','solicitud_reutilizada'); end if;
  if op.resultado is not null then return op.resultado::json; end if;
  v_result := private.inventario_estadia_extender_reubicar(v_actor->>'alias',p_estadia_id,p_anotada_id,p_habitacion_destino,
    p_noches,p_monto,p_medio_pago,p_nota,p_cobertura,p_cobrar,p_cobrado_en,p_motivo,p_moneda);
  update private.inventario_operaciones set resultado=v_result where solicitud_id=p_solicitud;
  return v_result::json;
end;
$$;
revoke all on function public.admin_estadia_extender_reubicar(text,uuid,bigint,bigint,text,int,numeric,int,text,text,boolean,timestamptz,text,text) from public;
grant execute on function public.admin_estadia_extender_reubicar(text,uuid,bigint,bigint,text,int,numeric,int,text,text,boolean,timestamptz,text,text) to anon, authenticated;

commit;
