# Plan: reorganizar Reservas y Salidas

## Objetivo
Implementar la organización aprobada para la miniapp con componentes y formularios ya existentes, sin tocar datos ni permisos.

## Pasos
1. Añadir pruebas sintéticas para separar estadías confirmadas de salidas pasadas/desconocidas, contar habitaciones únicas sin ocultar reservas, agrupar vistas de Salidas y ordenar vencimientos.
2. Implementar cuatro tabs desplazables con teclado y estado ARIA; mantener la ruta `#/recepcion/salidas` y secciones existentes.
3. Añadir un menú de creación reutilizable en Inicio y Reservas que invoque los formularios existentes. Conservar la navegación actual y abrir la rápida al recibir `?crear=rapida`.
4. Mostrar corrección en tarjetas anotadas/activas/con código dado y mantener la acción de Huéspedes; respetar los gates de rol y ventana existentes. Bajar Cronología y Eliminar a Más opciones; omitir Repetir sin quitar Repetidas.
5. Validar pruebas unitarias, suite, build y E2E local de los flujos; inspeccionar 390/320 px con base sintética; revisar cambios y CI.

## Límites
Sin migraciones, cambios de permisos, avisos, inventario, registros reales o despliegue hasta que las pruebas y el preview del PR estén verificados.

## Estado de validación
Pruebas base de agrupación y suite existentes pasaron al iniciar. La verificación UI se realiza en una instancia local temporal en memoria; el E2E local requiere Playwright, que no está instalado en el checkout actual. El workflow de CI ya incluye esa dependencia y se ampliará para ejecutar la nueva sección sintética.
