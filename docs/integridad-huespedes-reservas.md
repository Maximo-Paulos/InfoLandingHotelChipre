# Protección de huéspedes vinculados a una reserva

## Estado comprobado en el código

- **Check-in con código:** `checkin_sesiones.estadia_id` identifica la reserva. `checkin_enviar` vuelve a leer esa reserva y escribe el check-in con el mismo `estadia_id`, habitación y medio de pago. No crea un huésped suelto por esa vía.
- **Check-in manual y “Sumar a mano”:** `private.huespedes_manual_guardar` recibe una fila `private.estadias` existente y copia su ID/habitación/medio de pago a cada huésped. La ruta está ligada a una reserva.
- **Mover/asignar huésped:** el RPC dueño `admin_huesped_estadia` admite un destino válido, rechazando reservas inexistentes o anuladas. Antes de este cambio, también aceptaba `p_estadia = NULL` y guardaba `estadia_id = NULL`. La interfaz actual ya no muestra una opción “Dejar sin reserva”, pero el handler conservaba el caso NULL y el RPC seguía siendo una vía directa.
- **Legados:** `checkins.estadia_id` es nullable para conservar registros históricos. La lista los agrupa como “Sin reserva vinculada”. Este cambio no los rellena ni cambia su visibilidad.
- **Eliminar/anular reserva:** en la interfaz y el API es una **anulación reversible** (`admin_reserva_anular` → `private.estadia_anular`), no un borrado físico. El servidor marca la reserva anulada y los huéspedes asociados como quitados, conserva sus filas, sus `estadia_id` y la auditoría. Al restaurar la reserva, vuelven los huéspedes que fueron quitados como parte de esa anulación; el historial previo de “quitado” se conserva. Recepción no tiene este permiso. No encontramos un endpoint de aplicación que haga `DELETE FROM private.estadias`; la FK `checkins.estadia_id → estadias.id` tampoco especifica `ON DELETE CASCADE`.

## Protección mínima propuesta en este PR

1. Rechazar `p_estadia = NULL` dentro del RPC dueño, luego de validar la clave y antes de leer o escribir el huésped; devolver `reserva_requerida`. El destino válido y los permisos actuales no cambian.
2. Mantener el esquema nullable y los registros legados intactos; pueden asignarse a una reserva vigente mediante el flujo actual.
3. No cambiar la anulación/restauración de una reserva con huéspedes: es reversible y conserva el vínculo y las filas. No decidir aquí si el producto debe prohibir anular una reserva ocupada o mover automáticamente a sus huéspedes; ambos serían cambios de política y necesitan decisión del dueño.
4. Actualizar el comentario de la interfaz/contrato para que mover signifique seleccionar una reserva destino. La garantía es del servidor; ocultar/retirar un control de UI por sí solo no es una barrera.

## Pruebas sintéticas incluidas

- Check-in por código genera un huésped asociado (rutas existentes del test de reservas).
- Movimiento válido entre dos reservas sigue permitido y actualiza la asociación según la política actual.
- Intento del dueño con destino NULL devuelve `reserva_requerida` y preserva asociación, habitación y medio de pago.
- Recepción sigue sin poder usar el RPC de asignación.
- Un registro legado creado sin vínculo sigue visible con `estadia = null`; no se hace backfill.
- Anular una reserva con tres huéspedes conserva las filas y sus referencias; restaurar conserva la semántica actual.
- La migración se aplica dos veces en PGlite, sin cambiar filas, para verificar idempotencia.

## Límites y despliegue

La barrera cubre el RPC ordinario. No convierte NULL en una violación global de esquema, porque eso requeriría resolver primero legados y rutas de importación/operación. La migración es aditiva en el sentido de que solo reemplaza una función y no transforma filas; su rollback restaura la definición anterior. **Este PR borrador no se integra ni se aplica a Supabase.** Requiere revisión de CI y de la secuencia de despliegue antes de cualquier uso en producción.
