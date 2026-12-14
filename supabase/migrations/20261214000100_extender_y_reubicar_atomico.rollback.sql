begin;
do $$ begin
  if exists(select 1 from private.inventario_operaciones) then
    raise exception 'Rollback bloqueado: hay operaciones auditables registradas.';
  end if;
end $$;
drop function if exists public.admin_estadia_extender_reubicar(text,uuid,bigint,bigint,text,int,numeric,int,text,text,boolean,timestamptz,text,text);
drop function if exists private.inventario_crear_extension(text,bigint,int,numeric,int,text,text,boolean,timestamp with time zone,text);
drop function if exists private.inventario_estadia_extender_reubicar(text,bigint,bigint,text,int,numeric,int,text,text,boolean,timestamptz,text,text);
drop table if exists private.inventario_operaciones;
commit;
