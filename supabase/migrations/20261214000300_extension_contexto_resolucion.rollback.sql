-- Reversible: solo retira el RPC de lectura owner-only; no toca habitaciones, reservas ni historial.
begin;
drop function if exists public.admin_inventario_extension_contexto(text,bigint,int);
commit;
