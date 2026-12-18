-- Initial inspection cutover plus owner-only, atomic move of an active stay.
-- Additive only; no rooms/reservations are changed and inventory stays off.
begin;
alter table private.inventario_config add column if not exists inspeccion_inicial_desde timestamptz not null default now();
comment on column private.inventario_config.inspeccion_inicial_desde is 'Corte de primera inspección del inventario; checkouts anteriores sin limpieza ligada requieren inspección física, no se infiere suciedad.';

-- Permit room change only inside the owner-only RPC below after it has acquired locks and set the private transaction flag.
create or replace function private.inventario_validar_reserva()
returns trigger language plpgsql security definer set search_path = '' as $$
declare cfg private.inventario_config; v_desde date; v_hasta date; v_extra int:=0; v_resultado text; v_excluir bigint:=null; v_permitir_ocupada boolean:=false;
begin
  select * into cfg from private.inventario_config where id=1;
  if not found or not cfg.habilitado then return new; end if;
  if tg_table_name='estadias' then
    if new.anulada_en is not null then return new; end if;
    if tg_op='UPDATE' and upper(private.habitacion_normal(new.habitacion)) is distinct from upper(private.habitacion_normal(old.habitacion))
      and coalesce(current_setting('app.inventario_owner_move',true),'')<>'yes' then
      raise exception using errcode='P0001',message='inventario_reubicacion_atomica_no_disponible'; end if;
    select coalesce(new.noche_operativa,a.fecha_ingreso,(new.llegada_real at time zone 'America/Argentina/Buenos_Aires')::date)
      into v_desde from (select 1) seed left join private.reservas_anotadas a on a.estadia_id=new.id;
    if tg_op='UPDATE' then
      v_excluir:=new.id; v_extra:=private.estadia_noches_extra(new.id);
      v_permitir_ocupada:=upper(private.habitacion_normal(new.habitacion))=upper(private.habitacion_normal(old.habitacion));
    end if;
    v_hasta:=coalesce(v_desde+new.noches+v_extra,new.salida_conocida+v_extra);
    if v_desde is null or v_hasta is null then raise exception using errcode='P0001',message='inventario_fecha_desconocida'; end if;
    v_resultado:=private.inventario_validar_intervalo(new.habitacion,v_desde,v_hasta,v_excluir,null,v_permitir_ocupada,false);
  else
    if new.cancelada_en is not null then return new; end if;
    if new.estadia_id is not null then return new; end if;
    v_desde:=new.fecha_ingreso; v_hasta:=new.fecha_ingreso+new.noches;
    if tg_op='UPDATE' then v_excluir:=new.id; end if;
    v_resultado:=private.inventario_validar_intervalo(new.habitacion,v_desde,v_hasta,null,v_excluir,false,true);
  end if;
  if v_resultado<>'ok' then raise exception using errcode='P0001',message='inventario_'||v_resultado; end if;
  return new;
end; $$;
revoke all on function private.inventario_validar_reserva() from public,anon,authenticated;

create or replace function private.inventario_owner_move_sincronizar()
returns trigger language plpgsql security definer set search_path = '' as $$
declare cfg private.inventario_config; oldh private.habitaciones_fisicas; newh private.habitaciones_fisicas; actor text; role_name text;
begin
  select * into cfg from private.inventario_config where id=1;
  if not coalesce(cfg.habilitado,false) or coalesce(current_setting('app.inventario_owner_move',true),'')<>'yes'
    or upper(private.habitacion_normal(old.habitacion))=upper(private.habitacion_normal(new.habitacion)) then return new; end if;
  select * into oldh from private.habitaciones_fisicas where habitacion_key=upper(private.habitacion_normal(old.habitacion)) for update;
  select * into newh from private.habitaciones_fisicas where habitacion_key=upper(private.habitacion_normal(new.habitacion)) for update;
  if oldh.id is null or newh.id is null then raise exception using errcode='P0001',message='inventario_habitacion_desconocida'; end if;
  actor:=coalesce(nullif(current_setting('app.inventario_actor',true),''),'Dueño');
  role_name:=case when current_setting('app.inventario_rol',true)='admin' then 'admin' else 'sistema' end;
  update private.habitaciones_fisicas h set estado_operativo=case when exists(
      select 1 from private.estadias e where e.id<>new.id and e.anulada_en is null and e.salio_en is null
       and upper(private.habitacion_normal(e.habitacion))=oldh.habitacion_key) then 'ocupada' else 'falta_limpiar' end,
    estado_desde=now(),estado_por=actor,actualizado=now(),actualizado_por=actor where h.id=oldh.id;
  update private.habitaciones_fisicas set estado_operativo='ocupada',estado_desde=now(),estado_por=actor,actualizado=now(),actualizado_por=actor where id=newh.id;
  perform private.auditar('admin','inventario_estadia_mover',new.id,jsonb_build_object('por',actor,'rol',role_name,'habitacion_anterior',old.habitacion,'habitacion_nueva',new.habitacion));
  insert into private.habitaciones_eventos(habitacion_id,tipo,actor,rol,ocurrido_en,motivo,anterior,nuevo)
   values(oldh.id,'reserva',actor,role_name,now(),'Movimiento owner-only de estadía activa',jsonb_build_object('habitacion',old.habitacion,'estado',oldh.estado_operativo),jsonb_build_object('habitacion',new.habitacion,'estadia_id',new.id,'estado','falta_limpiar')),
         (newh.id,'reserva',actor,role_name,now(),'Movimiento owner-only de estadía activa',jsonb_build_object('habitacion',old.habitacion),jsonb_build_object('habitacion',new.habitacion,'estadia_id',new.id,'estado','ocupada'));
  return new;
