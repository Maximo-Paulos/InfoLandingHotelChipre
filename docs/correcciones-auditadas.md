## Correcciones auditadas de movimientos

Esta propuesta aplica a la miniapp de reservas del hotel. No toca el PMS ni modifica reservas reales.

### Salidas

La RPC de servidor obtiene el actor, el rol y la hora desde la sesión y el reloj de la base. Recepción puede corregir una salida solo mientras hayan transcurrido menos de diez minutos desde el movimiento original. En el instante exacto de 10:00, la corrección queda reservada al dueño. Las rutas RPC antigua y nueva usan la misma validación; la ruta antigua no puede omitirla.

Después del plazo, el dueño debe escribir un motivo. Una marca antigua con hora almacenada puede usar esa hora; si solo hay un rastro antiguo sin hora original verificable, recepción no puede corregirla y el dueño debe explicar la corrección. No se completa una hora pasada por inferencia. La auditoría agrega el actor, rol, valor anterior, valor nuevo, hora del movimiento original y motivo cuando consta. Cronología presenta el evento original y cada corrección por separado.

### Check-ins

Quitar y restaurar un check-in sigue siendo exclusivo del dueño. Después de diez minutos desde la hora confiable de alta, el dueño debe escribir el motivo. La fila no se borra ni cambia su hora de creación. Cada cambio agrega a auditoría el estado anterior y el nuevo, actor, rol y motivo; Cronología del dueño los muestra aunque cambie quién hizo la acción. Recepción conserva su visibilidad actual.

### Límite de cierre operativo

En el SQL de esta rama no hay un registro verificable de cierre diario de caja/operación. cerrada_en cierra el registro de huéspedes de una reserva; no representa el cierre del día operativo. Por eso no se usa como sustituto. Antes de integrar esta parte debe identificarse el registro real de cierre diario y agregar una comprobación del lado del servidor si recepción puede revertir movimientos del día cerrado.

### Verificación e integración

Los casos añadidos usan bases sintéticas del suite existente (scripts/test-salidas.mjs, scripts/test-quitar.mjs y scripts/test-cronologia.mjs) y cubren el borde temporal, permisos y auditoría. La migración es una actualización aditiva de funciones y permisos; no se ejecutó contra Supabase de producción. Mantener el PR en borrador hasta verificar en un proyecto aislado el SQL, el cierre diario, la copia/rollback y el flujo de despliegue.
