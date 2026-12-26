-- El filtro del historial conserva sus fechas, estados, paginación y permisos.
begin;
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
    v_q := translate(lower(left(v_q, 60)), 'áàâãäéèêëíìîïóòôõöúùûüñç', 'aaaaaeeeeiiiiooooouuuunc');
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
                 concat_ws(' ', e.titular, (select string_agg(a.titular, ' ' order by a.id) from private.reservas_anotadas a where a.estadia_id=e.id and a.cancelada_en is null), e.habitacion, (select h.habitacion_nueva from private.reserva_habitacion_historica h where h.estadia_id=e.id order by h.id desc limit 1), e.numero::text, (select string_agg(concat_ws(' ', c.datos ->> 'nombre', c.datos ->> 'apellido'), ' ') from private.checkins_activos c where c.estadia_id = e.id)) as texto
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
         and (v_q is null or translate(lower(f.texto), 'áàâãäéèêëíìîïóòôõöúùûüñç', 'aaaaaeeeeiiiiooooouuuunc') like v_q escape '\')
       order by f.orden desc nulls last, f.id desc
       limit v_lim offset v_off
    ) p;
  return json_build_object('ok', true, 'reservas', v_filas, 'hay_mas', v_n > v_off + v_lim, 'total', v_n, 'fecha_tipo', p_fecha_tipo);
end;
$$;
commit;
