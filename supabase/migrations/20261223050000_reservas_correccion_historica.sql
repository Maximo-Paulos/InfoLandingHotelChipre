-- Historical room labels are independent of the operational room/cleaning evidence.
begin;

-- Correcciones descriptivas de check-ins; nunca alteran el cuarto operativo ni el estado.
create table if not exists private.checkin_habitacion_historica (
  id bigint generated always as identity primary key,
  checkin_id bigint not null references private.checkins(id),
  habitacion_anterior text not null,
  habitacion_nueva text not null,
  actor text not null,
  motivo text not null,
  corregido_en timestamptz not null default now()
);
alter table private.checkin_habitacion_historica enable row level security;
revoke all on private.checkin_habitacion_historica from public,anon,authenticated;

create or replace function public.admin_checkins_historicos_buscar(
  p_clave text,p_buscar text default '',p_offset integer default 0,p_limit integer default 25
) returns json language plpgsql security definer set search_path='' as $$
declare auth text; actor jsonb; q text:=btrim(coalesce(p_buscar,'')); v_total int; v_rows json;
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce(actor->>'rol','')<>'admin' then return json_build_object('ok',false,'error','sin_permiso'); end if;
  if p_offset is null or p_offset<0 or p_limit is null or p_limit<1 or p_limit>50 then
    return json_build_object('ok',false,'error','paginacion_invalida');
  end if;
  with filtered as (
    select c.id,c.estadia_id,c.habitacion as operativa,c.quitado_en,e.salio_en,e.anulada_en,e.numero,
      coalesce((select h.habitacion_nueva from private.checkin_habitacion_historica h where h.checkin_id=c.id order by h.id desc limit 1),c.habitacion) as habitacion
    from private.checkins c left join private.estadias e on e.id=c.estadia_id
    where nullif(btrim(coalesce(c.habitacion,'')),'') is not null
      and (c.estadia_id is null or c.quitado_en is not null or e.salio_en is not null or e.anulada_en is not null)
      and (q='' or position(lower(q) in lower(concat_ws(' ',c.id::text,c.estadia_id::text,e.numero::text,c.habitacion,
        (select h.habitacion_nueva from private.checkin_habitacion_historica h where h.checkin_id=c.id order by h.id desc limit 1))))>0)
  ), total as (select count(*)::int n from filtered), page as (select * from filtered order by id desc limit p_limit offset p_offset)
  select total.n,coalesce((select json_agg(json_build_object('checkin_id',id,'estadia_id',estadia_id,'numero',numero,
    'habitacion',habitacion,'habitacion_operativa',operativa,'quitado_en',quitado_en,'salio_en',salio_en,'anulada_en',anulada_en)
    order by id desc) from page),'[]'::json) into v_total,v_rows from total;
  return json_build_object('ok',true,'total',v_total,'offset',p_offset,'limit',p_limit,'has_more',p_offset+p_limit<v_total,'rows',v_rows);
end;
$$;
revoke all on function public.admin_checkins_historicos_buscar(text,text,integer,integer) from public;
grant execute on function public.admin_checkins_historicos_buscar(text,text,integer,integer) to anon,authenticated;

create or replace function public.admin_checkin_habitacion_historica_corregir(
  p_clave text,p_checkin_id bigint,p_anterior text,p_habitacion text,p_motivo text
) returns json language plpgsql security definer set search_path='' as $$
declare auth text; actor jsonb; c private.checkins; e private.estadias; previo text;
  destino text:=private.habitacion_normal(p_habitacion); motivo text:=btrim(coalesce(p_motivo,''));
begin
  auth:=private.comprobar_clave(p_clave);
  if auth<>'ok' then return json_build_object('ok',false,'error',auth); end if;
  actor:=private.actor(p_clave);
  if coalesce(actor->>'rol','')<>'admin' then return json_build_object('ok',false,'error','sin_permiso'); end if;
  if destino is null or not private.habitacion_ok(destino) or length(motivo) not between 5 and 300 or motivo ~ '[[:cntrl:]]'
    then return json_build_object('ok',false,'error','datos_invalidos'); end if;
  select * into c from private.checkins where id=p_checkin_id for update;
  if not found then return json_build_object('ok',false,'error','no_existe'); end if;
  if nullif(btrim(coalesce(c.habitacion,'')),'') is null then return json_build_object('ok',false,'error','sin_habitacion'); end if;
  if c.estadia_id is not null then
    select * into e from private.estadias where id=c.estadia_id for share;
    if not found then return json_build_object('ok',false,'error','no_existe'); end if;
    if c.quitado_en is null and e.salio_en is null and e.anulada_en is null then
      return json_build_object('ok',false,'error','estadia_activa'); end if;
  end if;
  select coalesce((select h.habitacion_nueva from private.checkin_habitacion_historica h
    where h.checkin_id=c.id order by h.id desc limit 1),c.habitacion) into previo;
  if previo is distinct from p_anterior then return json_build_object('ok',false,'error','revision_obsoleta'); end if;
  if previo is not distinct from destino then return json_build_object('ok',true,'sin_cambios',true); end if;
  insert into private.checkin_habitacion_historica(checkin_id,habitacion_anterior,habitacion_nueva,actor,motivo)
    values(c.id,previo,destino,coalesce(nullif(actor->>'alias',''),'Dueño'),motivo);
  perform private.auditar('admin','checkin_habitacion_historica_corregir',c.id,
    jsonb_build_object('habitacion_anterior',previo,'habitacion_nueva',destino,'por',actor->>'alias','motivo',motivo));
  return json_build_object('ok',true,'habitacion',destino);
