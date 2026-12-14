-- Contexto mínimo, owner-only, para resolver un cruce al extender.
-- Devuelve solo IDs y datos de habitación/fechas; no devuelve nombres ni datos de huéspedes.
begin;

create or replace function public.admin_inventario_extension_contexto(
  p_clave text, p_estadia_id bigint, p_noches int
) returns json language plpgsql security definer set search_path = '' as $$
declare
  r text;
  v_actor jsonb;
  cfg private.inventario_config;
  e private.estadias;
  a private.reservas_anotadas;
  v_actual text;
  v_salida date;
  v_conflictos jsonb;
  v_count int;
  v_destinos jsonb;
begin
  r:=private.comprobar_clave(p_clave);
  if r<>'ok' then return json_build_object('ok',false,'error',r); end if;
  v_actor:=private.actor(p_clave);
  if coalesce((v_actor->>'dueno')::boolean,false) is not true then
    return json_build_object('ok',false,'error','sin_permiso');
  end if;
  select * into cfg from private.inventario_config where id=1;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  if not cfg.habilitado then return json_build_object('ok',false,'error','inventario_apagado'); end if;
  if p_noches is null or p_noches not between 1 and 60 then return json_build_object('ok',false,'error','datos_invalidos'); end if;
  select * into e from private.estadias where id=p_estadia_id;
  if not found then return json_build_object('ok',false,'error','estadia_no_existe'); end if;
  if e.anulada_en is not null or e.salio_en is not null then return json_build_object('ok',false,'error','estadia_cerrada'); end if;
  if not exists(select 1 from private.checkins_activos c where c.estadia_id=e.id) then
    return json_build_object('ok',false,'error','sin_huespedes');
  end if;
  v_actual:=private.habitacion_normal(e.habitacion);
  v_salida:=private.estadia_salida(e.id);
  if v_actual is null or v_salida is null then return json_build_object('ok',false,'error','salida_desconocida'); end if;
  if coalesce(e.noches,0)+private.estadia_noches_extra(e.id)+p_noches>365 then
    return json_build_object('ok',false,'error','limite_noches');
  end if;

  -- Las llegadas anotadas incompletas en el cuarto actual no se pueden clasificar por fecha.
  if exists(select 1 from private.reservas_anotadas x
    where x.cancelada_en is null and x.estadia_id is null
      and upper(private.habitacion_normal(x.habitacion))=upper(v_actual)
      and (x.fecha_ingreso is null or x.noches is null or x.noches<=0)) then
    return json_build_object('ok',false,'error','inventario_fecha_desconocida');
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id',x.id,'numero',x.numero,'habitacion',x.habitacion,'fecha_ingreso',x.fecha_ingreso,
      'fecha_salida',x.fecha_ingreso+x.noches,'noches',x.noches
    ) order by x.fecha_ingreso,x.id),'[]'::jsonb)
    into v_conflictos
    from private.reservas_anotadas x
   where x.cancelada_en is null and x.estadia_id is null
     and upper(private.habitacion_normal(x.habitacion))=upper(v_actual)
     and x.fecha_ingreso < v_salida+p_noches
     and v_salida < x.fecha_ingreso+x.noches;
  v_count:=jsonb_array_length(v_conflictos);
  if v_count=0 then return json_build_object('ok',false,'error','conflicto_no_confirmado'); end if;
  if v_count>1 then
    return json_build_object('ok',true,'multiple',true,'conflictos',v_conflictos,'destinos','[]'::jsonb);
  end if;
  select x.* into a from private.reservas_anotadas x
   where x.id=(v_conflictos->0->>'id')::bigint;

  select coalesce(jsonb_agg(jsonb_build_object('habitacion',h.habitacion,'estado',h.estado_operativo)
           order by h.habitacion_key),'[]'::jsonb)
    into v_destinos
    from private.habitaciones_fisicas h
   where h.habitacion_key<>upper(v_actual)
     and private.inventario_validar_intervalo(h.habitacion,a.fecha_ingreso,a.fecha_ingreso+a.noches,
         null,a.id,false,true)='ok';
  return json_build_object('ok',true,'multiple',false,'conflictos',v_conflictos,'destinos',v_destinos,
    'anotada_id',a.id,'estadia_id',e.id,'salida_actual',v_salida,
    'salida_nueva',v_salida+p_noches,'anotada_desde',a.fecha_ingreso,'anotada_hasta',a.fecha_ingreso+a.noches);
end;
$$;
revoke all on function public.admin_inventario_extension_contexto(text,bigint,int) from public;
grant execute on function public.admin_inventario_extension_contexto(text,bigint,int) to anon,authenticated;

commit;
