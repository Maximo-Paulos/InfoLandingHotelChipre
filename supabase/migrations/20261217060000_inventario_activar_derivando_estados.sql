-- Al activar, derivar estados conocidos en transacción desde check-in/salida/limpieza.
-- No inventa libertad: evidencia insuficiente queda Por verificar; nunca se auto-cierra una estadía.
begin;
-- Las habitaciones sin evidencia quedan en Por verificar (bloqueadas para asignación);
-- no deben impedir encender un piloto si el dueño revisó la cobertura y la reconciliación.
-- Las condiciones críticas siguen validadas por el RPC antes del cambio de config.
create or replace function private.inventario_config_validar()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.habilitado then
    if not new.padron_confirmado or not new.reservas_revisadas or new.cobertura_desde is null or new.cobertura_hasta_exclusiva is null then
      raise exception using errcode = 'P0001', message = 'inventario_requiere_reconciliacion';
    end if;
    if not exists (select 1 from private.habitaciones_fisicas) then
      raise exception using errcode = 'P0001', message = 'inventario_habitaciones_pendientes';
    end if;
    new.actualizado_en := now();
  end if;
  return new;
end;
$$;

drop function if exists public.admin_inventario_config_guardar(text,boolean,boolean,boolean,date,date);
create or replace function public.admin_inventario_config_guardar(
  p_clave text,p_habilitado boolean,p_padron_confirmado boolean,p_reservas_revisadas boolean,
  p_cobertura_desde date,p_cobertura_hasta_exclusiva date,p_por_verificar_revisado boolean default false
) returns json language plpgsql security definer set search_path = '' as $$
declare auth text; actor jsonb; cfg private.inventario_config; preview json; h private.habitaciones_fisicas; v_estado text; v_activas int; v_salida record; quien text;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce((actor->>'dueno')::boolean,false) is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  select * into cfg from private.inventario_config where id=1 for update;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  quien:=coalesce(nullif(actor->>'alias',''),'Dueño');
  if p_habilitado then
    if p_padron_confirmado is not true or p_reservas_revisadas is not true or p_cobertura_desde is null or p_cobertura_hasta_exclusiva<=p_cobertura_desde then
      return json_build_object('ok',false,'error','inventario_requiere_reconciliacion'); end if;
    preview:=public.admin_inventario_reconciliar(p_clave);
    if coalesce((preview->>'ok')::boolean,false) is not true then return preview; end if;
    if json_array_length(preview->'codigos_sin_habitacion')>0 or json_array_length(preview->'reservas_sin_habitacion')>0
       or exists(select 1 from json_array_elements(preview->'habitaciones') x where x->>'estado_derivado'='conflicto') then
      return json_build_object('ok',false,'error','inventario_requiere_reconciliacion'); end if;
    if exists(select 1 from private.habitaciones_fisicas where estado_operativo='por_verificar')
       and p_por_verificar_revisado is not true then
      return json_build_object('ok',false,'error','inventario_pendientes_sin_confirmar'); end if;

    -- Análisis sin escrituras: no permitir dos huéspedes activos en una misma habitación.
    if exists(select 1 from private.habitaciones_fisicas r where
      (select count(*) from private.estadias e where e.anulada_en is null and e.salio_en is null
       and (e.llegada_real is not null or exists(select 1 from private.checkins c where c.estadia_id=e.id))
       and upper(private.habitacion_normal(e.habitacion))=r.habitacion_key)>1) then
      return json_build_object('ok',false,'error','inventario_requiere_reconciliacion'); end if;

    -- Revalidar intervalos que intersectan la cobertura; no activar con reservas ya solapadas.
    if exists(
      with reservas as (
        select 'e:'||e.id::text ref,upper(private.habitacion_normal(e.habitacion)) room_key,
          case when coalesce(e.noche_operativa,private.estadia_llegada(e.id)) is null then null else
            ((coalesce(e.noche_operativa,private.estadia_llegada(e.id))+time '14:00') at time zone 'America/Argentina/Buenos_Aires') end desde,
          case when e.salio_en is not null then e.salio_en else
            case when private.estadia_salida(e.id) is null then null else
              ((private.estadia_salida(e.id)+private.estadia_noches_extra(e.id)+time '10:00') at time zone 'America/Argentina/Buenos_Aires') end end hasta
        from private.estadias e where e.anulada_en is null
        union all
        select 'a:'||a.id::text,upper(private.habitacion_normal(a.habitacion)),
          ((a.fecha_ingreso+time '14:00') at time zone 'America/Argentina/Buenos_Aires'),
          ((a.fecha_ingreso+a.noches+time '10:00') at time zone 'America/Argentina/Buenos_Aires')
        from private.reservas_anotadas a where a.cancelada_en is null and a.estadia_id is null
      )
      select 1 from reservas a join reservas b on a.room_key=b.room_key and a.ref<b.ref
      where a.desde is not null and b.desde is not null and a.hasta is not null and b.hasta is not null
        and a.desde < (cfg.cobertura_hasta_exclusiva::timestamp at time zone 'America/Argentina/Buenos_Aires')
        and b.desde < (cfg.cobertura_hasta_exclusiva::timestamp at time zone 'America/Argentina/Buenos_Aires')
        and a.hasta > (cfg.cobertura_desde::timestamp at time zone 'America/Argentina/Buenos_Aires')
        and b.hasta > (cfg.cobertura_desde::timestamp at time zone 'America/Argentina/Buenos_Aires')
        and a.desde < b.hasta and b.desde < a.hasta
    ) then return json_build_object('ok',false,'error','inventario_requiere_reconciliacion'); end if;

    -- Lock rooms in stable order; derive only evidence-backed states, preserving owner blocks and all unknown states.
    for h in select * from private.habitaciones_fisicas order by habitacion_key for update loop
      perform private.habitacion_bloquear(h.habitacion_key);
      v_estado:=h.estado_operativo;
      if h.estado_operativo='fuera_servicio' or exists(
        select 1 from private.habitaciones_mantenimiento m where m.habitacion_id=h.id and m.resuelto_en is null
         and m.bloquea_oferta and m.inicia<=now() and (m.termina is null or now()<m.termina)) then
        v_estado:='fuera_servicio';
      else
        select count(*)::int into v_activas from private.estadias e where e.anulada_en is null and e.salio_en is null
         and (e.llegada_real is not null or exists(select 1 from private.checkins c where c.estadia_id=e.id))
         and upper(private.habitacion_normal(e.habitacion))=h.habitacion_key;
        if v_activas=1 then
          v_estado:='ocupada';
        else
          select e.id,e.salio_en into v_salida from private.estadias e where e.anulada_en is null and e.salio_en is not null
            and upper(private.habitacion_normal(e.habitacion))=h.habitacion_key order by e.salio_en desc,e.id desc limit 1;
          if found then
            if exists(select 1 from private.habitaciones_limpiezas l where l.estadia_id=v_salida.id and l.habitacion_id=h.id
               and l.salida_verificada_en=v_salida.salio_en and l.limpiada_en>=v_salida.salio_en) then v_estado:='lista';
            elsif v_salida.salio_en>=cfg.inspeccion_inicial_desde then v_estado:='falta_limpiar';
            -- Una salida histórica anterior al corte no demuestra que hoy siga sucia; preserva estado/Por verificar.
            end if;
          -- If there is no booking/check-out evidence, preserve the prepared/manual state (especially Por verificar).
          end if;
        end if;
      end if;
      if v_estado is distinct from h.estado_operativo then
        update private.habitaciones_fisicas set estado_operativo=v_estado,estado_desde=now(),estado_por='Sistema',
          actualizado=now(),actualizado_por=quien where id=h.id;
        perform private.auditar('admin','inventario_estado_derivado',null,jsonb_build_object('por',quien,'habitacion',h.habitacion,'anterior',h.estado_operativo,'nuevo',v_estado));
      end if;
    end loop;
  end if;
  update private.inventario_config set habilitado=p_habilitado,
    padron_confirmado=coalesce(p_padron_confirmado,false),reservas_revisadas=coalesce(p_reservas_revisadas,false),
    cobertura_desde=p_cobertura_desde,cobertura_hasta_exclusiva=p_cobertura_hasta_exclusiva,
    actualizado_en=now(),actualizado_por=quien where id=1;
  perform private.auditar('admin','inventario_config_guardar',null,jsonb_build_object('habilitado',p_habilitado,
    'padron_confirmado',coalesce(p_padron_confirmado,false),'reservas_revisadas',coalesce(p_reservas_revisadas,false),
    'cobertura_desde',p_cobertura_desde,'cobertura_hasta_exclusiva',p_cobertura_hasta_exclusiva,
    'por_verificar_revisado',coalesce(p_por_verificar_revisado,false),'estados_derivados',p_habilitado));
  return json_build_object('ok',true,'habilitado',p_habilitado);
end; $$;
revoke all on function public.admin_inventario_config_guardar(text,boolean,boolean,boolean,date,date,boolean) from public;
grant execute on function public.admin_inventario_config_guardar(text,boolean,boolean,boolean,date,date,boolean) to anon,authenticated;
commit;
