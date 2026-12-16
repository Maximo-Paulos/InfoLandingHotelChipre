# Evidencia de QA del runbook de reversión

Fecha de ejecución: 2026-12-16. Todo lo siguiente usó una instancia PostgreSQL desechable, sin red, y datos sintéticos.

- Base de prueba `postgres:16.15-bookworm`, imagen local arm64, almacenamiento `tmpfs`; contenedor eliminado al terminar.
- Esquema base (`schema.sql`, `checkin.sql`, `estadias.sql`) y siete migraciones nuevas aplicadas en orden. Cada una pasó una segunda aplicación consecutiva.
- Después de migrar, `inventario_config.habilitado`, `media_jornada_config.habilitada` y `salidas_recordatorios_config.habilitado` quedaron en `false`; no había esquema `cron` ni job recién programado.
- El SQL de reversión rechazó `expected_db=wrong_db` y la transacción no cambió las opciones. Con el destino correcto, dos ejecuciones terminaron en `COMMIT`.
- Después de ambas ejecuciones, las tres opciones quedaron apagadas. El fixture conservó 1 habitación, 2 eventos de habitación y 1 recordatorio enviado. De dos jobs de prueba, solo quedó `otro-job`; el job con el nombre exacto de la miniapp se desprogramó.
- Compatibilidad del frontend anterior: el árbol de `origin/main` se compiló apuntando al backend PGlite del candidato ya migrado y con flags apagados. En Chromium a 390 px, la sesión sintética de Recepción abrió Reservas y Salidas, y no hubo errores JavaScript. No se usaron datos reales.
- `npm test` y `npm run build` pasaron en `ec7d5630ad3d0b6242ee16c53bfcc5cc738e8391`. El build conserva una advertencia no bloqueante sobre el import dinámico de `src/push.js`.

Límite: el job `cron.unschedule` se simuló con una tabla/función `cron` aislada para probar el script contra job propio y ajeno; la ejecución real de `pg_cron` y sus ticks se probó por separado en el QA del candidato, pero este artefacto no certifica el estado de cron ni los backups de producción.
