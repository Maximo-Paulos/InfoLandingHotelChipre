-- Copias de correo opcionales. Aplicar después de supabase/estadias.sql.
-- Sin variables privadas de transporte, los endpoints devuelven estado desactivado y no intentan enviar.
create table if not exists private.correo_pruebas (
  singleton boolean primary key default true check (singleton),
  estado text not null check (estado in ('reservado', 'enviado', 'fallo')),
  actualizado timestamptz not null default clock_timestamp()
);
alter table private.correo_pruebas enable row level security;
revoke all on private.correo_pruebas from public, anon, authenticated;

create table if not exists private.correo_eventos (
  evento_hash text primary key check (evento_hash ~ '^[0-9a-f]{64}$'),
  tipo text not null check (tipo in ('anotada', 'checkin', 'salidas_diarias')),
  estado text not null check (estado in ('reservado', 'enviado', 'fallo')),
  actualizado timestamptz not null default clock_timestamp()
);
alter table private.correo_eventos enable row level security;
revoke all on private.correo_eventos from public, anon, authenticated;

-- Único envío de prueba para toda la autorización aprobada. La unicidad sobre TRUE evita
-- que reintentos, nuevas pestañas o nuevas solicitudes produzcan otra copia.
create or replace function public.admin_correo_prueba_reservar(p_clave text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  v_actor jsonb;
begin
  if private.sesion_activa(p_clave, array['admin']) is null then
    return json_build_object('ok', false, 'error', 'solo_dueno');
  end if;
  v_actor := private.actor(p_clave);
  if coalesce((v_actor ->> 'dueno')::boolean, false) is not true then
    return json_build_object('ok', false, 'error', 'solo_dueno');
  end if;
  insert into private.correo_pruebas(singleton, estado) values (true, 'reservado')
  on conflict (singleton) do nothing;
  if not found then return json_build_object('ok', true, 'reservado', false, 'error', 'ya_usada'); end if;
  return json_build_object('ok', true, 'reservado', true);
end;
$$;

create or replace function public.admin_correo_prueba_estado(p_clave text, p_estado text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  v_actor jsonb;
begin
  if private.sesion_activa(p_clave, array['admin']) is null then
    return json_build_object('ok', false, 'error', 'solo_dueno');
  end if;
  v_actor := private.actor(p_clave);
  if coalesce((v_actor ->> 'dueno')::boolean, false) is not true then
    return json_build_object('ok', false, 'error', 'solo_dueno');
  end if;
  if p_estado not in ('enviado', 'fallo') then return json_build_object('ok', false, 'error', 'estado_invalido'); end if;
  update private.correo_pruebas set estado = p_estado, actualizado = clock_timestamp() where singleton;
  return json_build_object('ok', true);
end;
$$;

-- Solo el servidor de push puede reclamar el envío, usando el mismo secreto ya configurado para push.
-- evento_hash lo calcula la API sobre la etiqueta interna del aviso; ni la etiqueta ni datos de reserva
-- se incluyen en el correo.
create or replace function public.push_correo_evento_reservar(p_secreto text, p_evento_hash text, p_tipo text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  cfg private.push_config;
begin
  select * into cfg from private.push_config where id = 1;
  if cfg.secreto is null or cfg.secreto is distinct from p_secreto then
    return json_build_object('ok', false, 'error', 'no_autorizado');
  end if;
  if p_evento_hash !~ '^[0-9a-f]{64}$' or p_tipo not in ('anotada', 'checkin', 'salidas_diarias') then
    return json_build_object('ok', false, 'error', 'datos_invalidos');
  end if;
  insert into private.correo_eventos(evento_hash, tipo, estado) values (p_evento_hash, p_tipo, 'reservado')
  on conflict (evento_hash) do nothing;
  if not found then return json_build_object('ok', true, 'reservado', false, 'error', 'duplicado'); end if;
  return json_build_object('ok', true, 'reservado', true);
end;
$$;

create or replace function public.push_correo_evento_estado(p_secreto text, p_evento_hash text, p_estado text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  cfg private.push_config;
begin
  select * into cfg from private.push_config where id = 1;
  if cfg.secreto is null or cfg.secreto is distinct from p_secreto then return json_build_object('ok', false, 'error', 'no_autorizado'); end if;
  if p_evento_hash !~ '^[0-9a-f]{64}$' or p_estado not in ('enviado', 'fallo') then return json_build_object('ok', false, 'error', 'datos_invalidos'); end if;
  update private.correo_eventos set estado = p_estado, actualizado = clock_timestamp() where evento_hash = p_evento_hash and estado = 'reservado';
  return json_build_object('ok', true);
end;
$$;

revoke all on function public.admin_correo_prueba_reservar(text) from public, anon, authenticated;
revoke all on function public.admin_correo_prueba_estado(text, text) from public, anon, authenticated;
revoke all on function public.push_correo_evento_reservar(text, text, text) from public, anon, authenticated;
revoke all on function public.push_correo_evento_estado(text, text, text) from public, anon, authenticated;
grant execute on function public.admin_correo_prueba_reservar(text) to anon, authenticated;
grant execute on function public.admin_correo_prueba_estado(text, text) to anon, authenticated;
grant execute on function public.push_correo_evento_reservar(text, text, text) to anon, authenticated;
grant execute on function public.push_correo_evento_estado(text, text, text) to anon, authenticated;
