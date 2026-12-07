-- Incluye en Salidas las reservas que registraron su salida real hoy, aunque su fecha prevista sea otra.
-- No altera filas ni permisos: conserva el rango por fecha prevista para las pendientes y agrega una excepción por evento real de hoy.
begin;

create or replace function public.recepcion_salidas(p_clave text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  r text;
  cfg private.checkin_config;
  v_dueno boolean;
  v_hoy date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
  v_dias int;
begin
  r := private.comprobar_recepcion(p_clave);
  if r <> 'ok' then
    return json_build_object('ok', false, 'error', r);
  end if;
  select * into cfg from private.checkin_config where id = 1;
  v_dueno := coalesce((private.actor(p_clave) ->> 'dueno')::boolean, false);
  v_dias := case when v_dueno then 60 else cfg.dias_recepcion end;
  return json_build_object('ok', true, 'hoy', v_hoy, 'dias', cfg.dias_recepcion, 'limitada', not v_dueno, 'salidas', (
    select coalesce(json_agg(private.salida_json(t.id) order by t.salida, t.id), '[]'::json)
      from (select e.id, private.estadia_salida(e.id) as salida
              from private.estadias e
             where e.anulada_en is null
               and exists (select 1 from private.checkins_activos c where c.estadia_id = e.id)
               and (private.estadia_salida(e.id) between v_hoy - v_dias and v_hoy + v_dias
                    or (e.salio_en at time zone 'America/Argentina/Buenos_Aires')::date = v_hoy)
             order by 2, 1 limit 300) t),
    'sin_fecha', (
    select coalesce(json_agg(private.salida_json(t.id) order by t.id desc), '[]'::json)
      from (select e.id
              from private.estadias e
             where e.anulada_en is null and e.salio_en is null and private.estadia_salida(e.id) is null
               and exists (select 1 from private.checkins_activos c where c.estadia_id = e.id)
               and private.estadia_ultima(e.id) > now() - make_interval(days => v_dias)
             order by e.id desc limit 100) t));
end;
$$;

revoke all on function public.recepcion_salidas(text) from public, anon, authenticated;
grant execute on function public.recepcion_salidas(text) to anon, authenticated;

commit;
