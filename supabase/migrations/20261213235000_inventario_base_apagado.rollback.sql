-- Rollback seguro: solo borra la estructura si todavía no se cargaron habitaciones,
-- mantenimientos, limpiezas o eventos ni se habilitó la configuración.
begin;
do $$ begin
  if exists (select 1 from private.inventario_config where habilitado)
     or exists (select 1 from private.habitaciones_fisicas)
     or exists (select 1 from private.habitaciones_mantenimiento)
     or exists (select 1 from private.habitaciones_limpiezas)
     or exists (select 1 from private.habitaciones_eventos) then
    raise exception 'Rollback detenido: hay configuración o datos de inventario que deben conservarse y migrarse explícitamente.';
  end if;
  if exists (select 1 from private.estadias where origen_id is not null)
     or exists (select 1 from private.reservas_anotadas where origen_id is not null) then
    raise exception 'Rollback detenido: hay origenes de reserva que deben conservarse y migrarse explícitamente.';
  end if;
end $$;
drop trigger if exists inventario_config_validar on private.inventario_config;
drop trigger if exists habitaciones_fisicas_auditar on private.habitaciones_fisicas;
drop trigger if exists habitaciones_fisicas_guardar on private.habitaciones_fisicas;
drop trigger if exists habitaciones_limpiezas_registrar on private.habitaciones_limpiezas;
drop trigger if exists habitaciones_limpiezas_validar on private.habitaciones_limpiezas;
drop trigger if exists habitaciones_mantenimiento_estado on private.habitaciones_mantenimiento;
drop trigger if exists extension_inventario_validar on private.estadia_extensiones;
drop trigger if exists anotadas_inventario_validar on private.reservas_anotadas;
drop trigger if exists estadias_inventario_validar on private.estadias;
drop trigger if exists estadias_inventario_estado on private.estadias;
alter table private.estadias drop column if exists origen_id;
alter table private.reservas_anotadas drop column if exists origen_id;
drop function if exists private.inventario_config_validar();
drop function if exists private.inventario_sincronizar_estadia();
drop function if exists private.inventario_guardar_habitacion();
drop function if exists private.inventario_auditar_habitacion();
drop function if exists private.inventario_mantenimiento_estado();
drop function if exists private.inventario_registrar_limpieza();
drop function if exists private.inventario_validar_limpieza();
drop function if exists private.inventario_validar_extension();
drop function if exists private.inventario_validar_reserva();
drop function if exists private.inventario_validar_intervalo(text, date, date, bigint, bigint, boolean, boolean);
drop table if exists private.habitaciones_eventos;
drop table if exists private.habitaciones_limpiezas;
drop table if exists private.habitaciones_mantenimiento;
drop table if exists private.habitaciones_fisicas;
drop table if exists private.reserva_origenes;
drop table if exists private.inventario_config;
commit;
