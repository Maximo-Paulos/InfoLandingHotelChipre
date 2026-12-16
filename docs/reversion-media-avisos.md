# Runbook de reversión segura: inventario, media jornada y avisos

Este procedimiento apaga las funciones piloto sin borrar ni alterar reservas, huéspedes, cobros, extensiones, limpiezas, mantenimientos, auditorías, colas ni historial. No es un rollback de esquema: las migraciones `20261215000000_media_jornada` y `20261216000000_salidas_recordatorios_y_responsables` no tienen rollback SQL. Conservar sus tablas, columnas, funciones y datos evita perder información nueva.

## Antes de intervenir

1. Confirmar que la instancia y el proyecto son `InfoLandingHotelChipre` (`sruzrnhbyosnoqdkhric`), no el PMS. Registrar el SHA desplegado y el motivo. No copiar filas de huéspedes o reservas a la evidencia.
2. Crear y verificar el respaldo según la consola de Supabase y la política vigente de ese proyecto. Este runbook no afirma que exista un respaldo ni sustituye su verificación.
3. Coordinar el rollback del frontend mediante un commit de reversión en una rama nueva desde `main`; no usar `reset`, force-push ni editar archivos desplegados a mano. Ejecutar CI y comprobar el destino de preview/producción antes de integrar.

## Apagar los pilotos

Ejecutar el SQL con una cuenta administradora autorizada y pasando el nombre exacto de la base como segunda barrera contra un destino equivocado:

```sh
psql -X -v ON_ERROR_STOP=1 -v expected_db='<nombre exacto de la base>' \
  -f scripts/rollback-disable-pilots.sql
```

El script pone en `false` únicamente `private.inventario_config`, `private.media_jornada_config` y `private.salidas_recordatorios_config`. Si existe `cron`, elimina de la programación solo los jobs cuyo nombre es `hotel-chipre-salidas-recordatorios`. No borra las filas de ejecuciones, recordatorios enviados, responsables, extensiones ni auditoría. Es idempotente: se puede correr otra vez.

Después, consultar únicamente el estado agregado de esas tres opciones y comprobar que todas estén apagadas; si `cron` está instalado, confirmar que no quede un job con ese nombre. Comprobar también que siguen presentes las tablas de historial y que sus conteos no disminuyeron. No ejecutar archivos `*.rollback.sql` de inventario o limpieza cuando contengan datos: algunos se detienen ante datos y otros retiran funciones de una forma que requiere una decisión de migración aparte.

## Revertir el frontend

Desde un checkout limpio y actualizado, crear una rama de reversión y usar `git revert <sha-del-release>` (para un merge commit real, `git revert -m 1 <sha>`). Esto agrega un commit nuevo y conserva historial. Ejecutar los checks requeridos. Antes del merge, confirmar otra vez que Vercel Preview no usa la base productiva y que el destino de producción es el proyecto correcto; no promover un preview como sustituto de ese control.

## Qué no hace este procedimiento

- No restaura un respaldo ni revierte el esquema; el DDL se conserva para que el frontend previo siga siendo compatible.
- No modifica ni reconstruye inventario, estados de habitaciones, reservas o pagos.
- No verifica entrega de push en un teléfono ni retracta avisos ya encolados.
- No considera que apagar un piloto demuestre que el cuarto está limpio o reparado.

## Prueba aislada

Validar el SQL en PostgreSQL desechable con fixtures, ejecutarlo dos veces y comparar antes/después conteos de filas de historial y tablas de negocio. Probar también con un `expected_db` distinto: debe fallar y dejar las opciones sin cambios. En un PostgreSQL con `pg_cron`, comprobar que solo se desprograma el job de esta miniapp y que los demás jobs quedan intactos. No ejecutar el script contra producción como prueba.