end;
$$;
revoke all on function public.admin_checkin_habitacion_historica_corregir(text,bigint,text,text,text) from public;
grant execute on function public.admin_checkin_habitacion_historica_corregir(text,bigint,text,text,text) to anon,authenticated;
create table if not exists private.reserva_habitacion_historica (
  id bigint generated always as identity primary key,
  estadia_id bigint not null references private.estadias(id),
  habitacion_anterior text,
  habitacion_nueva text not null,
  actor text not null,
  motivo text not null,
  corregido_en timestamptz not null default now()
);
alter table private.reserva_habitacion_historica enable row level security;
revoke all on private.reserva_habitacion_historica from public,anon,authenticated;
create or replace function public.admin_reserva_habitacion_historica_corregir(
  p_clave text,p_id bigint,p_habitacion text,p_motivo text
) returns json language plpgsql security definer set search_path = '' as $$
declare r text; actor jsonb; e private.estadias; previo text; destino text; motivo text;
begin
  r:=private.comprobar_clave(p_clave);
  if r<>'ok' then return json_build_object('ok',false,'error',r); end if;
  actor:=private.actor(p_clave);
  if coalesce(actor->>'rol','')<>'admin' then return json_build_object('ok',false,'error','sin_permiso'); end if;
  destino:=private.habitacion_normal(p_habitacion);
  motivo:=btrim(coalesce(p_motivo,''));
  if destino is null or not private.habitacion_ok(destino)
    or length(motivo) not between 5 and 300 or motivo ~ '[[:cntrl:]]'
    then return json_build_object('ok',false,'error','datos_invalidos'); end if;
  select * into e from private.estadias where id=p_id for update;
  if not found then return json_build_object('ok',false,'error','no_existe'); end if;
  if e.anulada_en is not null then return json_build_object('ok',false,'error','reserva_anulada'); end if;
  if e.salio_en is null then return json_build_object('ok',false,'error','salida_real_requerida'); end if;
  select coalesce((select h.habitacion_nueva from private.reserva_habitacion_historica h
    where h.estadia_id=e.id order by h.id desc limit 1), e.habitacion) into previo;
  if previo is not distinct from destino then return json_build_object('ok',true,'sin_cambios',true,'habitacion',destino); end if;
  insert into private.reserva_habitacion_historica(estadia_id,habitacion_anterior,habitacion_nueva,actor,motivo)
    values(e.id,previo,destino,coalesce(nullif(actor->>'alias',''),'Dueño'),motivo);
  perform private.auditar('admin','reserva_habitacion_historica_corregir',null,
    jsonb_build_object('estadia',e.id,'habitacion_anterior',previo,'habitacion_nueva',destino,
      'por',actor->>'alias','motivo',motivo));
  return json_build_object('ok',true,'habitacion',destino,'habitacion_operativa',e.habitacion);
end;
$$;
revoke all on function public.admin_reserva_habitacion_historica_corregir(text,bigint,text,text) from public;
grant execute on function public.admin_reserva_habitacion_historica_corregir(text,bigint,text,text) to anon,authenticated;

create or replace function public.admin_reservas_historial(p_clave text, p_estados jsonb default null, p_fecha_tipo text default 'alta', p_desde date default null, p_hasta date default null,
                                                           p_buscar text default null, p_registro_abierto boolean default false, p_limite int default 100, p_desplazar int default 0)
returns json language plpgsql security definer set search_path = '' as $$
declare
  r text;
  v_q text;
  v_lim int := least(greatest(coalesce(p_limite, 100), 1), 300);
  v_off int := greatest(coalesce(p_desplazar, 0), 0);
  v_filas json;
  v_n int;
