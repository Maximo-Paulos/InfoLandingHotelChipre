-- Operaciones complementarias de habitaciones. No activa el inventario ni modifica reservas.
begin;

alter table private.habitaciones_mantenimiento add column if not exists solicitud_id uuid;
alter table private.habitaciones_mantenimiento add column if not exists solicitud_hash text;
create unique index if not exists habitaciones_mantenimiento_solicitud_uidx
  on private.habitaciones_mantenimiento(solicitud_id) where solicitud_id is not null;

-- Apply the existing shared reception-attempt limiter to the raw-key endpoints
-- in this migration. High-entropy device sessions keep the normal actor path.
-- Return errors (rather than raising) so failed-attempt rows commit, and so a
-- denied role never rolls back or partially changes an operation.
create or replace function private.actor_operaciones(p_clave text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare a jsonb;
begin
  if p_clave ~ '^sd_[0-9a-f]{64}$' then
    a:=private.actor(p_clave);
    return coalesce(a,jsonb_build_object('_auth_error','clave_incorrecta'));
  end if;
  if private.limite_alcanzado('rec',8) then return jsonb_build_object('_auth_error','demasiados_intentos'); end if;
  a:=private.actor(p_clave);
  if a is null then
    perform private.registrar_fallo('rec');
    return jsonb_build_object('_auth_error','clave_incorrecta');
  end if;
  return a;
end; $$;
revoke all on function private.actor_operaciones(text) from public,anon,authenticated;

create or replace function private.inventario_no_lista_con_bloqueo()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform private.habitacion_bloquear(new.habitacion_key);
  if new.estado_operativo='lista' and old.estado_operativo is distinct from 'lista' and exists(
    select 1 from private.habitaciones_mantenimiento m where m.habitacion_id=new.id and m.resuelto_en is null
      and m.bloquea_oferta and m.inicia<=now()) then
    raise exception using errcode='P0001',message='inventario_mantenimiento_abierto';
  end if;
  return new;
end; $$;
drop trigger if exists habitaciones_no_lista_con_bloqueo on private.habitaciones_fisicas;
create trigger habitaciones_no_lista_con_bloqueo before update of estado_operativo on private.habitaciones_fisicas
for each row execute function private.inventario_no_lista_con_bloqueo();

create or replace function private.inventario_registrar_limpieza()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_anterior text; v_bloquea boolean; v_siguiente text; v_aplica boolean; v_actor text; v_rol text;
begin
  v_actor:=coalesce(nullif(current_setting('app.inventario_actor',true),''),new.limpiada_por);
  v_rol:=case when current_setting('app.inventario_rol',true) in ('admin','recepcion') then current_setting('app.inventario_rol',true) else 'sistema' end;
  select estado_operativo into v_anterior from private.habitaciones_fisicas where id=new.habitacion_id for update;
  select not exists(select 1 from private.estadias e where e.id<>new.estadia_id and e.anulada_en is null
    and upper(private.habitacion_normal(e.habitacion))=(select habitacion_key from private.habitaciones_fisicas where id=new.habitacion_id)
    and (e.salio_en is null or (e.salio_en,e.id)>(new.salida_verificada_en,new.estadia_id))) into v_aplica;
  select exists(select 1 from private.habitaciones_mantenimiento m where m.habitacion_id=new.habitacion_id
    and m.resuelto_en is null and m.bloquea_oferta and m.inicia<=new.limpiada_en
    ) into v_bloquea;
  v_siguiente:=case when not v_aplica then v_anterior when v_bloquea then 'fuera_servicio' else 'lista' end;
  if v_aplica then update private.habitaciones_fisicas set estado_operativo=v_siguiente,estado_desde=new.limpiada_en,
    estado_por=v_actor,actualizado=now(),actualizado_por=v_actor where id=new.habitacion_id; end if;
  insert into private.habitaciones_eventos(habitacion_id,tipo,actor,rol,ocurrido_en,motivo,anterior,nuevo)
  values(new.habitacion_id,'limpieza',v_actor,v_rol,new.limpiada_en,
    case when v_aplica then 'Salida verificada; limpieza posterior' else 'Limpieza histórica; estado actual sin cambio' end,
    jsonb_build_object('estado',v_anterior),jsonb_build_object('estado',v_siguiente,'estadia',new.estadia_id));
  return new;
end; $$;

create or replace function private.inventario_mantenimiento_estado()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_actor text; v_rol text;
begin
  v_actor:=coalesce(nullif(current_setting('app.inventario_actor',true),''),case when tg_op='INSERT' then new.creado_por else new.resuelto_por end,'sistema');
  v_rol:=case when current_setting('app.inventario_rol',true) in ('admin','recepcion') then current_setting('app.inventario_rol',true) else 'sistema' end;
  if tg_op='INSERT' and new.bloquea_oferta and new.inicia<=now() and (new.termina is null or now()<new.termina) then
    update private.habitaciones_fisicas set estado_operativo='fuera_servicio',estado_desde=now(),estado_por=v_actor,
      actualizado=now(),actualizado_por=v_actor where id=new.habitacion_id;
  end if;
  if tg_op='INSERT' then
    insert into private.habitaciones_eventos(habitacion_id,tipo,actor,rol,ocurrido_en,motivo,anterior,nuevo)
    values(new.habitacion_id,'mantenimiento',v_actor,v_rol,new.creado,new.detalle,jsonb_build_object('estado','sin_cambio'),
      jsonb_build_object('bloquea',new.bloquea_oferta,'inicia',new.inicia,'termina',new.termina,'gravedad',new.gravedad,'id',new.id));
  elsif tg_op='UPDATE' and old.resuelto_en is null and new.resuelto_en is not null and old.bloquea_oferta then
    if old.inicia<=now() then
      if exists(select 1 from private.habitaciones_mantenimiento m where m.habitacion_id=new.habitacion_id and m.id<>new.id
        and m.resuelto_en is null and m.bloquea_oferta and m.inicia<=now()) then
        update private.habitaciones_fisicas set estado_operativo='fuera_servicio',estado_desde=now(),estado_por=v_actor,
          actualizado=now(),actualizado_por=v_actor where id=new.habitacion_id;
      else
        update private.habitaciones_fisicas set estado_operativo='falta_limpiar',estado_desde=now(),estado_por=v_actor,
          actualizado=now(),actualizado_por=v_actor where id=new.habitacion_id;
      end if;
    end if;
    insert into private.habitaciones_eventos(habitacion_id,tipo,actor,rol,ocurrido_en,motivo,anterior,nuevo)
    values(new.habitacion_id,'mantenimiento',v_actor,v_rol,new.resuelto_en,coalesce(new.resolucion,new.detalle),
      jsonb_build_object('bloqueo','abierto'),jsonb_build_object('bloqueo','resuelto','id',new.id));
  end if;
  return new;
end; $$;

-- Mostrar solo metadatos de habitación, nunca nombres ni datos de huéspedes.
create or replace function public.operaciones_habitaciones(p_clave text)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; a jsonb; cfg private.inventario_config;
begin
  a:=private.actor_operaciones(p_clave);
  r:=a->>'_auth_error';
  if r is not null then return json_build_object('ok',false,'error',r); end if;
  if coalesce(a->>'rol','') not in ('admin','recepcion') then return json_build_object('ok',false,'error','sin_permiso'); end if;
  select * into cfg from private.inventario_config where id=1;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  return json_build_object('ok',true,'habilitado',cfg.habilitado,'dueno',coalesce((a->>'dueno')::boolean,false),
    'habitaciones',(select coalesce(json_agg(json_build_object('id',h.id,'habitacion',h.habitacion,'estado',h.estado_operativo,
      'mantenimientos',(select coalesce(json_agg(json_build_object('id',m.id,'creado',m.creado,'inicia',m.inicia,'termina',m.termina,
       'gravedad',m.gravedad,'bloquea',m.bloquea_oferta,'detalle',m.detalle,'creado_por',m.creado_por,
       'resuelto_en',m.resuelto_en,'resuelto_por',m.resuelto_por,'resolucion',m.resolucion)
       order by (m.gravedad='grave') desc,m.creado desc),'[]'::json)
       from private.habitaciones_mantenimiento m where m.habitacion_id=h.id))), '[]'::json)
       from private.habitaciones_fisicas h),
    'limpiezas_pendientes',(select coalesce(json_agg(json_build_object('estadia_id',e.id,'habitacion',e.habitacion,'salida',e.salio_en)
       order by e.salio_en),'[]'::json)
       from private.estadias e join private.habitaciones_fisicas h
        on h.habitacion_key=upper(private.habitacion_normal(e.habitacion))
       where e.anulada_en is null and e.salio_en is not null and not exists
        (select 1 from private.habitaciones_limpiezas l where l.estadia_id=e.id and l.habitacion_id=h.id and l.salida_verificada_en=e.salio_en)),
    'prioridades',(select coalesce(json_agg(json_build_object('habitacion',e.habitacion,'salida_registrada',e.salio_en is not null,
      'llegada',a.fecha_ingreso,'hora_llegada',null)), '[]'::json)
      from private.estadias e join private.reservas_anotadas a on a.habitacion=e.habitacion
      where e.anulada_en is null and private.estadia_salida(e.id)=(now() at time zone 'America/Argentina/Buenos_Aires')::date
       and a.cancelada_en is null and a.estadia_id is null
       and a.fecha_ingreso=(now() at time zone 'America/Argentina/Buenos_Aires')::date));
end;
$$;
revoke all on function public.operaciones_habitaciones(text) from public;
grant execute on function public.operaciones_habitaciones(text) to anon,authenticated;

create or replace function public.operacion_habitacion_limpieza_confirmar(p_clave text,p_estadia_id bigint,p_nota text default null)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; a jsonb; e private.estadias; h private.habitaciones_fisicas; cfg private.inventario_config; who text;
begin
  a:=private.actor_operaciones(p_clave);
  r:=a->>'_auth_error';
  if r is not null then return json_build_object('ok',false,'error',r); end if;
  if coalesce(a->>'rol','') not in ('admin','recepcion') then return json_build_object('ok',false,'error','sin_permiso'); end if;
  select * into cfg from private.inventario_config where id=1;
  if not coalesce(cfg.habilitado,false) then return json_build_object('ok',false,'error','inventario_apagado'); end if;
  if p_nota is not null and length(p_nota)>300 then return json_build_object('ok',false,'error','nota_invalida'); end if;
  select * into e from private.estadias where id=p_estadia_id for update;
  if not found or e.anulada_en is not null or e.salio_en is null then return json_build_object('ok',false,'error','limpieza_salida_no_confirmada'); end if;
  select * into h from private.habitaciones_fisicas where habitacion_key=upper(private.habitacion_normal(e.habitacion)) for update;
  if not found then return json_build_object('ok',false,'error','inventario_habitacion_desconocida'); end if;
  perform private.habitacion_bloquear(h.habitacion_key);
  if exists(select 1 from private.habitaciones_limpiezas where estadia_id=e.id) then return json_build_object('ok',false,'error','limpieza_ya_registrada'); end if;
  who:=coalesce(nullif(a->>'alias',''),'Equipo');
  perform set_config('app.inventario_actor',who,true); perform set_config('app.inventario_rol',a->>'rol',true);
  insert into private.habitaciones_limpiezas(habitacion_id,estadia_id,salida_verificada_en,limpiada_en,limpiada_por,nota)
    values(h.id,e.id,e.salio_en,greatest(now(),e.salio_en),who,nullif(btrim(p_nota),''));
  return json_build_object('ok',true,'habitacion',h.habitacion,'limpiada_en',greatest(now(),e.salio_en));
end;
$$;
revoke all on function public.operacion_habitacion_limpieza_confirmar(text,bigint,text) from public;
grant execute on function public.operacion_habitacion_limpieza_confirmar(text,bigint,text) to anon,authenticated;

create or replace function public.operacion_habitacion_mantenimiento_guardar(p_clave text,p_solicitud uuid,p_habitacion_id bigint,p_gravedad text,p_dias int,p_detalle text)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; a jsonb; cfg private.inventario_config; h private.habitaciones_fisicas; who text; v_id bigint; v_hash text; v_old_hash text;
begin
  a:=private.actor_operaciones(p_clave);
  r:=a->>'_auth_error';
  if r is not null then return json_build_object('ok',false,'error',r); end if;
  if coalesce(a->>'rol','') not in ('admin','recepcion') then return json_build_object('ok',false,'error','sin_permiso'); end if;
  select * into cfg from private.inventario_config where id=1;
  if not coalesce(cfg.habilitado,false) then return json_build_object('ok',false,'error','inventario_apagado'); end if;
  if p_solicitud is null or p_gravedad not in ('menor','grave') or p_dias not in (5,15,0)
    or p_detalle is null or length(btrim(p_detalle)) not between 3 and 300 then return json_build_object('ok',false,'error','mantenimiento_datos_invalidos'); end if;
  select * into h from private.habitaciones_fisicas where id=p_habitacion_id for update;
  if not found then return json_build_object('ok',false,'error','habitacion_no_existe'); end if;
  perform private.habitacion_bloquear(h.habitacion_key);
  v_hash:=md5(concat_ws('|',p_habitacion_id::text,p_gravedad,p_dias::text,btrim(p_detalle)));
  select id,solicitud_hash into v_id,v_old_hash from private.habitaciones_mantenimiento where solicitud_id=p_solicitud;
  if found then
    if v_old_hash is distinct from v_hash then return json_build_object('ok',false,'error','solicitud_reutilizada'); end if;
    return json_build_object('ok',true,'id',v_id,'duplicado',true);
  end if;
  who:=coalesce(nullif(a->>'alias',''),'Equipo');
  perform set_config('app.inventario_actor',who,true); perform set_config('app.inventario_rol',a->>'rol',true);
  insert into private.habitaciones_mantenimiento(habitacion_id,inicia,termina,gravedad,bloquea_oferta,detalle,creado_por,solicitud_id,solicitud_hash)
    values(h.id,now(),case when p_dias=0 then null else now()+make_interval(days=>p_dias) end,p_gravedad,p_gravedad='grave',btrim(p_detalle),who,p_solicitud,v_hash)
    on conflict(solicitud_id) where solicitud_id is not null do nothing returning id into v_id;
  if v_id is null then
    select id,solicitud_hash into v_id,v_old_hash from private.habitaciones_mantenimiento where solicitud_id=p_solicitud;
    if v_old_hash is distinct from v_hash then return json_build_object('ok',false,'error','solicitud_reutilizada'); end if;
    return json_build_object('ok',true,'id',v_id,'duplicado',true);
  end if;
  return json_build_object('ok',true,'id',v_id,'duplicado',false);
end;
$$;
revoke all on function public.operacion_habitacion_mantenimiento_guardar(text,uuid,bigint,text,int,text) from public;
grant execute on function public.operacion_habitacion_mantenimiento_guardar(text,uuid,bigint,text,int,text) to anon,authenticated;

create or replace function public.admin_mantenimiento_previsualizar(p_clave text,p_habitacion_id bigint,p_dias int)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; a jsonb; h private.habitaciones_fisicas; v_desde date; v_hasta date;
begin
  r:=private.comprobar_clave(p_clave); if r<>'ok' then return json_build_object('ok',false,'error',r); end if;
  a:=private.actor(p_clave); if coalesce((a->>'dueno')::boolean,false) is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  if p_dias not in (5,15,0) then return json_build_object('ok',false,'error','mantenimiento_datos_invalidos'); end if;
  select * into h from private.habitaciones_fisicas where id=p_habitacion_id;
  if not found then return json_build_object('ok',false,'error','habitacion_no_existe'); end if;
  v_desde:=(now() at time zone 'America/Argentina/Buenos_Aires')::date;
  v_hasta:=case when p_dias=0 then 'infinity'::date else v_desde+p_dias end;
  return json_build_object('ok',true,'habitacion',h.habitacion,'dias',p_dias,
    'fechas_desconocidas',(select count(*) from private.estadias e left join private.reservas_anotadas a on a.estadia_id=e.id where e.anulada_en is null
      and upper(private.habitacion_normal(e.habitacion))=h.habitacion_key
      and (coalesce(e.noche_operativa,a.fecha_ingreso,(e.llegada_real at time zone 'America/Argentina/Buenos_Aires')::date) is null
        or coalesce((e.salio_en at time zone 'America/Argentina/Buenos_Aires')::date,private.estadia_salida(e.id)) is null)),
    'reservas',(select coalesce(json_agg(x order by x->>'desde'),'[]'::json) from (
      select json_build_object('referencia','Reserva #'||e.numero,'desde',coalesce(e.noche_operativa,a.fecha_ingreso,(e.llegada_real at time zone 'America/Argentina/Buenos_Aires')::date),
        'hasta',coalesce((e.salio_en at time zone 'America/Argentina/Buenos_Aires')::date,private.estadia_salida(e.id)),
        'estado',case when e.salio_en is null then 'En estadía / prevista' else 'Salida registrada' end) x
      from private.estadias e left join private.reservas_anotadas a on a.estadia_id=e.id
      where e.anulada_en is null and upper(private.habitacion_normal(e.habitacion))=h.habitacion_key
        and coalesce(e.noche_operativa,a.fecha_ingreso,(e.llegada_real at time zone 'America/Argentina/Buenos_Aires')::date) < v_hasta
        and coalesce((e.salio_en at time zone 'America/Argentina/Buenos_Aires')::date,private.estadia_salida(e.id),'infinity'::date) > v_desde
      union all
      select json_build_object('referencia','Reserva anotada #'||a.numero,'desde',a.fecha_ingreso,'hasta',a.fecha_ingreso+a.noches,'estado','Anotada')
      from private.reservas_anotadas a where a.cancelada_en is null and a.estadia_id is null
        and upper(private.habitacion_normal(a.habitacion))=h.habitacion_key
        and a.fecha_ingreso<v_hasta and a.fecha_ingreso+a.noches>v_desde
    ) q));
end;
$$;
revoke all on function public.admin_mantenimiento_previsualizar(text,bigint,int) from public;
grant execute on function public.admin_mantenimiento_previsualizar(text,bigint,int) to anon,authenticated;

create or replace function public.admin_habitacion_mantenimiento_resolver(p_clave text,p_id bigint,p_resolucion text)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; a jsonb; who text; m private.habitaciones_mantenimiento;
begin
  a:=private.actor_operaciones(p_clave);
  r:=a->>'_auth_error';
  if r is not null then return json_build_object('ok',false,'error',r); end if;
  if coalesce((a->>'dueno')::boolean,false) is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  if p_resolucion is null or length(btrim(p_resolucion)) not between 5 and 300 then return json_build_object('ok',false,'error','resolucion_obligatoria'); end if;
  select * into m from private.habitaciones_mantenimiento where id=p_id for update;
  if not found then return json_build_object('ok',false,'error','mantenimiento_no_existe'); end if;
  if m.resuelto_en is not null then return json_build_object('ok',false,'error','mantenimiento_ya_resuelto'); end if;
  who:=coalesce(nullif(a->>'alias',''),'Dueño');
  perform set_config('app.inventario_actor',who,true); perform set_config('app.inventario_rol','admin',true);
  update private.habitaciones_mantenimiento set resuelto_en=now(),resuelto_por=who,resolucion=btrim(p_resolucion) where id=p_id;
  return json_build_object('ok',true,'estado_siguiente','falta_limpiar','requiere_confirmacion_limpieza',true);
end;
$$;
revoke all on function public.admin_habitacion_mantenimiento_resolver(text,bigint,text) from public;
grant execute on function public.admin_habitacion_mantenimiento_resolver(text,bigint,text) to anon,authenticated;
commit;
