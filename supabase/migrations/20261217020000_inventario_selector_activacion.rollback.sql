-- Reversión conservadora: no elimina etiquetas físicas ni datos de habitaciones.
begin;
do $$ begin
  if exists(select 1 from private.inventario_config where habilitado) then
    raise exception using errcode='P0001',message='inventario_debe_apagarse_antes_de_rollback';
  end if;
end $$;
drop function if exists public.inventario_selector_habitaciones(text,date,int,bigint,bigint,boolean);
drop function if exists public.admin_inventario_categoria_guardar(text,bigint,int,text);
drop function if exists public.admin_inventario_config_guardar(text,boolean,boolean,boolean,date,date);
-- Se conserva categoria_referencia_id y su dato: retirar ese campo podría borrar información real.
commit;
