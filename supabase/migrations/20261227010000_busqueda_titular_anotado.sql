-- Lectura únicamente. Las listas originales siguen siendo la fuente de autorización y alcance.
begin;
create or replace function public.recepcion_listas_con_titular(p_clave text, p_lista text)
returns json language plpgsql security definer set search_path = '' as $$
declare base jsonb; campo text; enriquecidas jsonb; v_dueno boolean; v_visibles jsonb;
begin
  if p_lista = 'reservas' then base := public.recepcion_proximas(p_clave)::jsonb;
  elsif p_lista = 'salidas' then base := public.recepcion_salidas(p_clave)::jsonb;
  else return json_build_object('ok', false, 'error', 'datos_invalidos'); end if;
  if not coalesce((base->>'ok')::boolean, false) then return base::json; end if;
  v_dueno := coalesce((private.actor(p_clave)->>'dueno')::boolean, false);
  if not v_dueno then
    v_visibles := coalesce(public.recepcion_estado(p_clave)::jsonb->'huespedes', '[]'::jsonb);
  end if;
  foreach campo in array case when p_lista = 'reservas' then array['estadias'] else array['salidas','sin_fecha'] end loop
    select coalesce(jsonb_agg(x.item || jsonb_build_object(
      'titulares_anotados', coalesce(a.nombres, '[]'::jsonb),
      'huespedes_fichas', coalesce(h.nombres, '[]'::jsonb)) order by x.orden), '[]'::jsonb)
      into enriquecidas
      from jsonb_array_elements(coalesce(base->campo, '[]'::jsonb)) with ordinality x(item, orden)
      left join lateral (select jsonb_agg(r.titular order by r.id) nombres from private.reservas_anotadas r
        where r.estadia_id = (x.item->>'id')::bigint and r.cancelada_en is null) a on true
      left join lateral (select jsonb_agg(jsonb_build_object('id', c.id, 'nombre',
        coalesce(nullif(btrim(concat_ws(' ', c.datos->>'nombre', c.datos->>'apellido')), ''), 'Sin nombre')) order by c.id) nombres
        from private.checkins_activos c where c.estadia_id = (x.item->>'id')::bigint
          and (v_dueno or exists (select 1 from jsonb_array_elements(v_visibles) v where (v->>'id')::bigint = c.id))) h on true;
    base := jsonb_set(base, array[campo], enriquecidas);
  end loop;
  return base::json;
end $$;
revoke all on function public.recepcion_listas_con_titular(text,text) from public, anon, authenticated;
grant execute on function public.recepcion_listas_con_titular(text,text) to anon, authenticated;

-- Búsqueda independiente para el dueño: no modifica la página ni el cursor de admin_huespedes.
create or replace function public.admin_buscar_titulares_anotados(p_clave text, p_buscar text)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; q text; resultado json;
begin
  r := private.comprobar_clave(p_clave);
  if r <> 'ok' then return json_build_object('ok',false,'error',r); end if;
  q := translate(lower(left(btrim(regexp_replace(coalesce(p_buscar,''), '\s+', ' ', 'g')),60)), 'áàâãäéèêëíìîïóòôõöúùûüñç', 'aaaaaeeeeiiiiooooouuuunc');
  if q = '' then return json_build_object('ok',true,'reservas','[]'::json); end if;
  select coalesce(json_agg(row_to_json(t) order by t.id desc), '[]'::json) into resultado from (
    select a.id, a.numero, a.titular, a.habitacion, a.fecha_ingreso, a.estadia_id,
      coalesce((select json_agg(row_to_json(k) order by k.id desc) from (
        select c.id, c.creado, c.habitacion, c.datos, c.habilitado_por, c.origen, c.cargado_por,
          c.editado_en, c.editado_por, c.medio_pago_id, m.nombre as medio_pago, c.estadia_id,
          private.estadia_json(c.estadia_id) as estadia, private.fotos_activas(c.id) as fotos
        from private.checkins_activos c join private.medios_pago m on m.id = c.medio_pago_id
        where c.estadia_id = a.estadia_id order by c.id desc
      ) k), '[]'::json) as huespedes
    from private.reservas_anotadas a left join private.estadias e on e.id = a.estadia_id
    where a.cancelada_en is null and (a.estadia_id is null or e.anulada_en is null and e.id is not null)
      and not exists (select 1 from pg_catalog.regexp_split_to_table(q, '\s+') palabra
        where position(palabra in translate(lower(coalesce(a.titular,'')), 'áàâãäéèêëíìîïóòôõöúùûüñç', 'aaaaaeeeeiiiiooooouuuunc')) = 0)
    order by a.id desc limit 100
  ) t;
  return json_build_object('ok',true,'reservas',resultado);
end $$;
revoke all on function public.admin_buscar_titulares_anotados(text,text) from public, anon, authenticated;
grant execute on function public.admin_buscar_titulares_anotados(text,text) to anon, authenticated;
-- El dueño ya puede ver todas estas fichas en admin_huespedes; esta lectura
-- puntual evita descargar páginas para encontrar el ID que se tocó.
create or replace function public.admin_ficha_reserva(p_clave text, p_id bigint)
returns json language plpgsql security definer set search_path = '' as $$
declare r text; ficha json;
begin
  r := private.comprobar_clave(p_clave);
  if r <> 'ok' then return json_build_object('ok',false,'error',r); end if;
  select row_to_json(k) into ficha from (
    select c.id, c.creado, c.habitacion, c.datos, c.habilitado_por, c.origen, c.cargado_por,
      c.editado_en, c.editado_por, c.medio_pago_id, m.nombre as medio_pago, c.estadia_id,
      private.estadia_json(c.estadia_id) as estadia, private.fotos_activas(c.id) as fotos
    from private.checkins_activos c join private.medios_pago m on m.id=c.medio_pago_id
    where c.id=p_id
  ) k;
  return json_build_object('ok',true,'ficha',ficha);
end $$;
revoke all on function public.admin_ficha_reserva(text,bigint) from public, anon, authenticated;
grant execute on function public.admin_ficha_reserva(text,bigint) to anon, authenticated;
commit;
