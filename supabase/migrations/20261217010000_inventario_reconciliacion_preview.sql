-- Owner-only read-only reconciliation preview. It never changes room state or turns on inventory.
begin;
create or replace function public.admin_inventario_reconciliar(p_clave text)
returns json language plpgsql security definer set search_path = '' as $$
declare auth text; actor jsonb; cfg private.inventario_config;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce((actor->>'dueno')::boolean,false) is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  select * into cfg from private.inventario_config where id=1;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  return json_build_object('ok',true,'habilitado',cfg.habilitado,'solo_lectura',true,
    'generado_en',now(),
    'habitaciones',(select coalesce(json_agg(json_build_object(
      'id',h.id,'habitacion',h.habitacion,
      'estado_derivado',case
        when coalesce(x.activas,0)>1 then 'conflicto'
        when coalesce(x.activas,0)=1 then 'ocupada'
        when x.ultima_salida is not null and not coalesce(x.ultima_limpieza_verificada,false) then 'falta_limpiar'
        when x.ultima_salida is not null and coalesce(x.ultima_limpieza_verificada,false) then 'limpia_verificada'
        else 'sin_evidencia' end,
      'estadias_activas',coalesce(x.activas,0),
      'salidas_pendientes_limpieza',case when x.ultima_salida is not null and not coalesce(x.ultima_limpieza_verificada,false) then 1 else 0 end,
      'ultima_salida',x.ultima_salida,
      'limpiezas_verificadas',case when coalesce(x.ultima_limpieza_verificada,false) then 1 else 0 end,
      'estadias',(select coalesce(json_agg(json_build_object('id',e.id,'habitacion_registrada',e.habitacion,
        'llegada',private.estadia_llegada(e.id),'salida_prevista',private.estadia_salida(e.id),
        'llegada_real',e.llegada_real,'salio_en',e.salio_en,
        'evidencia_checkin',e.llegada_real is not null or exists(select 1 from private.checkins c where c.estadia_id=e.id),
        'limpieza_verificada',exists(select 1 from private.habitaciones_limpiezas l where l.estadia_id=e.id and l.habitacion_id=h.id and l.salida_verificada_en=e.salio_en)) order by e.id),'[]'::json)
        from private.estadias e where e.anulada_en is null and upper(private.habitacion_normal(e.habitacion))=h.habitacion_key)
      ) order by h.habitacion_key),'[]'::json)
      from private.habitaciones_fisicas h left join lateral (
        select count(*) filter(where e.salio_en is null and (e.llegada_real is not null or exists(select 1 from private.checkins c where c.estadia_id=e.id)))::int activas,
          (select e2.salio_en from private.estadias e2 where e2.anulada_en is null and e2.salio_en is not null
            and upper(private.habitacion_normal(e2.habitacion))=h.habitacion_key order by e2.salio_en desc,e2.id desc limit 1) ultima_salida,
          coalesce((select exists(select 1 from private.habitaciones_limpiezas l where l.estadia_id=e2.id and l.habitacion_id=h.id and l.salida_verificada_en=e2.salio_en)
            from private.estadias e2 where e2.anulada_en is null and e2.salio_en is not null
             and upper(private.habitacion_normal(e2.habitacion))=h.habitacion_key order by e2.salio_en desc,e2.id desc limit 1),false) ultima_limpieza_verificada
        from private.estadias e where e.anulada_en is null and upper(private.habitacion_normal(e.habitacion))=h.habitacion_key
      ) x on true),
    'codigos_sin_habitacion',(select coalesce(json_agg(json_build_object('tipo','estadia','id',e.id,'habitacion_registrada',e.habitacion) order by e.id),'[]'::json)
      from private.estadias e where e.anulada_en is null and not exists(select 1 from private.habitaciones_fisicas h where h.habitacion_key=upper(private.habitacion_normal(e.habitacion)))),
    'reservas_sin_habitacion',(select coalesce(json_agg(json_build_object('tipo','reserva_anotada','id',a.id,'habitacion_registrada',a.habitacion) order by a.id),'[]'::json)
      from private.reservas_anotadas a where a.cancelada_en is null and a.estadia_id is null and not exists(select 1 from private.habitaciones_fisicas h where h.habitacion_key=upper(private.habitacion_normal(a.habitacion))))
  );
end; $$;
revoke all on function public.admin_inventario_reconciliar(text) from public;
grant execute on function public.admin_inventario_reconciliar(text) to anon,authenticated;
comment on function public.admin_inventario_reconciliar(text) is 'Owner-only, read-only reconciliation preview. No updates, status changes, notifications or activation.';
commit;
