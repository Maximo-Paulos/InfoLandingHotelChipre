-- Production activation helper for the daily exits push.
-- Applied to Supabase project sruzrnhbyosnoqdkhric as
-- 20261204194609_push_salidas_diarias_supabase_cron.

create extension if not exists pg_cron with schema pg_catalog;

grant usage on schema cron to postgres;
grant all privileges on all tables in schema cron to postgres;

create or replace function private.push_salidas_diarias_cron()
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_secreto text;
begin
  select secreto into v_secreto
    from private.push_config
   where id = 1;

  return public.push_salidas_diarias(v_secreto, null);
end;
$$;

revoke all on function private.push_salidas_diarias_cron() from public, anon, authenticated, service_role;
grant execute on function private.push_salidas_diarias_cron() to postgres;
