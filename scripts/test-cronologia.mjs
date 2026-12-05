// La cronología de una reserva: cuentas de texto puras (fecha y hora de Buenos Aires, «sin hora registrada», «sin dato»; no se inventa nada).
//   node scripts/test-cronologia.mjs
import { COBERTURA, ESTADOS, REGISTROS, actorTexto, detalleTexto, diaTexto, fechasReserva, momentoAR, momentoTexto } from '../src/checkin/cronologia.js';

let fallas = 0;
const ok = (c, m) => { console.log(`${c ? 'OK    ' : 'FALLA '}${m}`); if (!c) fallas += 1; };

console.log('\n== 1. Fecha y hora de Buenos Aires');
ok(momentoAR('2026-12-01T18:00:00Z') === 'mar 01/12 15:00', 'un instante UTC se muestra en hora argentina (18:00Z = 15:00)');
ok(momentoAR('2026-12-02T02:30:00Z') === 'mar 01/12 23:30', 'cerca de la medianoche el día es el de Buenos Aires, no el de UTC');
ok(momentoAR(null) === '' && diaTexto(null) === '', 'sin dato no se inventa nada');
ok(diaTexto('2026-12-01') === 'mar 01/12' && diaTexto('2026-12-01T00:00:00Z') === 'mar 01/12', 'un día suelto no se corre por la zona horaria');
ok(momentoTexto({ en: '2026-12-01T18:00:00Z' }) === 'mar 01/12 15:00', 'un evento con hora la muestra');
ok(momentoTexto({ en: null, fecha: '2026-11-30' }) === 'lun 30/11 · sin hora registrada', 'un evento de solo fecha dice «sin hora registrada»');
ok(momentoTexto({ en: null, fecha: null }) === 'sin fecha', 'y sin nada dice «sin fecha»');
ok(actorTexto({ actor: 'Lucía' }) === 'por Lucía' && actorTexto({ actor: null }) === 'quién: sin dato' && actorTexto({}) === 'quién: sin dato', 'el actor se muestra si consta; si no, «quién: sin dato»');

console.log('\n== 2. El detalle de cada tipo de evento');
ok(detalleTexto({ tipo: 'llegada_prevista', detalle: { noches: 3 } })[0] === '3 noches anotadas', 'llegada prevista: las noches anotadas');
ok(detalleTexto({ tipo: 'sena', detalle: { monto: 50000, moneda: 'ARS' } })[0].startsWith('Seña ARS 50.000'), 'seña con su monto');
ok(detalleTexto({ tipo: 'estadia_editar', detalle: { campos: ['habitacion'], habitacion_anterior: '105', habitacion_nueva: '106' } })[0] === 'Habitación: 105 → 106', 'la corrección muestra el dato anterior y el nuevo');
const ext = detalleTexto({ tipo: 'extension', detalle: { noches: 2, cobertura: 'cobro', monto: 125000, moneda: 'ARS', salida_anterior: '2026-12-04', salida_nueva: '2026-12-06' } });
ok(ext[0] === '+2 noches · ARS 125.000' && ext[1] === 'Salía vie 04/12 · ahora sale dom 06/12', 'extensión: noches, monto y la salida anterior y la nueva');
ok(detalleTexto({ tipo: 'extension', detalle: { noches: 1, cobertura: 'cubierta', monto: 0, moneda: 'ARS' } })[0] === '+1 noche · a $0, ya cubierta', 'extensión a $0 ya cubierta se dice como tal (no como cobro)');
ok(detalleTexto({ tipo: 'extension', detalle: { noches: 3, cobertura: 'factura_aparte', monto: 0, moneda: 'ARS' } })[0] === '+3 noches · factura aparte (sin cobro)', 'extensión factura aparte (obra social) se dice como tal');
ok(COBERTURA.cubierta !== COBERTURA.factura_aparte, 'las dos coberturas sin cobro tienen textos distintos');
ok(detalleTexto({ tipo: 'extension', detalle: { noches: 1, cobertura: 'cobro', monto: 5, moneda: 'ARS', anulada: true } }).includes('DESHECHA'), 'una extensión deshecha lo dice');
const cobro = detalleTexto({ tipo: 'cobro_extension', en: '2026-12-05T15:00:00Z', detalle: { monto: 125000, moneda: 'ARS', medio_pago: 'Transferencia' } });
ok(cobro[0] === 'ARS 125.000 · Transferencia', 'cobro de extensión: monto y medio de pago');
ok(detalleTexto({ tipo: 'cobro_extension', en: '2026-12-05T15:00:00Z', detalle: { monto: 1, moneda: 'ARS', medio_pago: 'Efectivo', anulado: true } }).includes('ANULADO'), 'un cobro anulado lo dice');
ok(detalleTexto({ tipo: 'completado', detalle: { salida_conocida: '2026-12-10' } })[0] === 'Salida conocida: jue 10/12', 'completar el dato conocido queda dicho');
ok(detalleTexto({ tipo: 'cierre_admin', detalle: { esperados: 3 } })[0].startsWith('Se esperaban 3'), 'cierre administrativo: cuántos se esperaban');
ok(detalleTexto({ tipo: 'salida_original', detalle: { nuevo: { salio_en: '2026-12-01T18:00:00Z' } } })[0] === 'Salida registrada: mar 01/12 15:00', 'la cronología conserva el evento original con hora argentina');
ok(detalleTexto({ tipo: 'correccion_salida', detalle: { anterior: { salio_en: '2026-12-01T18:00:00Z' }, nuevo: { salio_en: null }, motivo: 'Error de carga' } }).join(' ').includes('Antes: salida marcada mar 01/12 15:00') && detalleTexto({ tipo: 'correccion_salida', detalle: { anterior: { salio_en: '2026-12-01T18:00:00Z' }, nuevo: { salio_en: null }, motivo: 'Error de carga' } }).join(' ').includes('Motivo: Error de carga'), 'la corrección enseña antes, ahora y motivo sin borrar el evento previo');
ok(detalleTexto({ tipo: 'correccion_checkin', detalle: { anterior: { activo: true }, nuevo: { activo: false }, motivo: 'Registro duplicado' } }).join(' ') === 'Antes: check-in activo Ahora: check-in quitado Motivo: Registro duplicado', 'la corrección de check-in muestra el cambio y el motivo');
ok(detalleTexto({ tipo: 'tipo_que_no_existe' }).length === 0 && ['extension', 'cobro_extension', 'sena', 'completado', 'ingreso_real'].every((t) => !detalleTexto({ tipo: t }).join(' ').includes('undefined')), 'un tipo desconocido no rompe y un detalle faltante no muestra «undefined»');

