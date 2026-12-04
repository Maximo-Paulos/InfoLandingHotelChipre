# Copia de avisos por Gmail (apagada hasta configurar)

Esta función comparte el adaptador Gmail entre el correo de prueba del dueño y las copias de avisos operativos. Por defecto no intenta pedir un token de Google ni enviar nada: requiere la bandera privada `HOTEL_CORREO_HABILITADO=true`, destino, remitente y credenciales OAuth configuradas como variables privadas de entorno. No guardes valores de esas variables en Git ni en el frontend.

## Migración y seguridad

Aplicar `supabase/correo_avisos.sql` después de `supabase/estadias.sql`. Crea dos tablas privadas sin leer ni cambiar reservas, políticas RLS y RPCs con permisos restringidos. No se ha aplicado en Supabase productivo; primero debe probarse en una base aislada y verificarse el camino de respaldo y rollback.

La RPC del correo de prueba valida una sesión real de dueño en la base y reserva una sola fila singleton. Es una única prueba para la autorización aprobada; cualquier reintento recibe `prueba_ya_usada`. El endpoint responde por separado si el correo está apagado, si la sesión no es de dueño, si no pudo reservar, si se usó antes o si el único intento falló. Si se pierde la respuesta de Gmail, el bloqueo de duplicados permanece.

## Avisos operativos

La base adjunta el rol a cada suscripción push y el tipo de aviso al pedido existente de push. `api/push.js` considera una copia solo para `anotada`, `checkin` o `salidas_diarias` cuando la audiencia push incluye al dueño. La copia usa texto genérico y fecha de Buenos Aires: nunca recibe el título/cuerpo del push, huéspedes, habitaciones, montos ni el id/tag del evento. La API hashea el tag interno para deduplicar por evento. Fallas y estados de Gmail se reportan aparte y no cambian el resultado del push.

## Variables privadas esperadas

- `HOTEL_CORREO_HABILITADO`: debe ser exactamente `true` para habilitar un intento.
- `HOTEL_CORREO_DESTINO`: destinatario aprobado para prueba y avisos operativos.
- `HOTEL_GMAIL_REMITENTE`: remitente autorizado de la cuenta de Gmail.
- `HOTEL_GMAIL_CLIENT_ID`, `HOTEL_GMAIL_CLIENT_SECRET`, `HOTEL_GMAIL_REFRESH_TOKEN`: OAuth privado de Gmail.
- `PUSH_SECRETO`: secreto ya usado por el endpoint push para reclamar eventos idempotentes.

No se configuraron estas variables ni se realizó una llamada real a Gmail. Antes de habilitar, confirmar proyecto, ambiente, permisos OAuth de Gmail, destino, migración/rollback y pruebas aisladas. No hay correos de prueba reales en esta rama.

## Verificación sintética

`node scripts/test-correo.mjs` usa PGlite y datos de sesión sintéticos para propietario, recepción, deduplicación y estados. El transporte Gmail usa respuestas simuladas; el test no alcanza Google ni usa un destino real. `npm test` incluye esta prueba. El nuevo correo de prueba reutiliza el botón de avisos en la app: recepción conserva su push al dispositivo; al dueño se le muestra además el estado del único correo autorizado.