end; $$;
revoke all on function private.inventario_owner_move_sincronizar() from public,anon,authenticated;
drop trigger if exists estadias_inventario_owner_move on private.estadias;
create trigger estadias_inventario_owner_move after update of habitacion on private.estadias for each row execute function private.inventario_owner_move_sincronizar();

create or replace function public.admin_estadia_habitacion_mover(p_clave text,p_estadia_id bigint,p_habitacion_destino text,p_motivo text)
returns json language plpgsql security definer set search_path = '' as $$
declare auth text; actor jsonb; e private.estadias; destino text; origen text; inicio date; fin date; cfg private.inventario_config; alias text; valido text;
begin
  auth:=private.comprobar_clave(p_clave); if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave); if coalesce((actor->>'dueno')::boolean,false) is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  select * into cfg from private.inventario_config where id=1;
  if not found or not cfg.habilitado then return json_build_object('ok',false,'error','inventario_apagado'); end if;
  if p_motivo is null or length(btrim(p_motivo)) not between 5 and 300 then return json_build_object('ok',false,'error','motivo_obligatorio'); end if;
  destino:=private.habitacion_normal(p_habitacion_destino); if destino is null or not private.habitacion_ok(destino) then return json_build_object('ok',false,'error','habitacion_invalida'); end if;
  select * into e from private.estadias where id=p_estadia_id for update;
  if not found or e.anulada_en is not null or e.salio_en is not null then return json_build_object('ok',false,'error','estadia_cerrada'); end if;
  if not exists(select 1 from private.checkins_activos c where c.estadia_id=e.id) then return json_build_object('ok',false,'error','sin_huespedes'); end if;
  origen:=private.habitacion_normal(e.habitacion);
  if upper(origen)=upper(destino) then return json_build_object('ok',false,'error','destino_invalido'); end if;
  perform private.habitacion_bloquear(case when upper(origen)<upper(destino) then origen else destino end);
  perform private.habitacion_bloquear(case when upper(origen)<upper(destino) then destino else origen end);
  select * into e from private.estadias where id=p_estadia_id for update;
  if e.salio_en is not null or e.anulada_en is not null or upper(private.habitacion_normal(e.habitacion))<>upper(origen) then return json_build_object('ok',false,'error','estadia_cerrada'); end if;
  inicio:=coalesce(e.noche_operativa,private.estadia_llegada(e.id));
  -- estadia_salida already includes the active extension ledger.
  fin:=private.estadia_salida(e.id);
  if inicio is null or fin is null then return json_build_object('ok',false,'error','inventario_fecha_desconocida'); end if;
  valido:=private.inventario_validar_intervalo(destino,inicio,fin,e.id,null,false,false);
  if valido<>'ok' then return json_build_object('ok',false,'error','inventario_'||valido); end if;
  alias:=coalesce(nullif(actor->>'alias',''),'Dueño');
  perform set_config('app.inventario_actor',alias,true); perform set_config('app.inventario_rol','admin',true);
  perform set_config('app.inventario_motivo',left(btrim(p_motivo),300),true); perform set_config('app.inventario_owner_move','yes',true);
  update private.estadias set habitacion=destino,editado_en=now(),editado_por=alias where id=e.id;
  update private.checkins set habitacion=destino,editado_en=now(),editado_por=alias where estadia_id=e.id;
  update private.reservas_anotadas set habitacion=destino,editado_en=now(),editado_por=alias where estadia_id=e.id and cancelada_en is null;
  return json_build_object('ok',true,'estadia_id',e.id,'habitacion_anterior',origen,'habitacion',destino,'motivo',left(btrim(p_motivo),300));
end; $$;
revoke all on function public.admin_estadia_habitacion_mover(text,bigint,text,text) from public;
grant execute on function public.admin_estadia_habitacion_mover(text,bigint,text,text) to anon,authenticated;