console.log('\n== 3. Las fechas de la reserva, cada una por separado');
const get = (lista, t) => lista.find((x) => x.titulo === t);
const llegada = '2026-12-01';
const completa = {
  tipo: 'estadia', llegada_prevista: llegada, alta: '2026-12-01T14:00:00Z', alta_por: 'Ana', llegada_real: '2026-12-01T03:30:00Z', llegada_real_por: 'Ana', noche_operativa: '2026-11-30', ingreso_real: '2026-12-01T18:30:00Z', salida: '2026-12-06', salida_fuente: 'noches',
  salio_en: '2026-12-06T13:00:00Z', salio_por: 'Luz', cerrada_en: '2026-12-08T12:00:00Z', cerrada_por: 'Ana'
};
const f1 = fechasReserva(completa);
ok(f1.length === 8 && new Set(f1.map((x) => x.titulo)).size === 8, 'una reserva armada muestra 8 fechas, todas por separado');
ok(get(f1, 'Llegada prevista').valor === 'mar 01/12' && get(f1, 'Alta en la app').valor === 'mar 01/12 11:00' && get(f1, 'Ingreso real (check-in del huésped)').valor === 'mar 01/12 15:30', 'llegada prevista, alta e ingreso real son tres datos distintos, cada uno con lo suyo');
ok(get(f1, 'Llegada real (recepción)').valor === 'mar 01/12 00:30' && get(f1, 'Llegada real (recepción)').nota === 'por Ana' && get(f1, 'Noche operativa').valor === 'lun 30/11', 'la llegada real, la noche operativa y quién la cargó se ven aparte');
ok(get(f1, 'Salida efectiva').valor === 'dom 06/12 10:00' && get(f1, 'Salida efectiva').nota === 'por Luz', 'salida efectiva: cuándo y quién la marcó');
ok(get(f1, 'Cierre administrativo del registro').valor === 'mar 08/12 09:00' && get(f1, 'Cierre administrativo del registro').nota.includes('no es la salida'), 'el cierre administrativo no se confunde con la salida física');
ok(get(f1, 'Cierre administrativo del registro').valor !== get(f1, 'Salida efectiva').valor, 'y están en fechas distintas en este ejemplo (se muestran las dos)');
const f2 = fechasReserva({ tipo: 'estadia', alta: '2026-12-01T14:00:00Z', alta_por: null, ingreso_a_mano: '2026-12-02T20:00:00Z', salida: null });
ok(get(f2, 'Llegada prevista').valor.startsWith('No consta'), 'sin anotada: la llegada prevista NO se inventa a partir del alta');
ok(get(f2, 'Alta en la app').nota === 'quién: sin dato', 'sin actor: «quién: sin dato»');
ok(get(f2, 'Ingreso real (check-in del huésped)').valor.startsWith('No consta') && get(f2, 'Ingreso real (check-in del huésped)').nota.includes('a mano'), 'solo check-in a mano: no se hace pasar por ingreso real');
ok(get(f2, 'Salida prevista').valor === 'Desconocida' && get(f2, 'Salida efectiva').valor === 'Todavía no marcada' && !get(f2, 'Cierre administrativo del registro'), 'sin salida conocida se dice «Desconocida»; sin cierre no aparece');
const f3 = fechasReserva({ tipo: 'estadia', salida: '2026-12-09', salida_fuente: 'conocida' });
ok(get(f3, 'Salida prevista').nota === 'dato completado por el dueño', 'una salida completada por el dueño dice de dónde sale');
const f4 = fechasReserva({ tipo: 'anotada', llegada_prevista: llegada, alta: '2026-11-20T13:00:00Z', salida: '2026-12-04', salida_fuente: 'prevista' });
ok(!get(f4, 'Ingreso real (check-in del huésped)') && !get(f4, 'Salida efectiva'), 'una anotada que no llegó no tiene ingreso real ni salida efectiva');

console.log('\n== 4. Estados y registro, por separado');
ok(ESTADOS.salio === 'Salió' && REGISTROS.cerrado.includes('administrativo') && REGISTROS.abierto === 'Falta cerrar el registro', 'el estado de la reserva y el registro de huéspedes tienen textos distintos');
ok(!Object.values(ESTADOS).includes(REGISTROS.cerrado) && !Object.values(REGISTROS).includes(ESTADOS.salio), 'ningún texto de registro se confunde con uno de estado');

console.log(fallas ? `\n${fallas} fallas` : '\nTodo bien.');
process.exit(fallas ? 1 : 0);