begin
  r := private.comprobar_clave(p_clave);
  if r <> 'ok' then
    return json_build_object('ok', false, 'error', r);
  end if;
  if p_fecha_tipo is null or p_fecha_tipo not in ('llegada', 'ingreso', 'salida', 'alta') then
    return json_build_object('ok', false, 'error', 'datos_invalidos', 'campos', jsonb_build_array('fecha_tipo'));
  end if;
  if p_estados is not null and (jsonb_typeof(p_estados) <> 'array' or exists (select 1 from jsonb_array_elements(p_estados) s where jsonb_typeof(s) <> 'string' or (s #>> '{}') not in ('pendiente', 'sin_ingresos', 'en_estadia', 'salio', 'cancelada', 'eliminada'))) then
    return json_build_object('ok', false, 'error', 'datos_invalidos', 'campos', jsonb_build_array('estados'));
  end if;
  if p_desde is not null and p_hasta is not null and p_desde > p_hasta then
    return json_build_object('ok', false, 'error', 'datos_invalidos', 'campos', jsonb_build_array('fechas'));
  end if;
  v_q := nullif(btrim(coalesce(p_buscar, '')), '');
  if v_q is not null then
    v_q := translate(lower(left(v_q, 60)), 'áàâãäéèêëíìîïóòôõöúùûüñç', 'aaaaaeeeeiiiioooooouuuunc');
    v_q := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;
  select coalesce(json_agg(p.fila order by p.rn), '[]'::json), coalesce(max(p.total), 0)::int
    into v_filas, v_n
    from (
      select f.fila, row_number() over (order by f.orden desc nulls last, f.id desc) as rn, count(*) over () as total
        from (
          select (private.reserva_fila_json('e', e.id)::jsonb || jsonb_build_object(
                   'habitacion_operativa',e.habitacion,
                   'habitacion',coalesce((select h.habitacion_nueva from private.reserva_habitacion_historica h where h.estadia_id=e.id order by h.id desc limit 1),e.habitacion),
                   'medio_pago_id',e.medio_pago_id,'canal_id',e.canal_id,'categoria_id',e.categoria_id,'fecha_sena',e.fecha_sena)) as fila, e.id,
                 case p_fecha_tipo
                   when 'alta' then (e.creado at time zone 'America/Argentina/Buenos_Aires')::date
                   when 'llegada' then (select a.fecha_ingreso from private.reservas_anotadas a where a.estadia_id = e.id order by a.id limit 1)
                   when 'ingreso' then (select (min(c.creado) at time zone 'America/Argentina/Buenos_Aires')::date from private.checkins_activos c where c.estadia_id = e.id and c.origen = 'huesped')
                   else coalesce((e.salio_en at time zone 'America/Argentina/Buenos_Aires')::date, private.estadia_salida(e.id)) end as orden,
                 concat_ws(' ', e.titular, e.habitacion, (select h.habitacion_nueva from private.reserva_habitacion_historica h where h.estadia_id=e.id order by h.id desc limit 1), e.numero::text, (select string_agg(concat_ws(' ', c.datos ->> 'nombre', c.datos ->> 'apellido'), ' ') from private.checkins_activos c where c.estadia_id = e.id)) as texto
            from private.estadias e
          union all
          select (private.reserva_fila_json('a', a.id)::jsonb || jsonb_build_object(
                   'fecha_ingreso',a.fecha_ingreso,'categoria_id',a.categoria_id,'canal_id',a.canal_id,
                   'precio_efectivo',a.precio_efectivo,'precio_transferencia',a.precio_transferencia,
                   'precio_usd',a.precio_usd,'sena',a.sena,'fecha_sena',a.fecha_sena,'nota',a.nota)) as fila, a.id,
                 case p_fecha_tipo when 'alta' then (a.creado at time zone 'America/Argentina/Buenos_Aires')::date when 'llegada' then a.fecha_ingreso when 'ingreso' then null::date else a.fecha_ingreso + a.noches end,
                 concat_ws(' ', a.titular, a.habitacion, a.numero::text)
            from private.reservas_anotadas a where a.estadia_id is null
        ) f
       where (p_estados is null or jsonb_array_length(p_estados) = 0 or p_estados ? (f.fila ->> 'estado'))
         and (p_desde is null or f.orden >= p_desde) and (p_hasta is null or f.orden <= p_hasta)
         and (not coalesce(p_registro_abierto, false) or (f.fila ->> 'estado' = 'en_estadia' and f.fila ->> 'registro' = 'abierto'))
         and (v_q is null or translate(lower(f.texto), 'áàâãäéèêëíìîïóòôõöúùûüñç', 'aaaaaeeeeiiiioooooouuuunc') like v_q escape '\')
       order by f.orden desc nulls last, f.id desc
       limit v_lim offset v_off
    ) p;
  return json_build_object('ok', true, 'reservas', v_filas, 'hay_mas', v_n > v_off + v_lim, 'total', v_n, 'fecha_tipo', p_fecha_tipo);
end;
$$;
commit;
