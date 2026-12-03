# Auditoría de campos y eventos de Reservas (antes de agregar datos)

Se revisó el SQL que hoy define las reservas (`supabase/checkin.sql`, `supabase/estadias.sql`) y la propuesta del PR 24 (Salidas y extensiones). Todo lo de abajo es **lo que existe**; lo que falta se anota como «no consta» y la cronología **no lo inventa**.

## Los tres «momentos» que no son lo mismo

| Cosa | De dónde sale | Qué es |
|---|---|---|
| **Llegada prevista** | `reservas_anotadas.fecha_ingreso` (solo fecha) | Cuándo se dijo que iba a llegar. Solo existe si la reserva se anotó antes. |
| **Alta** | `estadias.creado` (fecha y hora) + `cargado_por` | Cuándo recepción abrió la reserva en la app (apertura del check-in / reserva rápida). No es la llegada del huésped. |
| **Ingreso real (check-in del huésped)** | `checkins.creado` de cada huésped con `origen = 'huesped'` (+ `habilitado_por`) | Cuándo ese huésped mandó su formulario. Es lo más cercano a «llegó» que hay. |
| Check-in **cargado a mano** | `checkins.creado` con `origen = 'manual'` (+ `cargado_por`) | Cuándo el dueño lo **cargó**, no cuándo llegó el huésped. Se muestra aparte y nunca como «ingreso real». |

## Tablas y columnas con fecha/hora o actor

- **`estadias`** (la reserva armada): `creado` (timestamptz) · `cargado_por` · `fecha_cobro` (**solo fecha**: día del cobro original) · `pago_hotel` y `monto` (cobro original) · `fecha_sena` (solo fecha) · `editado_en/por` (solo la última edición) · `anulada_en/por` (eliminación recuperable) · `reabierta_en` (**sin actor**) · `cerrada_en/por` (**cierre administrativo del registro de huéspedes**: «ya no van a venir los que faltan») · `unificada_con` · `noches` (**null en reservas viejas**) · `huespedes_esperados` · `numero`. PR 24 sumaba `salio_en/por` (**salida efectiva**).
- **`reservas_anotadas`**: `creado` · `cargado_por` · `fecha_ingreso` (solo fecha) · `noches` · `editado_en/por` · `cancelada_en/por` · `estadia_id` · `unificada_con` · `sena/fecha_sena`.
- **`checkins`** (un huésped): `creado` · `habilitado_por` (quién dio el código) · `origen` y `cargado_por` (a mano) · `editado_en/por` · `quitado_en/por` · `estadia_id`.
- **`checkin_auditoria`** (registro de movimientos): `en` · `quien` (`admin`/`recepcion`) · `accion` · `detalle` (json, casi siempre con `estadia`, y `por` o `alias`). Acciones que hablan de una reserva: `reserva_nueva`, `reserva_abrir`, `reserva_cerrar`, `reserva_reabrir`, `reserva_anular`, `reserva_restaurar`, `estadia_editar`, `huesped_estadia`, `reservas_unificar`, `anotada_guardar/cancelar/restaurar`, `llegada_iniciar`, `checkin_manual(_editar)`, y las de PR 24.
- **`estadia_extensiones`** (PR 24): `creado`, `cargado_por`, `noches`, `monto`, `salida_anterior`, `anulada_en/por`. **Mezclaba** el cobro con la extensión (sumaba el monto al `monto`/`pago_hotel` de la reserva y usaba el medio y el día de la reserva).

## Lo que NO consta (y por eso no se inventa)

1. **Hora del cobro original**: solo hay el día (`fecha_cobro`). Se muestra «sin hora registrada». El actor es el que cargó la reserva (`cargado_por`), que es quien registró el cobro, no necesariamente quien lo recibió.
2. **Ingreso real de las reservas viejas** sin check-in del propio huésped (solo cargados a mano o anteriores a que se guardara el origen): no hay hora real de llegada.
3. **Quién reabrió** una reserva (`reabierta_en` no tiene actor): se toma del registro de movimientos si está; si no, «sin dato».
4. **Salida efectiva** de todo lo anterior a PR 24: no consta. Mientras nadie la tilde, la reserva figura «en estadía» con su salida **calculada** (llegada + noches), claramente marcada como calculada.
5. **Noches** de las reservas viejas (`noches` null): no hay forma de calcular la salida. Se muestra «salida desconocida» y el **dueño** puede completar el dato que conozca (noches o fecha de salida); queda en el registro de movimientos con su nombre y hora.
6. **Cobros de extensiones de PR 24**: nunca se aplicaron en producción, así que no hay nada que migrar; el modelo nuevo los reemplaza.

## Qué se agrega (solo lo necesario)

- `estadia_cobros`: cobros propios de cada extensión (monto, moneda, **fecha/hora real**, medio, actor, nota; se anulan sin borrar).
- `estadia_extensiones.cobertura`: `cobro` · `cubierta` (extensión a $0 **ya cubierta**) · `factura_aparte` (obra social / «Sin cobro»). **El pago original de la reserva no se toca.**
- `estadias.salida_conocida` + `completado_en/por`: para que el dueño complete la salida de una reserva vieja.
- Funciones de lectura que arman la **cronología** y el **historial** a partir de lo que ya existe (sin duplicar datos).