-- Same read-only reconciliation as before, now explicitly labels historical checkouts before first inspection as requiring review.
create or replace function public.admin_inventario_reconciliar(p_clave text)
returns json language plpgsql security definer set search_path = '' as $$
declare auth text; actor jsonb; cfg private.inventario_config;
begin
  auth:=private.comprobar_clave(p_clave); if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave); if coalesce((actor->>'dueno')::boolean,false) is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  select * into cfg from private.inventario_config where id=1; if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  return json_build_object('ok',true,'habilitado',cfg.habilitado,'solo_lectura',true,'generado_en',now(),'inspeccion_inicial_desde',cfg.inspeccion_inicial_desde,
    'habitaciones',(select coalesce(json_agg(json_build_object('id',h.id,'habitacion',h.habitacion,
      'estado_derivado',case when coalesce(x.activas,0)>1 then 'conflicto' when coalesce(x.activas,0)=1 then 'ocupada'
        when x.ultima_salida is not null and not coalesce(x.ultima_limpieza_verificada,false) and x.ultima_salida>=cfg.inspeccion_inicial_desde then 'falta_limpiar'
        when x.ultima_salida is not null and not coalesce(x.ultima_limpieza_verificada,false) then 'revision_inicial'
        when x.ultima_salida is not null and coalesce(x.ultima_limpieza_verificada,false) then 'limpia_verificada'
        when exists(select 1 from private.habitaciones_eventos he where he.habitacion_id=h.id and he.tipo='reserva'
          and he.nuevo->>'estado'='falta_limpiar' and he.ocurrido_en>=cfg.inspeccion_inicial_desde) then 'falta_limpiar'
        else 'sin_evidencia' end,
      'estadias_activas',coalesce(x.activas,0),'ultima_salida',x.ultima_salida,
      'estadias',(select coalesce(json_agg(json_build_object('id',e.id,'habitacion_registrada',e.habitacion,
       'llegada',private.estadia_llegada(e.id),'salida_prevista',private.estadia_salida(e.id),'llegada_real',e.llegada_real,'salio_en',e.salio_en,
       'evidencia_checkin',e.llegada_real is not null or exists(select 1 from private.checkins c where c.estadia_id=e.id),
       'limpieza_verificada',exists(select 1 from private.habitaciones_limpiezas l where l.estadia_id=e.id and l.habitacion_id=h.id and l.salida_verificada_en=e.salio_en)) order by e.id),'[]'::json)
       from private.estadias e where e.anulada_en is null and upper(private.habitacion_normal(e.habitacion))=h.habitacion_key)) order by h.habitacion_key),'[]'::json)
      from private.habitaciones_fisicas h left join lateral(
       select count(*) filter(where e.salio_en is null and (e.llegada_real is not null or exists(select 1 from private.checkins c where c.estadia_id=e.id)))::int activas,
        (select e2.salio_en from private.estadias e2 where e2.anulada_en is null and e2.salio_en is not null and upper(private.habitacion_normal(e2.habitacion))=h.habitacion_key order by e2.salio_en desc,e2.id desc limit 1) ultima_salida,
        coalesce((select exists(select 1 from private.habitaciones_limpiezas l where l.estadia_id=e2.id and l.habitacion_id=h.id and l.salida_verificada_en=e2.salio_en)
         from private.estadias e2 where e2.anulada_en is null and e2.salio_en is not null and upper(private.habitacion_normal(e2.habitacion))=h.habitacion_key order by e2.salio_en desc,e2.id desc limit 1),false) ultima_limpieza_verificada
       from private.estadias e where e.anulada_en is null and upper(private.habitacion_normal(e.habitacion))=h.habitacion_key)x on true),
    'codigos_sin_habitacion',(select coalesce(json_agg(json_build_object('tipo','estadia','id',e.id,'habitacion_registrada',e.habitacion) order by e.id),'[]'::json) from private.estadias e where e.anulada_en is null and not exists(select 1 from private.habitaciones_fisicas h where h.habitacion_key=upper(private.habitacion_normal(e.habitacion)))),
    'reservas_sin_habitacion',(select coalesce(json_agg(json_build_object('tipo','reserva_anotada','id',a.id,'habitacion_registrada',a.habitacion) order by a.id),'[]'::json) from private.reservas_anotadas a where a.cancelada_en is null and a.estadia_id is null and not exists(select 1 from private.habitaciones_fisicas h where h.habitacion_key=upper(private.habitacion_normal(a.habitacion)))));
end; $$;
revoke all on function public.admin_inventario_reconciliar(text) from public;
grant execute on function public.admin_inventario_reconciliar(text) to anon,authenticated;
commit;
