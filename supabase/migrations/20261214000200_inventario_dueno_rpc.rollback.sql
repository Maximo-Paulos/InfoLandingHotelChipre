begin;
-- Estas RPC no escriben registros salvo al usarlas; no borramos padrón ni auditoría.
drop function if exists public.admin_inventario_habitacion_estado(text,bigint,text,text);
drop function if exists public.admin_inventario_habitacion_guardar(text,text,text,text);
drop function if exists public.admin_inventario_habitaciones(text);
-- La función de auditoría se conserva porque la usa el trigger base y revertirla podría perder actor/rol en eventos posteriores.
commit;
