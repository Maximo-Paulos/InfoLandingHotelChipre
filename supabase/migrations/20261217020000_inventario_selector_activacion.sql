-- Guarded activation controls and a server-validated, full-stay room selector.
-- No feature is enabled by this migration; the config starts/continues disabled.
begin;

alter table private.habitaciones_fisicas add column if not exists categoria_referencia_id int references private.catalogo(id);
comment on column private.habitaciones_fisicas.categoria_referencia_id is 'Etiqueta física descriptiva opcional; distinta de la categoría vendida y no restringe asignaciones.';

create or replace function public.admin_inventario_config_guardar(
  p_clave text,p_habilitado boolean,p_padron_confirmado boolean,p_reservas_revisadas boolean,
  p_cobertura_desde date,p_cobertura_hasta_exclusiva date
) returns json language plpgsql security definer set search_path = '' as $$
declare auth text; actor jsonb; cfg private.inventario_config; preview json;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce((actor->>'dueno')::boolean,false) is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  select * into cfg from private.inventario_config where id=1 for update;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  if p_habilitado then
    if p_padron_confirmado is not true or p_reservas_revisadas is not true or p_cobertura_desde is null or p_cobertura_hasta_exclusiva<=p_cobertura_desde then
      return json_build_object('ok',false,'error','inventario_requiere_reconciliacion'); end if;
    if exists(select 1 from private.habitaciones_fisicas where estado_operativo='por_verificar') then
      return json_build_object('ok',false,'error','inventario_habitaciones_pendientes'); end if;
    preview:=public.admin_inventario_reconciliar(p_clave);
    if coalesce((preview->>'ok')::boolean,false) is not true then return preview; end if;
    if json_array_length(preview->'codigos_sin_habitacion')>0 or json_array_length(preview->'reservas_sin_habitacion')>0
       or exists(select 1 from json_array_elements(preview->'habitaciones') h where (h->>'estado_derivado')='conflicto') then
      return json_build_object('ok',false,'error','inventario_requiere_reconciliacion'); end if;
  end if;
  update private.inventario_config set habilitado=p_habilitado,
    padron_confirmado=coalesce(p_padron_confirmado,false),reservas_revisadas=coalesce(p_reservas_revisadas,false),
    cobertura_desde=case when p_habilitado then p_cobertura_desde else p_cobertura_desde end,
    cobertura_hasta_exclusiva=case when p_habilitado then p_cobertura_hasta_exclusiva else p_cobertura_hasta_exclusiva end,
    actualizado_en=now(),actualizado_por=coalesce(nullif(actor->>'alias',''),'Dueño') where id=1;
  perform private.auditar('admin','inventario_config_guardar',null,jsonb_build_object('habilitado',p_habilitado,
    'padron_confirmado',coalesce(p_padron_confirmado,false),'reservas_revisadas',coalesce(p_reservas_revisadas,false),
    'cobertura_desde',p_cobertura_desde,'cobertura_hasta_exclusiva',p_cobertura_hasta_exclusiva));
  return json_build_object('ok',true,'habilitado',p_habilitado);
end; $$;
revoke all on function public.admin_inventario_config_guardar(text,boolean,boolean,boolean,date,date) from public;
grant execute on function public.admin_inventario_config_guardar(text,boolean,boolean,boolean,date,date) to anon,authenticated;

create or replace function public.inventario_selector_habitaciones(
  p_clave text,p_desde date,p_noches int,p_excluir_estadia bigint default null,
  p_excluir_anotada bigint default null,p_reserva_futura boolean default true
)
returns json language plpgsql security definer set search_path = '' as $$
declare actor jsonb; auth text; cfg private.inventario_config;
begin
  actor:=private.actor_operaciones(p_clave); auth:=actor->>'_auth_error';
  if auth is not null then return json_build_object('ok',false,'error',auth); end if;
  if coalesce(actor->>'rol','') not in ('admin','recepcion') then return json_build_object('ok',false,'error','sin_permiso'); end if;
  select * into cfg from private.inventario_config where id=1;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  if not cfg.habilitado then return json_build_object('ok',true,'habilitado',false,'habitaciones','[]'::json); end if;
  if p_desde is null or p_noches is null or p_noches not between 1 and 365 then return json_build_object('ok',false,'error','inventario_intervalo_invalido'); end if;
  return json_build_object('ok',true,'habilitado',true,'habitaciones',(
    select coalesce(json_agg(json_build_object('id',h.id,'habitacion',h.habitacion,'estado',h.estado_operativo,
      'categoria_referencia',c.nombre,'disponible',x.estado='ok','motivo',x.estado)
      order by (x.estado='ok') desc,h.habitacion_key),'[]'::json)
    from private.habitaciones_fisicas h left join private.catalogo c on c.id=h.categoria_referencia_id and c.tipo='categoria'
    cross join lateral (select private.inventario_validar_intervalo(h.habitacion,p_desde,p_desde+p_noches,p_excluir_estadia,p_excluir_anotada,false,p_reserva_futura) estado) x
  ));
