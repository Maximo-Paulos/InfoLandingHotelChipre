# Base de inventario y operaciones (apagada)

Este incremento prepara el esquema y los frenos del servidor para una futura prueba aislada. No habilita disponibilidad, no carga el padrón, no cambia reservas y no incorpora pantallas o roles nuevos.

## Qué agrega

- Padrón de habitación física con número normalizado único y estado inicial `por_verificar`. No hay categoría física ni capacidad inferida.
- Configuración singleton apagada. El trigger rechaza activarla hasta que dueño confirme padrón, reservas revisadas, cobertura de fechas y que no queden habitaciones `por_verificar`.
- Validación transaccional al crear/corregir estancias, anotadas y extensiones. Usa intervalos semiabiertos, hora local de Buenos Aires, lock advisory por habitación, mantenimiento bloqueante hasta resolución explícita (vencimiento no equivale a reparación), datos legados incompletos como desconocidos, y exige limpieza posterior a la última salida real.
- Con el switch activo, el check-in marca `ocupada` y la salida registrada marca `falta_limpiar`. Una reubicación de estancia queda bloqueada explícitamente hasta tener una operación atómica que conserve el cuarto anterior, limpieza e historial.
- Registros para limpieza posterior al checkout, mantenimiento con intervalo finito/indefinido y eventos auditables. Resolver una incidencia grave deja `falta_limpiar`; no confirma limpieza.
- `origen_id` nullable separado de `canal_id` (que conserva su semántica histórica de facturación, incluida obra social), del medio de pago y de `categoria_id` (categoría comercial vendida). Los legados quedan en NULL; no se deriva origen de canal/cobro. Categoría física no existe.
- El rollback se detiene si hay datos o configuración que podrían perderse; con esquema vacío vuelve atrás completamente.

## Límites deliberados

Todo el esquema nuevo está en `private`, con RLS y permisos directos revocados para `anon` y `authenticated`. Este cambio no expone RPC de escritura, formulario de padrón, mantenimiento o limpieza, ni una vista operativa. Las filas de origen están preparadas, pero la interfaz/RPC actuales todavía no leen ni guardan `origen_id`; por eso el origen nuevo no se considera capturado en la operación hasta un siguiente incremento. El canal antiguo y su tratamiento de facturación no se alteran.

El validador evita una nueva asignación solapada cuando se habilite, pero no entrega todavía la operación atómica “mover reserva entrante + extender estadía actual”, ni un flujo de resolución dueño, avisos, media jornada o rol de limpieza. Los triggers no se activan mientras el switch esté apagado. No conectar una vista de disponibilidad al nuevo padrón hasta incorporar RPC con autorización de rol en servidor y completar la reconciliación real fuera de esta migración.

Una anotada futura se puede asignar por fechas a una habitación hoy ocupada o pendiente de limpieza si no se cruza con otra reserva; eso no la marca disponible ahora. Al crear la estancia/check-in, el estado actual y el checkout/limpieza deben permitirlo. Una habitación desconocida o fuera de servicio nunca se ofrece. Una limpieza tardía de una reserva anterior conserva el estado actual si existe una estadía posterior activa.

La fecha no se reconstruye desde `creado`: `noche_operativa`, fecha anotada vinculada o llegada real son necesarias. Un intervalo desconocido o fuera de la cobertura falla cerrado una vez habilitado.

## Validación reproducible

`npm test` incluye `scripts/test-inventario-fundacion.mjs`, que usa PGlite efímero y datos ficticios. Verifica idempotencia, switch apagado, gate de reconciliación, habitaciones por verificar, origen/categoría separados, legacy NULL, auditoría, conflictos, cobertura, mantenimiento, checkout/limpieza y rollback.

Para ensayo de integración con PostgreSQL real, usar un contenedor PG16 desechable y loopback-only, cargar `supabase/schema.sql`, `supabase/checkin.sql`, `supabase/estadias.sql` y esta migración en ese orden, y ejecutar solo fixtures. La prueba de concurrencia de esta rama se hizo con dos sesiones intentando insertar el mismo cuarto/intervalo: una confirmó, la otra esperó el advisory lock y falló `inventario_reserva_conflicto`; quedó una fila sintética. No reutilizar el contenedor ni la base fuera de esta tarea.

## Operación atómica preparada (segunda migración, apagada por el gate)

`20261214000100_extender_y_reubicar_atomico.sql` agrega una RPC de dueño `admin_estadia_extender_reubicar`: exige inventario habilitado tras conciliación, sesión de dueño, motivo, solicitud UUID idempotente, estadía todavía activa con huéspedes y reserva anotada no iniciada que efectivamente cruza el nuevo intervalo. Toma locks de ambos cuartos en orden estable, valida la reserva completa en el destino y mueve únicamente su habitación; luego crea la extensión/cobro con tabla propia. Si cualquier validación falla, la transacción revierte movimiento y extensión. No toca cobro original, fechas base, huésped ni identidad de ninguna reserva. La respuesta idempotente evita duplicar extensión al reintentar; deadlock, bloqueo no disponible y error de serialización se propagan para que la misma solicitud pueda reintentarse, sin dejar una clave consumida. Registra eventos en las dos habitaciones y la auditoría de acción.

La RPC todavía no está conectada a la UI ni habilitada en ninguna base. `Más → Inventario` requiere RPC owner-only para consultar/administrar padrón y estado, además de una pantalla; no se añadió un enlace muerto ni se alteraron los flujos habituales. No se puede usar el nuevo padrón como fuente real hasta confirmar y reconciliar los datos.

## Preparación del padrón en UI

La siguiente migración, `20261214000200_inventario_dueno_rpc.sql`, incorpora lectura y escritura owner-only para alta de cuarto, cambio de estado observado y auditoría con actor/motivo. La sección `Más → Inventario` se limita a estos datos preparatorios; no tiene acción de activación y advierte que «Lista» no equivale a disponibilidad. Recepción no obtiene esta pantalla desde Más y las RPC vuelven a validar el rol.

Para inspeccionar esa pantalla sin servicios reales: `npm run local -- --vacio --inventario`. Crea un backend PGlite en memoria, aplica las migraciones locales y conserva el switch apagado. Sin `--inventario`, el entorno local sigue con el esquema anterior para comparar que las rutas normales permanecen iguales.

`npm test` también ejecuta `scripts/test-reubicacion-atomica.mjs` con fixtures sintéticos: extensión y traslado exitosos, pago original preservado, deduplicación de reintento, payload idempotente incompatible, credencial no propietaria, destino conflictivo sin cambios parciales, y eventos/auditoría. La carrera concurrente de PostgreSQL 16 se valida aparte en contenedor local desechable.