end; $$;
revoke all on function public.inventario_selector_habitaciones(text,date,int,bigint,bigint,boolean) from public;
grant execute on function public.inventario_selector_habitaciones(text,date,int,bigint,bigint,boolean) to anon,authenticated;

create or replace function public.admin_inventario_categoria_guardar(p_clave text,p_id bigint,p_categoria_id int,p_motivo text default 'Etiqueta física opcional')
returns json language plpgsql security definer set search_path = '' as $$
declare auth text; actor jsonb; alias text; h private.habitaciones_fisicas; categoria private.catalogo;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce((actor->>'dueno')::boolean,false) is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  if p_motivo is null or length(btrim(p_motivo)) not between 5 and 300 then return json_build_object('ok',false,'error','motivo_obligatorio'); end if;
  select * into h from private.habitaciones_fisicas where id=p_id for update;
  if not found then return json_build_object('ok',false,'error','habitacion_no_existe'); end if;
  if p_categoria_id is not null then
    select * into categoria from private.catalogo where id=p_categoria_id and tipo='categoria' and activo;
    if not found then return json_build_object('ok',false,'error','categoria_invalida'); end if;
  end if;
  alias:=coalesce(nullif(actor->>'alias',''),'Dueño');
  if h.categoria_referencia_id is distinct from p_categoria_id then
    update private.habitaciones_fisicas set categoria_referencia_id=p_categoria_id,actualizado=now(),actualizado_por=alias where id=p_id;
    insert into private.habitaciones_eventos(habitacion_id,tipo,actor,rol,ocurrido_en,motivo,anterior,nuevo)
      values(p_id,'padron',alias,'admin',now(),left(btrim(p_motivo),300),
        jsonb_build_object('categoria_referencia_id',h.categoria_referencia_id),jsonb_build_object('categoria_referencia_id',p_categoria_id));
  end if;
  return json_build_object('ok',true,'id',p_id,'categoria_referencia_id',p_categoria_id);
end; $$;
revoke all on function public.admin_inventario_categoria_guardar(text,bigint,int,text) from public;
grant execute on function public.admin_inventario_categoria_guardar(text,bigint,int,text) to anon,authenticated;

create or replace function public.admin_inventario_habitaciones(p_clave text)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; v_actor jsonb; cfg private.inventario_config;
begin
  r:=private.comprobar_clave(p_clave);
  if r<>'ok' then return json_build_object('ok',false,'error',r); end if;
  v_actor:=private.actor(p_clave);
  if coalesce((v_actor->>'dueno')::boolean,false) is not true then return json_build_object('ok',false,'error','sin_permiso'); end if;
  select * into cfg from private.inventario_config where id=1;
  if not found then return json_build_object('ok',false,'error','config_no_disponible'); end if;
  return json_build_object('ok',true,'habilitado',cfg.habilitado,'padron_confirmado',cfg.padron_confirmado,
    'reservas_revisadas',cfg.reservas_revisadas,'cobertura_desde',cfg.cobertura_desde,
    'cobertura_hasta_exclusiva',cfg.cobertura_hasta_exclusiva,
    'categorias',(select coalesce(json_agg(json_build_object('id',c.id,'nombre',c.nombre) order by c.orden,c.nombre),'[]'::json) from private.catalogo c where c.tipo='categoria' and c.activo),
    'habitaciones',(select coalesce(json_agg(json_build_object('id',h.id,'habitacion',h.habitacion,
      'estado',h.estado_operativo,'estado_desde',h.estado_desde,'estado_por',h.estado_por,
      'categoria_referencia_id',h.categoria_referencia_id,'categoria_referencia',c.nombre) order by h.habitacion_key),'[]'::json)
      from private.habitaciones_fisicas h left join private.catalogo c on c.id=h.categoria_referencia_id));
end; $$;
revoke all on function public.admin_inventario_habitaciones(text) from public;
grant execute on function public.admin_inventario_habitaciones(text) to anon,authenticated;
commit;
